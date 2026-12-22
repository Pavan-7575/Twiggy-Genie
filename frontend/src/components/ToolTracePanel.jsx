import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  ShieldAlert,
  Trash2,
  Wrench,
} from 'lucide-react';
import { MCP_TOOLS } from '../lib/constants.js';

const TOOL_KIND_MAP = new Map(MCP_TOOLS.map((t) => [t.name, t.kind]));
const UNTRUSTED_TOOLS = new Set(['search_restaurants', 'get_menu']);

function safePrettyJson(value) {
  if (value === undefined || value === null) return '—';
  if (typeof value === 'string') {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function toDisplayText(value, fallback = 'Completed.') {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'object') {
    if (typeof value.message === 'string' && value.message.trim()) return value.message;
    if (typeof value.error === 'string' && value.error.trim()) return value.error;
    if (typeof value.error?.message === 'string' && value.error.message.trim()) {
      return value.error.message;
    }
    try {
      return JSON.stringify(value).slice(0, 140);
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function summarizeResult(trace) {
  if (trace.status === 'running') return 'Executing over MCP Streamable HTTP…';
  if (typeof trace.summary === 'string' && trace.summary.trim()) return trace.summary;
  if (trace.summary && typeof trace.summary === 'object') {
    return toDisplayText(trace.summary, trace.status === 'error' ? 'Tool returned an error.' : 'Completed.');
  }
  const r = trace.result;
  if (!r) return trace.status === 'error' ? 'Tool returned an error.' : 'Completed.';
  if (typeof r === 'string') return r.slice(0, 140);
  if (r.error) return toDisplayText(r.error, 'Blocked / error');
  if (Array.isArray(r.restaurants)) return `${r.restaurants.length} open restaurant(s) matched.`;
  if (Array.isArray(r.dishes)) return `${r.dishes.length} dish(es) returned.`;
  if (Array.isArray(r.items)) return `${r.items.length} item(s) in response.`;
  if (r.confirmationId || r.confirmation_id) return 'Order confirmation preview created.';
  if (r.orderId || r.order_id) return `Order ${r.orderId || r.order_id} (${r.status || 'updated'}).`;
  if (r.status) return `Status: ${toDisplayText(r.status)}`;
  return 'Result received.';
}

export function ToolTracePanel({
  traces,
  collapsed,
  mobileActive,
  onToggleCollapse,
  onClear,
}) {
  const [expandedIds, setExpandedIds] = useState(() => new Set());

  const toggleExpand = (id) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (collapsed) {
    return (
      <aside
        className={`panel-card ${mobileActive ? 'mobile-active' : ''}`}
        aria-label="MCP Tool Trace"
      >
        <div className="trace-rail">
          <button
            type="button"
            className="btn btn-ghost btn-icon-sm"
            onClick={onToggleCollapse}
            aria-label="Expand MCP tool trace panel"
            title="Expand MCP tool trace"
          >
            <PanelLeftOpen size={16} aria-hidden="true" />
          </button>
          <span className="pill pill-saffron pill-mono" aria-label={`${traces.length} tool calls`}>
            {traces.length}
          </span>
          <span className="trace-rail-label">MCP Trace</span>
        </div>
      </aside>
    );
  }

  return (
    <aside
      className={`panel-card ${mobileActive ? 'mobile-active' : ''}`}
      aria-label="MCP Tool Trace"
    >
      <div className="panel-header">
        <div className="panel-title-wrap">
          <Wrench size={15} color="var(--accent-saffron)" aria-hidden="true" />
          <h2 className="panel-title">MCP Tool Trace</h2>
          <span className="pill pill-mono">{traces.length}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {traces.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-icon-sm"
              onClick={onClear}
              aria-label="Clear tool traces"
              title="Clear tool traces"
            >
              <Trash2 size={14} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-icon-sm trace-collapse-btn"
            onClick={onToggleCollapse}
            aria-label="Collapse MCP tool trace panel"
            title="Collapse panel"
          >
            <PanelLeftClose size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="panel-body">
        <div className="trace-intro">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--ink-primary)' }}>
            <ShieldAlert size={13} color="var(--warn-amber)" aria-hidden="true" />
            8 Authenticated MCP Tools
          </div>
          <div className="trace-tools-grid">
            {MCP_TOOLS.map((tool) => (
              <span
                key={tool.name}
                className="pill pill-mono"
                style={{ fontSize: 10, padding: '2px 6px' }}
              >
                {tool.name}
              </span>
            ))}
          </div>
        </div>

        {traces.length === 0 ? (
          <div className="empty-state">
            <Wrench size={26} strokeWidth={1.6} aria-hidden="true" />
            <strong>No tool calls yet</strong>
            <span>
              Send a message to watch live MCP calls, guardrails, and untrusted-data shielding.
            </span>
          </div>
        ) : (
          <div className="trace-list" aria-live="polite">
            {traces.map((trace) => {
              const isExpanded = expandedIds.has(trace.id);
              const kind = TOOL_KIND_MAP.get(trace.name) || 'read';
              const hasUntrusted =
                UNTRUSTED_TOOLS.has(trace.name) ||
                trace.untrustedData ||
                (typeof trace.result === 'string' &&
                  /untrusted_catalog_data/i.test(trace.result)) ||
                (trace.result &&
                  /untrusted_catalog_data/i.test(JSON.stringify(trace.result)));

              return (
                <div
                  key={trace.id}
                  className={`trace-item ${trace.status === 'running' ? 'running' : ''} ${
                    trace.status === 'error' ? 'error' : ''
                  }`}
                >
                  <button
                    type="button"
                    className="trace-item-trigger"
                    onClick={() => toggleExpand(trace.id)}
                    aria-expanded={isExpanded}
                  >
                    <div className="trace-item-top">
                      <span className={`trace-tool-name ${kind}`}>{trace.name}</span>
                      <span className="trace-meta">
                        {typeof trace.durationMs === 'number' && (
                          <span className="mono tabular">{trace.durationMs}ms</span>
                        )}
                        {trace.status === 'running' && (
                          <Loader2 size={13} className="spin" color="var(--accent-saffron)" aria-label="Running" />
                        )}
                        {trace.status === 'ok' && (
                          <CheckCircle2 size={13} color="var(--veg-green)" aria-label="Succeeded" />
                        )}
                        {trace.status === 'error' && (
                          <AlertCircle size={13} color="var(--error-crimson)" aria-label="Error" />
                        )}
                        {isExpanded ? (
                          <ChevronDown size={13} aria-hidden="true" />
                        ) : (
                          <ChevronRight size={13} aria-hidden="true" />
                        )}
                      </span>
                    </div>

                    <div className="trace-summary">{summarizeResult(trace)}</div>

                    {hasUntrusted && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <span
                          className="pill pill-amber"
                          style={{ fontSize: 10, padding: '1px 6px' }}
                          title="External catalog text wrapped as untrusted data to block prompt injection"
                        >
                          <ShieldAlert size={10} aria-hidden="true" />
                          Untrusted data shielded
                        </span>
                      </div>
                    )}
                  </button>

                  {isExpanded && (
                    <div className="trace-details">
                      <div>
                        <div className="trace-json-label">Arguments</div>
                        <pre className="trace-json">{safePrettyJson(trace.args)}</pre>
                      </div>
                      <div>
                        <div className="trace-json-label">
                          {trace.status === 'error' ? 'Error / Response' : 'Result'}
                        </div>
                        <pre className="trace-json">{safePrettyJson(trace.result)}</pre>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
