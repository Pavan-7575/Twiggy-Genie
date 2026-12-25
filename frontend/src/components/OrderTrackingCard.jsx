import React, { useState } from 'react';
import {
  Ban,
  Check,
  Clock,
  Copy,
  Loader2,
  Package,
  Radio,
  Receipt,
} from 'lucide-react';
import { CANCELLABLE_STATUSES, ORDER_STEPS } from '../lib/constants.js';
import { formatEtaPrecision, formatInr, formatTimeShort } from '../lib/format.js';

function statusBadgeClass(status) {
  if (status === 'DELIVERED') return 'pill-green';
  if (status === 'CANCELLED') return 'pill-crimson';
  return 'pill-saffron';
}

function statusLabel(status) {
  switch (status) {
    case 'PLACED':
      return 'Placed';
    case 'ACCEPTED':
      return 'Accepted';
    case 'PREPARING':
      return 'Preparing';
    case 'OUT_FOR_DELIVERY':
      return 'Out for delivery';
    case 'DELIVERED':
      return 'Delivered';
    case 'CANCELLED':
      return 'Cancelled';
    default:
      return status;
  }
}

export function OrderTrackingCard({
  order,
  streamState = 'idle',
  onCancel,
  compact = false,
}) {
  const [cancelling, setCancelling] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [error, setError] = useState(null);

  if (!order) return null;

  const handleCopyId = async () => {
    try {
      await navigator.clipboard?.writeText(String(order.id));
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1500);
    } catch {
      // Clipboard API unavailable in restricted contexts.
    }
  };

  const isCancelled = order.status === 'CANCELLED';
  const currentStepIdx = ORDER_STEPS.findIndex((s) => s.status === order.status);
  const canCancel = CANCELLABLE_STATUSES.has(order.status) && typeof onCancel === 'function';
  const eventMap = new Map(
    (order.events || []).map((ev) => [ev.status, ev.occurredAt]),
  );

  const handleCancel = async () => {
    setError(null);
    setCancelling(true);
    try {
      await onCancel(order.id);
    } catch (err) {
      setError(err?.message || 'Unable to cancel order.');
    } finally {
      setCancelling(false);
    }
  };

  return (
    <div className="order-card" role="region" aria-label={`Order ${order.id} tracking`}>
      <div className="order-card-head">
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 13.5 }}>{order.restaurantName}</strong>
            <span className={`pill ${statusBadgeClass(order.status)}`}>
              {statusLabel(order.status)}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
            <span
              className="mono"
              style={{ fontSize: 11, color: 'var(--ink-muted)' }}
              title={order.id}
            >
              {String(order.id).slice(0, 8)}…
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-icon-sm"
              style={{ width: 22, height: 22, padding: 2 }}
              onClick={handleCopyId}
              aria-label={copiedId ? 'Order ID copied' : 'Copy full order ID'}
              title={copiedId ? 'Copied!' : `Copy full ID: ${order.id}`}
            >
              {copiedId ? (
                <Check size={12} strokeWidth={1.5} color="var(--veg-green)" aria-hidden="true" />
              ) : (
                <Copy size={12} strokeWidth={1.5} aria-hidden="true" />
              )}
            </button>
            <span className="tabular" style={{ fontSize: 12, fontWeight: 700 }}>
              {formatInr(order.total)}
            </span>
            {order.etaMinutes !== null && order.etaMinutes !== undefined && !isCancelled && order.status !== 'DELIVERED' && (
              <span className="pill" style={{ fontSize: 10.5, padding: '1px 6px' }}>
                <Clock size={10} aria-hidden="true" />
                {order.etaMinutes} min
                {order.etaPrecision ? ` · ${formatEtaPrecision(order.etaPrecision)}` : ''}
              </span>
            )}
          </div>
        </div>

        <span
          className={`pill ${
            streamState === 'live'
              ? 'pill-green'
              : streamState === 'reconnecting'
                ? 'pill-amber'
                : ''
          }`}
          style={{ fontSize: 10.5, padding: '2px 7px' }}
          title="Live SSE status stream"
        >
          <Radio size={10} aria-hidden="true" />
          {streamState === 'live'
            ? 'Live'
            : streamState === 'connecting'
              ? 'Connecting'
              : streamState === 'reconnecting'
                ? 'Retrying'
                : streamState === 'complete'
                  ? 'Final'
                  : 'SSE'}
        </span>
      </div>

      {isCancelled ? (
        <div className="alert-banner error">
          <Ban size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          <span>
            This order was cancelled
            {order.cancelledAt ? ` at ${formatTimeShort(order.cancelledAt)}` : ''}.
          </span>
        </div>
      ) : (
        <div className="stepper" aria-label="Order lifecycle steps">
          {ORDER_STEPS.map((step, idx) => {
            const isDone = currentStepIdx > idx || order.status === 'DELIVERED';
            const isCurrent = currentStepIdx === idx && order.status !== 'DELIVERED';
            const ts = eventMap.get(step.status) || (idx === 0 ? order.placedAt : null);

            return (
              <div
                key={step.status}
                className={`step-row ${isDone ? 'done' : ''} ${isCurrent ? 'current' : ''}`}
              >
                <div className="step-rail">
                  <div className="step-dot">
                    {isDone ? <Check size={10} strokeWidth={3} aria-hidden="true" /> : null}
                  </div>
                  {idx < ORDER_STEPS.length - 1 && <div className="step-line" />}
                </div>
                <div className="step-label">{step.label}</div>
                <div className="step-time">{ts ? formatTimeShort(ts) : '—'}</div>
              </div>
            );
          })}
        </div>
      )}

      {!compact && order.items && order.items.length > 0 && (
        <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 3 }}>
          {order.items.map((item, idx) => (
            <div
              key={`${item.dishId || idx}-${idx}`}
              style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--ink-secondary)' }}
            >
              <span>
                {item.quantity}× {item.name}{' '}
                {item.dishId && (
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
                    ({item.dishId})
                  </span>
                )}
              </span>
              <span className="tabular">{formatInr(item.unitPrice * item.quantity)}</span>
            </div>
          ))}
        </div>
      )}

      {error && (
        <div className="alert-banner error" role="alert">
          <span>{error}</span>
        </div>
      )}

      {canCancel && (
        <button
          type="button"
          className="btn btn-danger btn-sm"
          onClick={handleCancel}
          disabled={cancelling}
          style={{ alignSelf: 'flex-start' }}
        >
          {cancelling ? (
            <>
              <Loader2 size={13} className="spin" aria-hidden="true" />
              Cancelling…
            </>
          ) : (
            <>
              <Ban size={13} aria-hidden="true" />
              Cancel Order
            </>
          )}
        </button>
      )}
    </div>
  );
}

export function OrderHistoryList({ orders, activeOrderId, onSelect }) {
  if (!Array.isArray(orders) || orders.length === 0) {
    return (
      <div className="empty-state">
        <Package size={26} strokeWidth={1.6} aria-hidden="true" />
        <strong>No orders yet</strong>
        <span>Once you approve and place an order, live tracking and history appear here.</span>
      </div>
    );
  }

  return (
    <div className="order-history-list">
      <div
        style={{
          fontSize: 11,
          fontWeight: 700,
          textTransform: 'uppercase',
          letterSpacing: '0.05em',
          color: 'var(--ink-muted)',
          display: 'flex',
          alignItems: 'center',
          gap: 5,
        }}
      >
        <Receipt size={12} aria-hidden="true" />
        Order History ({orders.length})
      </div>
      {orders.map((ord) => (
        <button
          key={ord.id}
          type="button"
          className={`order-history-item ${ord.id === activeOrderId ? 'active' : ''}`}
          onClick={() => onSelect?.(ord.id)}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <strong style={{ fontSize: 12.5 }}>{ord.restaurantName}</strong>
            <span className={`pill ${statusBadgeClass(ord.status)}`} style={{ fontSize: 10, padding: '1px 6px' }}>
              {statusLabel(ord.status)}
            </span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--ink-muted)' }}>
            <span className="mono" title={ord.id}>{String(ord.id).slice(0, 8)}…</span>
            <span className="tabular" style={{ fontWeight: 700, color: 'var(--ink-primary)' }}>
              {formatInr(ord.total)}
            </span>
          </div>
        </button>
      ))}
    </div>
  );
}
