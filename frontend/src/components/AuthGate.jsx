import React, { useState } from 'react';
import { Show, SignIn } from '@clerk/react';
import {
  AlertTriangle,
  Flame,
  KeyRound,
  Loader2,
  Mic,
  ShieldCheck,
  Sparkles,
  Timer,
  Wrench,
} from 'lucide-react';
import {
  CANONICAL_ALLERGENS,
  DIET_OPTIONS,
  MCP_TOOLS,
  SUPPORTED_CITIES,
} from '../lib/constants.js';
import { useSession } from '../lib/session.jsx';

export function AuthGate({ onAuthenticated }) {
  const {
    clerkEnabled,
    evalBusy,
    evalError,
    startEvalSession,
    adoptEvalToken,
    clearEvalError,
  } = useSession();

  const [tab, setTab] = useState(clerkEnabled ? 'clerk' : 'demo');
  const [city, setCity] = useState('Bengaluru');
  const [diet, setDiet] = useState('veg');
  const [allergens, setAllergens] = useState(['peanut']);
  const [budget, setBudget] = useState('600');
  const [rawToken, setRawToken] = useState('');
  const [pasteMode, setPasteMode] = useState(false);

  const toggleAllergen = (value) => {
    setAllergens((prev) =>
      prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value],
    );
  };

  const handleLaunchDemo = async (e) => {
    e.preventDefault();
    try {
      await startEvalSession({
        city,
        diet,
        allergens,
        budget: budget ? Number(budget) : undefined,
      });
      onAuthenticated?.();
    } catch {
      // Error surfaced via evalError state.
    }
  };

  const handleAdoptToken = (e) => {
    e.preventDefault();
    if (adoptEvalToken(rawToken)) {
      onAuthenticated?.();
    }
  };

  return (
    <div className="auth-page">
      <section className="auth-hero" aria-label="About Twiggy Genie">
        <div className="header-brand">
          <div className="brand-mark" aria-hidden="true">
            <Flame size={20} strokeWidth={2.3} />
          </div>
          <div className="brand-text">
            <span className="brand-name" style={{ fontSize: 18 }}>
              Twiggy Genie
            </span>
            <span className="brand-sub">Conversational Ordering over MCP</span>
          </div>
        </div>

        <div className="auth-hero-copy">
          <span className="auth-eyebrow">
            <Sparkles size={13} aria-hidden="true" />
            Server-enforced guardrails · Zero guesswork
          </span>
          <h1>
            Order Indian food with <span>verified MCP</span> safety.
          </h1>
          <p>
            Search 6 cities in English, Hinglish, or Hindi. Every dish check, cart mutation,
            preview expiry, and high-value approval runs through the 8 authenticated MCP tools
            — never trusted solely to the LLM.
          </p>

          <div className="auth-features">
            <div className="auth-feature-card">
              <strong>
                <ShieldCheck size={15} color="var(--veg-green)" aria-hidden="true" />
                Strict diet & allergen gates
              </strong>
              <span>
                Enforces Veg, Jain, Eggetarian & Non-Veg rules plus canonical singular allergens
                and open-status checks server-side.
              </span>
            </div>
            <div className="auth-feature-card">
              <strong>
                <Wrench size={15} color="var(--accent-saffron)" aria-hidden="true" />
                Live 8-tool MCP trace
              </strong>
              <span>
                Inspect every tool call, arguments JSON, untrusted-data shield, and latency
                alongside the conversation.
              </span>
            </div>
            <div className="auth-feature-card">
              <strong>
                <Timer size={15} color="var(--warn-amber)" aria-hidden="true" />
                Double-gated checkout
              </strong>
              <span>
                Itemized preview with expiry countdown, ₹0 delivery fee, and a separate
                second confirmation for orders over ₹2,000.
              </span>
            </div>
            <div className="auth-feature-card">
              <strong>
                <Mic size={15} color="var(--ink-primary)" aria-hidden="true" />
                Voice-assisted composer
              </strong>
              <span>
                Click-to-talk en-IN / hi-IN fills an editable prompt — voice never auto-places
                an order.
              </span>
            </div>
          </div>
        </div>

        <div>
          <div
            style={{
              fontSize: 11,
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.06em',
              color: 'var(--ink-muted)',
              marginBottom: 8,
            }}
          >
            Authenticated MCP Surface (8 tools)
          </div>
          <div className="auth-tools-strip">
            {MCP_TOOLS.map((tool) => (
              <span key={tool.name} className="pill pill-mono">
                {tool.name}
              </span>
            ))}
          </div>
        </div>
      </section>

      <main className="auth-panel">
        <div className="auth-panel-inner">
          <div>
            <h2 style={{ margin: '0 0 4px', fontSize: 22, fontWeight: 800, letterSpacing: '-0.02em' }}>
              Start ordering
            </h2>
            <p style={{ margin: 0, fontSize: 13.5, color: 'var(--ink-secondary)' }}>
              {clerkEnabled
                ? 'Sign in with Clerk or launch an isolated demo session for incognito evaluation.'
                : 'Clerk key is not configured in this local preview — launch an isolated eval demo session or paste a Bearer token.'}
            </p>
          </div>

          {!clerkEnabled && (
            <div className="alert-banner warn" role="status">
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
              <span>
                <strong>Local Preview Mode:</strong> Set{' '}
                <code>VITE_CLERK_PUBLISHABLE_KEY</code> in <code>frontend/.env</code> to enable
                Clerk Core 3 sign-in. Instant Eval Session below uses{' '}
                <code>POST /api/eval/token</code> directly.
              </span>
            </div>
          )}

          {clerkEnabled && (
            <div className="auth-mode-tabs" role="tablist" aria-label="Authentication mode">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'clerk'}
                className={tab === 'clerk' ? 'active' : ''}
                onClick={() => {
                  setTab('clerk');
                  clearEvalError();
                }}
              >
                Clerk Account
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'demo'}
                className={tab === 'demo' ? 'active' : ''}
                onClick={() => {
                  setTab('demo');
                  clearEvalError();
                }}
              >
                Instant Demo / Eval
              </button>
            </div>
          )}

          {clerkEnabled && tab === 'clerk' ? (
            <div className="auth-card">
              <Show when="signed-out">
                <div className="auth-clerk-wrap">
                  <SignIn />
                </div>
              </Show>
              <div className="disclaimer-note">
                <ShieldCheck size={14} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
                <span>
                  Use your Clerk account, or switch to <strong>Instant Demo / Eval</strong> for
                  a fresh isolated sandbox user and empty cart.
                </span>
              </div>
            </div>
          ) : (
            <div className="auth-card">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <strong style={{ fontSize: 14 }}>
                  {pasteMode ? 'Paste Eval Bearer Token' : 'Instant Eval Profile'}
                </strong>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    setPasteMode((prev) => !prev);
                    clearEvalError();
                  }}
                >
                  <KeyRound size={13} aria-hidden="true" />
                  <span>{pasteMode ? 'Create new session' : 'Paste token instead'}</span>
                </button>
              </div>

              {evalError && (
                <div className="alert-banner error" role="alert">
                  <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
                  <span>{evalError}</span>
                </div>
              )}

              {pasteMode ? (
                <form onSubmit={handleAdoptToken} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div className="field">
                    <label htmlFor="eval-token-input">Eval Bearer Token</label>
                    <textarea
                      id="eval-token-input"
                      rows={4}
                      placeholder="Paste the JWT returned by POST /api/eval/token"
                      value={rawToken}
                      onChange={(e) => setRawToken(e.target.value)}
                      className="mono"
                      style={{ fontSize: 12 }}
                      required
                    />
                  </div>
                  <button type="submit" className="btn btn-primary" style={{ width: '100%', padding: '10px 14px' }}>
                    Connect with Token
                  </button>
                  <p style={{ margin: 0, fontSize: 11.5, color: 'var(--ink-muted)' }}>
                    Stored only in this browser tab&apos;s <code>sessionStorage</code> so incognito
                    and evaluator tabs stay isolated.
                  </p>
                </form>
              ) : (
                <form onSubmit={handleLaunchDemo} style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
                  <div className="field-grid">
                    <div className="field">
                      <label htmlFor="demo-city">City</label>
                      <select
                        id="demo-city"
                        value={city}
                        onChange={(e) => setCity(e.target.value)}
                      >
                        {SUPPORTED_CITIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="demo-budget">Default Budget (₹)</label>
                      <input
                        id="demo-budget"
                        type="number"
                        min="50"
                        max="50000"
                        step="50"
                        placeholder="Optional"
                        value={budget}
                        onChange={(e) => setBudget(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="field">
                    <label>Dietary Preference</label>
                    <div className="chip-select-group" role="group" aria-label="Dietary preference">
                      {DIET_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          className={`chip-toggle diet ${diet === opt.value ? 'selected' : ''}`}
                          aria-pressed={diet === opt.value}
                          onClick={() => setDiet(opt.value)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="field">
                    <label>Allergens to Block (canonical singular tags)</label>
                    <div className="chip-select-group" role="group" aria-label="Allergens to exclude">
                      {CANONICAL_ALLERGENS.map((item) => {
                        const active = allergens.includes(item.value);
                        return (
                          <button
                            key={item.value}
                            type="button"
                            className={`chip-toggle allergen ${active ? 'selected' : ''}`}
                            aria-pressed={active}
                            onClick={() => toggleAllergen(item.value)}
                          >
                            {item.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={evalBusy}
                    style={{ width: '100%', padding: '10px 14px' }}
                  >
                    {evalBusy ? (
                      <>
                        <Loader2 size={15} className="spin" aria-hidden="true" />
                        Creating isolated session…
                      </>
                    ) : (
                      <>
                        <Sparkles size={15} aria-hidden="true" />
                        Launch Isolated Demo Session
                      </>
                    )}
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
