import React from 'react';
import {
  Flame,
  LogOut,
  MapPin,
  ShieldCheck,
  SlidersHorizontal,
  Wallet,
} from 'lucide-react';
import { ClerkSignedInAvatar, useSession } from '../lib/session.jsx';
import { formatAllergen, formatDiet, formatInr } from '../lib/format.js';

function dietDotClass(diet) {
  if (diet === 'eggetarian') return 'egg';
  if (diet === 'nonveg') return 'nonveg';
  return '';
}

export function Header({ profile, serverStatus, onOpenProfile, onResetSession }) {
  const { isEvalMode, isClerkMode, clerkEnabled, signOutEval } = useSession();

  const handleExitDemo = () => {
    signOutEval();
    onResetSession?.();
  };

  return (
    <header className="app-header">
      <div className="header-brand">
        <div className="brand-mark" aria-hidden="true">
          <Flame size={18} strokeWidth={1.75} />
        </div>
        <div className="brand-text">
          <span className="brand-name">Twiggy Genie</span>
          <span className="brand-sub">
            <span
              className={`live-dot ${serverStatus === 'offline' ? 'warn' : ''}`}
              aria-hidden="true"
            />
            {serverStatus === 'offline'
              ? 'API unreachable'
              : serverStatus === 'checking'
                ? 'Connecting MCP…'
                : 'MCP Food Workspace'}
          </span>
        </div>
      </div>

      {profile && (
        <div className="header-safety-strip" aria-label="Active safety guardrails">
          <button
            type="button"
            className="safety-button"
            onClick={onOpenProfile}
            title="Edit city, diet, allergens, and budget"
          >
            <MapPin size={14} strokeWidth={1.5} aria-hidden="true" />
            <span>{profile.city}</span>
          </button>

          <button
            type="button"
            className={`safety-button`}
            onClick={onOpenProfile}
            title="Edit dietary restriction"
          >
            <span className={`diet-mark ${dietDotClass(profile.diet)}`} aria-hidden="true" />
            <span>{formatDiet(profile.diet)}</span>
          </button>

          {profile.allergens.length > 0 ? (
            <button
              type="button"
              className="safety-button"
              onClick={onOpenProfile}
              style={{
                background: 'var(--warn-soft)',
                borderColor: 'var(--warn-border)',
                color: 'var(--warn-amber)',
              }}
              title="Edit allergen exclusions"
            >
              <ShieldCheck size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>
                No {profile.allergens.slice(0, 2).map(formatAllergen).join(', ')}
                {profile.allergens.length > 2 ? ` +${profile.allergens.length - 2}` : ''}
              </span>
            </button>
          ) : (
            <button
              type="button"
              className="safety-button"
              onClick={onOpenProfile}
              title="Add allergen exclusions"
            >
              <ShieldCheck size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>No allergen filter</span>
            </button>
          )}

          {profile.defaultBudget ? (
            <button
              type="button"
              className="safety-button tabular"
              onClick={onOpenProfile}
              title="Edit default budget"
            >
              <Wallet size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>{formatInr(profile.defaultBudget)}</span>
            </button>
          ) : null}
        </div>
      )}

      <div className="header-actions">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onOpenProfile}
          aria-label="Open profile and safety preferences"
        >
          <SlidersHorizontal size={14} strokeWidth={1.5} aria-hidden="true" />
          <span className="desktop-only-label">Profile</span>
        </button>

        {isEvalMode && (
          <>
            <span className="pill pill-amber" title="Isolated evaluation session token">
              <span className="desktop-only-label">Demo Session</span>
              <span className="mobile-only-label">Demo</span>
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={handleExitDemo}
              aria-label="Sign out of demo session"
            >
              <LogOut size={14} strokeWidth={1.5} aria-hidden="true" />
              <span className="desktop-only-label">Exit</span>
            </button>
          </>
        )}

        {isClerkMode && clerkEnabled && <ClerkSignedInAvatar />}
      </div>
    </header>
  );
}
