import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Clock, RotateCcw } from 'lucide-react';
import { formatInr } from '../lib/format.js';

export function SuggestionsBar({ suggestionsData, usuals, onSelectPrompt }) {
  const scrollerRef = useRef(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const suggestions = Array.isArray(suggestionsData?.suggestions)
    ? suggestionsData.suggestions
    : [];
  const usualList = Array.isArray(usuals) ? usuals : [];

  const updateScrollHints = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 4);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    updateScrollHints();
    const el = scrollerRef.current;
    if (!el) return undefined;
    el.addEventListener('scroll', updateScrollHints, { passive: true });
    window.addEventListener('resize', updateScrollHints);
    return () => {
      el.removeEventListener('scroll', updateScrollHints);
      window.removeEventListener('resize', updateScrollHints);
    };
  }, [updateScrollHints, suggestions.length, usualList.length]);

  const scrollByAmount = (delta) => {
    scrollerRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
  };

  if (suggestions.length === 0 && usualList.length === 0) {
    return null;
  }

  const timeLabel = suggestionsData?.label || suggestionsData?.mealPeriod || 'Suggestions';
  const istHour = suggestionsData?.istHour;

  return (
    <div className="suggestions-bar-wrap" role="region" aria-label="Time-of-day suggestions and usuals">
      {canScrollLeft && (
        <button
          type="button"
          className="suggestions-scroll-btn left"
          onClick={() => scrollByAmount(-260)}
          aria-label="Scroll suggestions left"
        >
          <ChevronLeft size={14} aria-hidden="true" />
        </button>
      )}
      <div className="suggestions-bar" ref={scrollerRef}>
        {usualList.length > 0 && (
          <>
            <span className="suggestions-label" style={{ color: 'var(--veg-green)' }}>
              <RotateCcw size={13} strokeWidth={1.5} aria-hidden="true" />
              Your usual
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
              <Clock size={13} strokeWidth={1.5} aria-hidden="true" />
              {timeLabel}
              {typeof istHour === 'number' && (
                <span className="mono tabular" style={{ fontWeight: 400, fontSize: 11 }}>
                  {String(istHour).padStart(2, '0')}:00 IST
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
      {canScrollRight && (
        <button
          type="button"
          className="suggestions-scroll-btn right"
          onClick={() => scrollByAmount(260)}
          aria-label="Scroll suggestions right"
        >
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
