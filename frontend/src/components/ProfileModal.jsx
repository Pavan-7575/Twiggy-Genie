import React, { useEffect, useState } from 'react';
import { AlertTriangle, Info, Loader2, Save, X } from 'lucide-react';
import {
  CANONICAL_ALLERGENS,
  DEFAULT_ALLERGEN_DISCLAIMER,
  DIET_OPTIONS,
  SUPPORTED_CITIES,
} from '../lib/constants.js';

export function ProfileModal({ open, profile, onClose, onSave }) {
  const [city, setCity] = useState('Bengaluru');
  const [address, setAddress] = useState('');
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [diet, setDiet] = useState('veg');
  const [allergens, setAllergens] = useState([]);
  const [defaultBudget, setDefaultBudget] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!open || !profile) return;
    setCity(profile.city || 'Bengaluru');
    setAddress(profile.address || '');
    setLatitude(profile.latitude !== null && profile.latitude !== undefined ? String(profile.latitude) : '');
    setLongitude(profile.longitude !== null && profile.longitude !== undefined ? String(profile.longitude) : '');
    setDiet(profile.diet || 'veg');
    setAllergens(Array.isArray(profile.allergens) ? [...profile.allergens] : []);
    setDefaultBudget(
      profile.defaultBudget !== null && profile.defaultBudget !== undefined
        ? String(profile.defaultBudget)
        : '',
    );
    setError(null);
  }, [open, profile]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const toggleAllergen = (value) => {
    setAllergens((prev) =>
      prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value],
    );
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);

    const hasLat = latitude.trim() !== '';
    const hasLng = longitude.trim() !== '';
    if (hasLat !== hasLng) {
      setError('Enter both latitude and longitude, or leave both blank to use city centroid ETA.');
      return;
    }

    const latVal = hasLat ? Number(latitude) : null;
    const lngVal = hasLng ? Number(longitude) : null;
    if (hasLat && (!Number.isFinite(latVal) || latVal < -90 || latVal > 90)) {
      setError('Latitude must be between -90 and 90.');
      return;
    }
    if (hasLng && (!Number.isFinite(lngVal) || lngVal < -180 || lngVal > 180)) {
      setError('Longitude must be between -180 and 180.');
      return;
    }

    const budgetTrimmed = defaultBudget.trim();
    const budgetVal = budgetTrimmed === '' ? null : Number(budgetTrimmed);
    if (budgetVal !== null && (!Number.isFinite(budgetVal) || budgetVal <= 0)) {
      setError('Default budget must be greater than ₹0 (or leave blank).');
      return;
    }

    setSaving(true);
    try {
      await onSave({
        city,
        address: address.trim() || null,
        latitude: latVal,
        longitude: lngVal,
        diet,
        allergens,
        defaultBudget: budgetVal,
      });
      onClose?.();
    } catch (err) {
      setError(err?.message || 'Could not save profile preferences.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-modal-title"
      >
        <div className="modal-header">
          <h2 id="profile-modal-title">Delivery &amp; Safety Profile</h2>
          <button
            type="button"
            className="btn btn-ghost btn-icon-sm"
            onClick={onClose}
            aria-label="Close profile dialog"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'contents' }}>
          <div className="modal-body">
            {error && (
              <div className="alert-banner error" role="alert">
                <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            <div className="field-grid">
              <div className="field">
                <label htmlFor="profile-city">City</label>
                <select
                  id="profile-city"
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
                <label htmlFor="profile-budget">Default Budget (₹)</label>
                <input
                  id="profile-budget"
                  type="number"
                  min="1"
                  max="50000"
                  step="50"
                  placeholder="Optional"
                  value={defaultBudget}
                  onChange={(e) => setDefaultBudget(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="profile-address">Delivery Address</label>
              <input
                id="profile-address"
                type="text"
                placeholder="Street, area, landmark (optional)"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
            </div>

            <div className="field-grid">
              <div className="field">
                <label htmlFor="profile-lat">Latitude (optional)</label>
                <input
                  id="profile-lat"
                  type="number"
                  step="any"
                  placeholder="e.g. 12.9716"
                  value={latitude}
                  onChange={(e) => setLatitude(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="profile-lng">Longitude (optional)</label>
                <input
                  id="profile-lng"
                  type="number"
                  step="any"
                  placeholder="e.g. 77.5946"
                  value={longitude}
                  onChange={(e) => setLongitude(e.target.value)}
                />
              </div>
            </div>
            <p style={{ margin: '-8px 0 0', fontSize: 11.5, color: 'var(--ink-muted)' }}>
              Without coordinates, ETA uses your city centroid and labels itself as an estimate.
            </p>

            <div className="field">
              <label>Dietary Preference</label>
              <div className="chip-select-group" role="group" aria-label="Dietary preference">
                {DIET_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`chip-toggle diet diet-${opt.value} ${diet === opt.value ? 'selected' : ''}`}
                    aria-pressed={diet === opt.value}
                    onClick={() => setDiet(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <label>Allergen Exclusions (server-enforced)</label>
              <div className="chip-select-group" role="group" aria-label="Allergen exclusions">
                {CANONICAL_ALLERGENS.map((item) => {
                  const selected = allergens.includes(item.value);
                  return (
                    <button
                      key={item.value}
                      type="button"
                      className={`chip-toggle allergen ${selected ? 'selected' : ''}`}
                      aria-pressed={selected}
                      onClick={() => toggleAllergen(item.value)}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="disclaimer-note">
              <Info size={14} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
              <span>{profile?.allergenDisclaimer || DEFAULT_ALLERGEN_DISCLAIMER}</span>
            </div>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? (
                <>
                  <Loader2 size={14} className="spin" aria-hidden="true" />
                  Saving…
                </>
              ) : (
                <>
                  <Save size={14} aria-hidden="true" />
                  Save Preferences
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
