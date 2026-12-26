import { CANONICAL_ALLERGENS, DIET_OPTIONS } from './constants.js';

const ALLERGEN_LABEL_MAP = new Map(
  CANONICAL_ALLERGENS.map((item) => [item.value, item.label]),
);

const DIET_LABEL_MAP = new Map(
  DIET_OPTIONS.map((item) => [item.value, item.label]),
);

export function formatInr(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '₹0';
  const hasDecimals = Math.abs(num % 1) > 0.001;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  }).format(num);
}

export function formatAllergen(raw) {
  if (!raw) return '';
  const key = String(raw).trim().toLowerCase();
  return ALLERGEN_LABEL_MAP.get(key) || key.replace(/_/g, ' ');
}

export function formatDiet(raw) {
  if (!raw) return 'Veg';
  const key = String(raw).trim().toLowerCase();
  return DIET_LABEL_MAP.get(key) || key;
}

export function formatTimeShort(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatCountdown(expiresAt, nowMs) {
  if (!expiresAt) return null;
  const target = new Date(expiresAt).getTime();
  if (Number.isNaN(target)) return null;
  const diffSec = Math.max(0, Math.floor((target - nowMs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return {
    expired: diffSec <= 0,
    secondsLeft: diffSec,
    text: `${mins}:${String(secs).padStart(2, '0')}`,
  };
}

export function formatEtaPrecision(precision) {
  switch (precision) {
    case 'coordinates':
      return 'Exact coords ETA';
    case 'city_centroid_estimate':
      return 'City-centroid est.';
    case 'unavailable':
      return 'ETA unavailable';
    default:
      return precision ? String(precision).replace(/_/g, ' ') : '';
  }
}

export function spiceLabel(level) {
  const n = Number(level);
  if (!Number.isFinite(n)) return '';
  if (n <= 0) return 'Spice 0 · No spice';
  if (n === 1) return 'Spice 1 · Mild';
  if (n === 2) return 'Spice 2 · Light';
  if (n === 3) return 'Spice 3 · Medium';
  if (n === 4) return 'Spice 4 · Hot';
  return 'Spice 5 · Fiery';
}

export function normalizeProfile(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const user = raw.user && typeof raw.user === 'object' ? raw.user : raw;
  const budgetRaw = user.defaultBudget ?? user.default_budget ?? user.budget;
  const latRaw = user.latitude ?? user.lat;
  const lngRaw = user.longitude ?? user.lng;
  return {
    id: user.id ?? user.userId ?? null,
    email: user.email ?? null,
    isEvalUser: Boolean(user.isEvalUser ?? user.is_eval_user),
    city: user.city || 'Bengaluru',
    address: user.address || '',
    latitude: latRaw === null || latRaw === undefined || latRaw === '' ? null : Number(latRaw),
    longitude: lngRaw === null || lngRaw === undefined || lngRaw === '' ? null : Number(lngRaw),
    diet: user.diet || 'veg',
    allergens: Array.isArray(user.allergens) ? user.allergens : [],
    defaultBudget:
      budgetRaw === null || budgetRaw === undefined || budgetRaw === ''
        ? null
        : Number(budgetRaw),
    allergenDisclaimer:
      raw.allergenDisclaimer ||
      raw.allergen_disclaimer ||
      user.allergenDisclaimer ||
      null,
  };
}

export function normalizeCart(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      restaurantId: null,
      restaurantName: null,
      restaurantCity: null,
      restaurantOpen: true,
      items: [],
      subtotal: 0,
      deliveryFee: 0,
      total: 0,
      itemCount: 0,
      version: 0,
      budgetComparison: null,
      requiresHighValueApproval: false,
    };
  }
  const src = raw.cart && typeof raw.cart === 'object' ? raw.cart : raw;
  const rawItems = Array.isArray(src.items) ? src.items : [];
  const items = rawItems.map((it) => {
    const unitPrice = Number(it.unitPrice ?? it.unit_price ?? it.price ?? 0);
    const quantity = Number(it.quantity ?? 1);
    return {
      dishId: it.dishId ?? it.dish_id ?? it.id,
      name: it.name ?? it.dishName ?? it.dish_name ?? 'Dish',
      vegType: it.vegType ?? it.veg_type ?? 'veg',
      jainFriendly: Boolean(it.jainFriendly ?? it.jain_friendly),
      spiceLevel: it.spiceLevel ?? it.spice_level ?? null,
      allergens: Array.isArray(it.allergens) ? it.allergens : [],
      unitPrice,
      quantity,
      lineTotal: Number(it.lineTotal ?? it.line_total ?? unitPrice * quantity),
    };
  });
  const subtotal = Number(src.subtotal ?? items.reduce((s, i) => s + i.lineTotal, 0));
  const deliveryFee = Number(src.deliveryFee ?? src.delivery_fee ?? 0);
  const total = Number(src.total ?? subtotal + deliveryFee);
  const restObj = src.restaurant && typeof src.restaurant === 'object' ? src.restaurant : null;

  return {
    restaurantId: src.restaurantId ?? src.restaurant_id ?? restObj?.id ?? null,
    restaurantName:
      src.restaurantName ?? src.restaurant_name ?? restObj?.name ?? null,
    restaurantCity:
      src.restaurantCity ?? src.restaurant_city ?? restObj?.city ?? null,
    restaurantOpen:
      restObj?.isOpen ?? restObj?.is_open ?? src.isOpen ?? src.is_open ?? true,
    items,
    subtotal,
    deliveryFee,
    total,
    itemCount: Number(
      src.itemCount ??
        src.item_count ??
        items.reduce((sum, item) => sum + item.quantity, 0),
    ),
    version: Number(src.version ?? 0),
    budgetComparison: src.budgetComparison ?? src.budget_comparison ?? null,
    requiresHighValueApproval: Boolean(
      src.requiresHighValueApproval ??
        src.requires_high_value_approval ??
        total > 2000,
    ),
  };
}

export function normalizePreview(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw.preview && typeof raw.preview === 'object' ? raw.preview : raw;
  const confirmationId = src.confirmationId ?? src.confirmation_id ?? src.id ?? null;
  if (!confirmationId) return null;
  const rawItems = Array.isArray(src.items)
    ? src.items
    : Array.isArray(src.lineItems)
      ? src.lineItems
      : [];
  const items = rawItems.map((it) => {
    const unitPrice = Number(it.unitPrice ?? it.unit_price ?? it.price ?? 0);
    const quantity = Number(it.quantity ?? 1);
    return {
      dishId: it.dishId ?? it.dish_id ?? it.id,
      name: it.name ?? it.dishName ?? it.dish_name ?? 'Dish',
      unitPrice,
      quantity,
      lineTotal: Number(it.lineTotal ?? it.line_total ?? unitPrice * quantity),
      spiceLevel: it.spiceLevel ?? it.spice_level ?? null,
      allergens: Array.isArray(it.allergens) ? it.allergens : [],
    };
  });
  const subtotal = Number(src.subtotal ?? 0);
  const deliveryFee = Number(src.deliveryFee ?? src.delivery_fee ?? 0);
  const total = Number(src.total ?? src.approvedTotal ?? src.approved_total ?? subtotal + deliveryFee);

  return {
    confirmationId,
    expiresAt: src.expiresAt ?? src.expires_at ?? null,
    restaurantId: src.restaurantId ?? src.restaurant_id ?? src.restaurant?.id ?? null,
    restaurantName:
      src.restaurantName ?? src.restaurant_name ?? src.restaurant?.name ?? null,
    items,
    subtotal,
    deliveryFee,
    total,
    etaMinutes: src.etaMinutes ?? src.eta_minutes ?? null,
    etaPrecision: src.etaPrecision ?? src.eta_precision ?? 'unavailable',
    requiresHighValueApproval: Boolean(
      src.requiresHighValueApproval ??
        src.requires_high_value_approval ??
        total > 2000,
    ),
    budgetComparison: src.budgetComparison ?? src.budget_comparison ?? null,
    allergenDisclaimer: src.allergenDisclaimer ?? src.allergen_disclaimer ?? null,
  };
}

export function normalizeOrder(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw.order && typeof raw.order === 'object' ? raw.order : raw;
  const id = src.id ?? src.orderId ?? src.order_id ?? null;
  if (!id) return null;
  const rawItems = Array.isArray(src.items) ? src.items : [];
  const rawEvents = Array.isArray(src.events)
    ? src.events
    : Array.isArray(src.timeline)
      ? src.timeline
      : [];
  const restObj = src.restaurant && typeof src.restaurant === 'object' ? src.restaurant : null;

  return {
    id,
    status: src.status || 'PLACED',
    restaurantId: src.restaurantId ?? src.restaurant_id ?? restObj?.id ?? null,
    restaurantName:
      src.restaurantName ?? src.restaurant_name ?? restObj?.name ?? 'Restaurant',
    subtotal: Number(src.subtotal ?? 0),
    deliveryFee: Number(src.deliveryFee ?? src.delivery_fee ?? 0),
    total: Number(src.total ?? 0),
    etaMinutes: src.etaMinutes ?? src.eta_minutes ?? null,
    etaPrecision: src.etaPrecision ?? src.eta_precision ?? null,
    placedAt: src.placedAt ?? src.placed_at ?? src.createdAt ?? null,
    cancelledAt: src.cancelledAt ?? src.cancelled_at ?? null,
    updatedAt: src.updatedAt ?? src.updated_at ?? null,
    items: rawItems.map((it) => ({
      dishId: it.dishId ?? it.dish_id ?? it.id,
      name: it.dishNameSnapshot ?? it.dish_name_snapshot ?? it.name ?? 'Dish',
      unitPrice: Number(it.unitPriceSnapshot ?? it.unit_price_snapshot ?? it.unitPrice ?? it.price ?? 0),
      quantity: Number(it.quantity ?? 1),
    })),
    events: rawEvents.map((ev) => ({
      status: ev.status,
      occurredAt: ev.occurredAt ?? ev.occurred_at ?? ev.timestamp ?? null,
    })),
  };
}

export function extractBudgetLimit(budgetComparison, profileBudget) {
  if (budgetComparison && typeof budgetComparison === 'object') {
    const val =
      budgetComparison.budget ??
      budgetComparison.limit ??
      budgetComparison.defaultBudget ??
      budgetComparison.default_budget;
    if (val !== null && val !== undefined && Number.isFinite(Number(val))) {
      return Number(val);
    }
  }
  if (profileBudget !== null && profileBudget !== undefined && Number.isFinite(Number(profileBudget))) {
    return Number(profileBudget);
  }
  return null;
}

export function isValidClerkPublishableKey(key) {
  if (!key || typeof key !== 'string') return false;
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (!trimmed.startsWith('pk_test_') && !trimmed.startsWith('pk_live_')) return false;
  if (/YOUR_|REPLACE|PLACEHOLDER|EXAMPLE|XXXX/i.test(trimmed)) return false;
  return trimmed.length > 20;
}

export function stripTextForSpeech(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let text = raw;
  // Match case-insensitively on the original text so indices never drift on Unicode (e.g. 'İ').
  while (true) {
    const open = /<untrusted_catalog_data>/i.exec(text);
    if (!open) break;
    const start = open.index;
    const bodyStart = start + open[0].length;
    const close = /<\/untrusted_catalog_data>/i.exec(text.slice(bodyStart));
    if (!close) {
      text = `${text.slice(0, start)} catalog description omitted `;
      break;
    }
    const end = bodyStart + close.index + close[0].length;
    text = `${text.slice(0, start)} catalog description omitted ${text.slice(end)}`;
  }
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]{0,300})`/g, '$1')
    .replace(/\[([^\]]{0,200})\]\([^)]{0,1000}\)/g, '$1')
    .replace(/[*_~>#]+/g, ' ')
    .replace(/\b[RD]\d{3,5}\b/g, ' ')
    .replace(/[₹]/g, 'rupees ')
    .replace(/\|/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
}
