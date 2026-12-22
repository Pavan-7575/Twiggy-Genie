import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  Loader2,
  Minus,
  Plus,
  ShoppingBag,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  DEFAULT_ALLERGEN_DISCLAIMER,
  HIGH_VALUE_THRESHOLD_INR,
} from '../lib/constants.js';
import {
  extractBudgetLimit,
  formatAllergen,
  formatCountdown,
  formatEtaPrecision,
  formatInr,
  spiceLabel,
} from '../lib/format.js';
import { OrderHistoryList, OrderTrackingCard } from './OrderTrackingCard.jsx';

export function OrderPreviewCard({
  preview,
  onConfirm,
  onRefreshPreview,
  onDismiss,
  busy = false,
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [highValueChecked, setHighValueChecked] = useState(false);
  const [highValueSecondStep, setHighValueSecondStep] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    setHighValueChecked(false);
    setHighValueSecondStep(false);
    setError(null);
    setNowMs(Date.now());
  }, [preview?.confirmationId]);

  useEffect(() => {
    if (!preview?.expiresAt) return undefined;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [preview?.expiresAt]);

  if (!preview) return null;

  const countdown = formatCountdown(preview.expiresAt, nowMs);
  const isExpired = Boolean(countdown?.expired);
  const needsHighValue = Boolean(
    preview.requiresHighValueApproval || preview.total > HIGH_VALUE_THRESHOLD_INR,
  );

  const handlePrimaryClick = async () => {
    setError(null);
    if (isExpired) {
      onRefreshPreview?.();
      return;
    }

    if (needsHighValue) {
      if (!highValueChecked) {
        setError('Check the high-value acknowledgement box first.');
        return;
      }
      if (!highValueSecondStep) {
        setHighValueSecondStep(true);
        return;
      }
    }

    try {
      const idempotencyKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `ord-${preview.confirmationId}-${Date.now()}`;

      await onConfirm?.({
        confirmation_id: preview.confirmationId,
        confirm_high_value: needsHighValue ? highValueChecked && highValueSecondStep : false,
        idempotency_key: idempotencyKey,
      });
    } catch (err) {
      setError(err?.message || 'Failed to place order.');
    }
  };

  return (
    <div
      className={`preview-card ${isExpired ? 'expired' : ''}`}
      role="region"
      aria-label="Order confirmation preview"
    >
      <div className="preview-head">
        <div>
          <h3 className="preview-title">
            {isExpired ? 'Preview Expired' : 'Order Confirmation Preview'}
          </h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 3, flexWrap: 'wrap' }}>
            {preview.restaurantName && (
              <span style={{ fontSize: 12, color: 'var(--ink-secondary)', fontWeight: 600 }}>
                {preview.restaurantName}
              </span>
            )}
            <span className="pill pill-mono" style={{ fontSize: 10, padding: '1px 6px' }}>
              {String(preview.confirmationId).slice(0, 8)}
            </span>
          </div>
        </div>

        {countdown && (
          <span className={`pill pill-mono ${isExpired ? 'pill-crimson' : countdown.secondsLeft <= 45 ? 'pill-amber' : 'pill-saffron'}`}>
            <Clock size={11} aria-hidden="true" />
            {isExpired ? 'Expired' : countdown.text}
          </span>
        )}
      </div>

      <div className="preview-lines">
        {preview.items.map((item, idx) => (
          <div key={`${item.dishId || idx}-${idx}`} className="preview-line">
            <span>
              <strong>{item.quantity}×</strong> {item.name}{' '}
              {item.dishId && (
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
                  [{item.dishId}]
                </span>
              )}
            </span>
            <span className="tabular mono" style={{ fontWeight: 600 }}>
              {formatInr(item.lineTotal)}
            </span>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12.5 }}>
        <div className="totals-row">
          <span>Subtotal</span>
          <span className="tabular">{formatInr(preview.subtotal)}</span>
        </div>
        <div className="totals-row">
          <span>Delivery fee</span>
          <span className="tabular" style={{ color: 'var(--veg-green)', fontWeight: 700 }}>
            {formatInr(preview.deliveryFee)}
          </span>
        </div>
        <div className="totals-row grand" style={{ fontSize: 14 }}>
          <span>Total to pay</span>
          <span className="tabular">{formatInr(preview.total)}</span>
        </div>
        <div className="totals-row" style={{ fontSize: 11.5 }}>
          <span>Estimated arrival</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            {preview.etaMinutes !== null && preview.etaMinutes !== undefined ? (
              <strong>{preview.etaMinutes} min</strong>
            ) : (
              <span>Unavailable</span>
            )}
            <span className="pill" style={{ fontSize: 10, padding: '1px 6px' }}>
              {formatEtaPrecision(preview.etaPrecision)}
            </span>
          </span>
        </div>
      </div>

      {needsHighValue && !isExpired && (
        <div className="high-value-box" role="alert">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800 }}>
            <AlertTriangle size={14} aria-hidden="true" />
            High-value order gate (&gt; {formatInr(HIGH_VALUE_THRESHOLD_INR)})
          </div>
          <label className="high-value-check">
            <input
              type="checkbox"
              checked={highValueChecked}
              onChange={(e) => {
                setHighValueChecked(e.target.checked);
                if (!e.target.checked) setHighValueSecondStep(false);
                setError(null);
              }}
            />
            <span>
              I have reviewed the itemized total of {formatInr(preview.total)} and explicitly
              approve placing this order exceeding {formatInr(HIGH_VALUE_THRESHOLD_INR)}.
            </span>
          </label>
          {highValueSecondStep && (
            <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--error-crimson)' }}>
              Final step: click &ldquo;Confirm &amp; Place High-Value Order&rdquo; below to submit.
            </div>
          )}
        </div>
      )}

      <div className="disclaimer-note">
        <Info size={13} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
        <span>{preview.allergenDisclaimer || DEFAULT_ALLERGEN_DISCLAIMER}</span>
      </div>

      {error && (
        <div className="alert-banner error" role="alert">
          <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {isExpired ? (
          <button
            type="button"
            className="btn btn-primary"
            style={{ flex: 1 }}
            onClick={onRefreshPreview}
            disabled={busy}
          >
            Refresh Preview
          </button>
        ) : (
          <button
            type="button"
            className={`btn ${highValueSecondStep ? 'btn-success' : 'btn-primary'}`}
            style={{ flex: 1 }}
            onClick={handlePrimaryClick}
            disabled={busy || (needsHighValue && !highValueChecked)}
          >
            {busy ? (
              <>
                <Loader2 size={14} className="spin" aria-hidden="true" />
                Placing order…
              </>
            ) : needsHighValue ? (
              highValueSecondStep ? (
                <>
                  <CheckCircle2 size={14} aria-hidden="true" />
                  Confirm &amp; Place High-Value Order ({formatInr(preview.total)})
                </>
              ) : (
                <>
                  <AlertTriangle size={14} aria-hidden="true" />
                  Continue to Final Approval
                </>
              )
            ) : (
              <>
                <CheckCircle2 size={14} aria-hidden="true" />
                Approve &amp; Place Order ({formatInr(preview.total)})
              </>
            )}
          </button>
        )}
        {onDismiss && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={onDismiss} disabled={busy}>
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}

export function CartPanel({
  activeTab,
  onTabChange,
  cart,
  preview,
  orders,
  activeOrder,
  orderStreamState,
  profile,
  mobileActive,
  cartBusy,
  previewBusy,
  placeOrderBusy,
  onUpdateItemQty,
  onClearCart,
  onPreviewOrder,
  onPlaceOrder,
  onDismissPreview,
  onSelectOrder,
  onCancelOrder,
}) {
  const budgetLimit = useMemo(
    () => extractBudgetLimit(cart?.budgetComparison, profile?.defaultBudget),
    [cart?.budgetComparison, profile?.defaultBudget],
  );

  const budgetPct = budgetLimit && budgetLimit > 0 ? Math.min(100, (cart.total / budgetLimit) * 100) : 0;
  const overBudget = budgetLimit && cart.total > budgetLimit;
  const nearBudget = budgetLimit && !overBudget && cart.total >= budgetLimit * 0.85;

  return (
    <aside
      className={`panel-card ${mobileActive ? 'mobile-active' : ''}`}
      aria-label="Cart and orders"
    >
      <div className="panel-header">
        <div className="right-tabs" role="tablist" aria-label="Cart or Orders view">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'cart'}
            className={`right-tab ${activeTab === 'cart' ? 'active' : ''}`}
            onClick={() => onTabChange('cart')}
          >
            <ShoppingBag size={13} aria-hidden="true" />
            <span>Cart</span>
            {cart.itemCount > 0 && <span className="tab-count tabular">{cart.itemCount}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'orders'}
            className={`right-tab ${activeTab === 'orders' ? 'active' : ''}`}
            onClick={() => onTabChange('orders')}
          >
            <span>Orders</span>
            {orders.length > 0 && <span className="tab-count tabular">{orders.length}</span>}
          </button>
        </div>

        {activeTab === 'cart' && cart.items.length > 0 && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClearCart}
            disabled={cartBusy}
            aria-label="Clear entire cart"
          >
            <Trash2 size={13} aria-hidden="true" />
            <span>Clear</span>
          </button>
        )}
      </div>

      <div className="panel-body">
        {activeTab === 'cart' ? (
          <>
            {cart.items.length === 0 ? (
              <div className="empty-state">
                <ShoppingBag size={28} strokeWidth={1.6} aria-hidden="true" />
                <strong>Your cart is empty</strong>
                <span>Ask Twiggy Genie to search open restaurants in {profile?.city || 'your city'} and add a safe dish.</span>
              </div>
            ) : (
              <>
                <div className="cart-restaurant-banner">
                  <div style={{ minWidth: 0 }}>
                    <div className="cart-restaurant-name">
                      {cart.restaurantName || cart.restaurantId || 'Selected Restaurant'}
                    </div>
                    <div className="cart-restaurant-meta">
                      {cart.restaurantId && (
                        <span className="mono">{cart.restaurantId}</span>
                      )}
                      {cart.restaurantCity && <span>· {cart.restaurantCity}</span>}
                      <span>· Single-restaurant cart</span>
                    </div>
                  </div>
                  <span className={`pill ${cart.restaurantOpen === false ? 'pill-crimson' : 'pill-green'}`}>
                    {cart.restaurantOpen === false ? 'Closed' : 'Open'}
                  </span>
                </div>

                <div className="cart-list">
                  {cart.items.map((item) => {
                    const dietClass =
                      item.vegType === 'egg' ? 'egg' : item.vegType === 'nonveg' ? 'nonveg' : '';
                    return (
                      <div key={item.dishId} className="cart-item">
                        <div className="cart-item-head">
                          <div className="cart-item-title">
                            <span
                              className={`diet-mark ${dietClass}`}
                              style={{ marginTop: 2 }}
                              title={item.vegType}
                              aria-label={item.vegType}
                            />
                            <span>{item.name}</span>
                          </div>
                          <span className="tabular mono" style={{ fontWeight: 700, fontSize: 13 }}>
                            {formatInr(item.lineTotal)}
                          </span>
                        </div>

                        <div className="cart-item-tags">
                          <span className="pill pill-mono" style={{ fontSize: 10.5, padding: '1px 6px' }}>
                            {item.dishId}
                          </span>
                          {item.jainFriendly && (
                            <span className="pill pill-green" style={{ fontSize: 10.5, padding: '1px 6px' }}>
                              Jain
                            </span>
                          )}
                          {item.spiceLevel !== null && item.spiceLevel !== undefined && (
                            <span className="pill" style={{ fontSize: 10.5, padding: '1px 6px' }}>
                              {spiceLabel(item.spiceLevel)}
                            </span>
                          )}
                          {item.allergens.length > 0 ? (
                            item.allergens.map((alg) => (
                              <span
                                key={alg}
                                className="pill pill-amber"
                                style={{ fontSize: 10.5, padding: '1px 6px' }}
                              >
                                Contains {formatAllergen(alg)}
                              </span>
                            ))
                          ) : (
                            <span className="pill pill-green" style={{ fontSize: 10.5, padding: '1px 6px' }}>
                              No tagged allergens
                            </span>
                          )}
                        </div>

                        <div className="cart-item-foot">
                          <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }} className="tabular">
                            {formatInr(item.unitPrice)} each
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <div className="qty-stepper" aria-label={`Quantity for ${item.name}`}>
                              <button
                                type="button"
                                onClick={() => onUpdateItemQty(item.dishId, item.quantity - 1)}
                                disabled={cartBusy}
                                aria-label={`Decrease quantity of ${item.name}`}
                              >
                                <Minus size={12} aria-hidden="true" />
                              </button>
                              <span className="qty-val">{item.quantity}</span>
                              <button
                                type="button"
                                onClick={() => onUpdateItemQty(item.dishId, item.quantity + 1)}
                                disabled={cartBusy || item.quantity >= 50}
                                aria-label={`Increase quantity of ${item.name}`}
                              >
                                <Plus size={12} aria-hidden="true" />
                              </button>
                            </div>
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon-sm"
                              onClick={() => onUpdateItemQty(item.dishId, 0)}
                              disabled={cartBusy}
                              aria-label={`Remove ${item.name} from cart`}
                              title="Remove item"
                            >
                              <Trash2 size={13} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="totals-box">
                  <div className="totals-row">
                    <span>Item subtotal</span>
                    <span className="tabular">{formatInr(cart.subtotal)}</span>
                  </div>
                  <div className="totals-row">
                    <span>Delivery fee</span>
                    <span className="tabular" style={{ color: 'var(--veg-green)', fontWeight: 700 }}>
                      {formatInr(cart.deliveryFee)}
                    </span>
                  </div>
                  <div className="totals-row grand">
                    <span>Total</span>
                    <span className="tabular">{formatInr(cart.total)}</span>
                  </div>

                  {budgetLimit !== null && budgetLimit > 0 && (
                    <div className="budget-meter">
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: 11.5,
                          color: overBudget ? 'var(--error-crimson)' : 'var(--ink-muted)',
                          fontWeight: overBudget ? 700 : 500,
                        }}
                      >
                        <span>
                          {overBudget
                            ? `Over budget by ${formatInr(cart.total - budgetLimit)}`
                            : `${formatInr(budgetLimit - cart.total)} left in budget`}
                        </span>
                        <span className="tabular">{formatInr(budgetLimit)} limit</span>
                      </div>
                      <div className="budget-track" aria-hidden="true">
                        <div
                          className={`budget-fill ${overBudget ? 'over' : nearBudget ? 'near' : ''}`}
                          style={{ width: `${Math.max(4, budgetPct)}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {cart.total > HIGH_VALUE_THRESHOLD_INR && (
                    <div className="alert-banner warn" style={{ marginTop: 4, padding: '7px 9px', fontSize: 11.5 }}>
                      <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
                      <span>
                        Exceeds {formatInr(HIGH_VALUE_THRESHOLD_INR)} — a separate second approval
                        is required before placing this order.
                      </span>
                    </div>
                  )}
                </div>

                {!preview && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ width: '100%', marginTop: 12, padding: '10px 14px' }}
                    onClick={onPreviewOrder}
                    disabled={previewBusy || cartBusy || cart.restaurantOpen === false}
                  >
                    {previewBusy ? (
                      <>
                        <Loader2 size={15} className="spin" aria-hidden="true" />
                        Generating preview…
                      </>
                    ) : (
                      <>
                        <Sparkles size={15} aria-hidden="true" />
                        Preview Order
                      </>
                    )}
                  </button>
                )}
              </>
            )}

            {preview && (
              <OrderPreviewCard
                preview={preview}
                busy={placeOrderBusy}
                onConfirm={onPlaceOrder}
                onRefreshPreview={onPreviewOrder}
                onDismiss={onDismissPreview}
              />
            )}
          </>
        ) : (
          <>
            {activeOrder ? (
              <OrderTrackingCard
                order={activeOrder}
                streamState={orderStreamState}
                onCancel={onCancelOrder}
              />
            ) : orders.length > 0 ? (
              <div className="alert-banner" style={{ marginBottom: 10 }}>
                <span>Select an order below to inspect its live lifecycle timeline.</span>
              </div>
            ) : null}

            <OrderHistoryList
              orders={orders}
              activeOrderId={activeOrder?.id}
              onSelect={onSelectOrder}
            />
          </>
        )}
      </div>
    </aside>
  );
}
