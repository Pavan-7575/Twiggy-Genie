import React from 'react';
import { Clock, RotateCcw, Sparkles } from 'lucide-react';
import { formatInr } from '../lib/format.js';

export function SuggestionsBar({ suggestionsData, usuals, onSelectPrompt }) {
  const suggestions = Array.isArray(suggestionsData?.suggestions)
    ? suggestionsData.suggestions
    : [];
  const usualList = Array.isArray(usuals) ? usuals : [];

  if (suggestions.length === 0 && usualList.length === 0) {
    return null;
  }

  const timeLabel = suggestionsData?.label || suggestionsData?.mealPeriod || 'Suggestions';
  const istHour = suggestionsData?.istHour;

  return (
    <div className="suggestions-bar" role="region" aria-label="Time-of-day suggestions and usuals">
      {usualList.length > 0 && (
        <>
          <span className="suggestions-label" style={{ color: 'var(--veg-green)' }}>
            <RotateCcw size={12} aria-hidden="true" />
            Your Usual
          </span>
          <div className="suggestions-chips">
            {usualList.slice(0, 4).map((item, idx) => {
              const dishName = item.dishName || item.dish_name || item.name || 'Reorder item';
              const dishId = item.dishId || item.dish_id;
              const restaurantName = item.restaurantName || item.restaurant_name || '';
              const price = item.currentPrice ?? item.current_price ?? item.price ?? item.unitPrice ?? item.unit_price;
              const count = item.orderCount ?? item.order_count ?? item.count;
              const prompt = dishId
                ? `Add my usual ${dishName} (dish_id ${dishId}) from ${restaurantName || 'my past restaurant'} to my cart and show me the cart.`
                : `Reorder ${dishName}${restaurantName ? ` from ${restaurantName}` : ''}`;

              return (
                <button
                  key={dishId || `usual-${idx}`}
                  type="button"
                  className="suggestion-chip usual"
                  onClick={() => onSelectPrompt?.(prompt)}
                  title={`${restaurantName}${count ? ` · Ordered ${count}×` : ''}`}
                >
                  <span>{dishName}</span>
                  {price !== undefined && price !== null && (
                    <span className="mono tabular" style={{ fontSize: 11, opacity: 0.85 }}>
                      {formatInr(price)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {suggestions.length > 0 && <span className="suggestions-divider" aria-hidden="true" />}
        </>
      )}

      {suggestions.length > 0 && (
        <>
          <span className="suggestions-label">
            <Clock size={12} aria-hidden="true" />
            {timeLabel}
            {typeof istHour === 'number' && (
              <span className="mono" style={{ fontWeight: 500, fontSize: 10.5 }}>
                ({String(istHour).padStart(2, '0')}:00 IST)
              </span>
            )}
          </span>
          <div className="suggestions-chips">
            {suggestions.slice(0, 6).map((item, idx) => {
              const isStr = typeof item === 'string';
              const label = isStr
                ? item
                : item.dishName || item.dish_name || item.title || item.name || 'Dish idea';
              const restaurantName = isStr ? '' : item.restaurantName || item.restaurant_name || '';
              const dishId = isStr ? null : item.dishId || item.dish_id;
              const price = isStr ? null : item.price;
              const prompt = isStr
                ? item
                : dishId
                  ? `Tell me about ${label} (dish_id ${dishId})${restaurantName ? ` from ${restaurantName}` : ''} and add it if it fits my profile.`
                  : `Show me ${label}${restaurantName ? ` at ${restaurantName}` : ''} in my city.`;

              return (
                <button
                  key={dishId || `sug-${idx}`}
                  type="button"
                  className="suggestion-chip"
                  onClick={() => onSelectPrompt?.(prompt)}
                  title={restaurantName ? `${label} · ${restaurantName}` : label}
                >
                  <Sparkles size={11} color="var(--accent-saffron)" aria-hidden="true" />
                  <span>{label}</span>
                  {price !== null && price !== undefined && (
                    <span className="mono tabular" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                      {formatInr(price)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
