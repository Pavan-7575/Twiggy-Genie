import { createHash } from 'node:crypto';
import { config } from '../config/env.js';

const DECIMAL_PATTERN = /^([+-]?)(\d+)(?:\.(\d+))?$/;

/**
 * Convert an INR amount (`number`, decimal `string`, or `Prisma.Decimal`-like
 * object) into integer paise without IEEE-754 floating-point drift.
 *
 * Rounds half-away-from-zero when more than 2 fractional digits are present.
 *
 * @param {number | string | { toString(): string }} value
 * @returns {number}
 */
export function toPaise(value) {
  if (value === null || value === undefined || value === '') {
    throw new TypeError(`Invalid monetary value: ${String(value)}`);
  }

  let raw;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(`Monetary value must be finite: ${String(value)}`);
    }
    raw = value.toString();
  } else if (typeof value === 'string') {
    raw = value.trim();
  } else if (typeof value === 'object' && typeof value.toString === 'function') {
    raw = String(value.toString()).trim();
  } else {
    throw new TypeError(`Unsupported monetary value type: ${typeof value}`);
  }

  const match = DECIMAL_PATTERN.exec(raw);
  if (!match) {
    throw new TypeError(`Invalid decimal monetary string: "${raw}"`);
  }

  const sign = match[1] === '-' ? -1 : 1;
  const wholePart = match[2];
  const fracPart = match[3] ?? '';

  const paddedFrac = `${fracPart}00`;
  const paiseDigits = paddedFrac.slice(0, 2);
  let paise = Number(wholePart) * 100 + Number(paiseDigits);

  if (fracPart.length > 2 && Number(fracPart[2]) >= 5) {
    paise += 1;
  }

  const signed = sign * paise;
  if (!Number.isSafeInteger(signed)) {
    throw new RangeError(`Monetary value exceeds safe integer paise: "${raw}"`);
  }
  return signed === 0 ? 0 : signed;
}

/**
 * Convert integer paise to an exact 2-decimal INR number.
 *
 * @param {number} paise
 * @returns {number}
 */
export function fromPaise(paise) {
  if (!Number.isSafeInteger(paise)) {
    throw new TypeError(`Paise must be a safe integer, received: ${String(paise)}`);
  }
  const rupees = Number((paise / 100).toFixed(2));
  return rupees === 0 ? 0 : rupees;
}

/**
 * Format an INR amount cleanly using Indian digit grouping (e.g. `₹1,234.50`,
 * `₹343`, `₹0`).
 *
 * @param {number | string | { toString(): string }} value
 * @returns {string}
 */
export function formatInr(value) {
  const paise = toPaise(value);
  const amount = fromPaise(paise);
  const hasFraction = paise % 100 !== 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(amount);
}

/**
 * Resolve integer unit price in paise from a cart/order item shape.
 * @param {Record<string, any>} item
 * @returns {number}
 */
function extractUnitPricePaise(item) {
  if (item.unitPricePaise !== undefined) {
    if (!Number.isSafeInteger(item.unitPricePaise) || item.unitPricePaise < 0) {
      throw new TypeError(
        `unitPricePaise must be a non-negative integer, received: ${String(item.unitPricePaise)}`,
      );
    }
    return item.unitPricePaise;
  }
  const rawPrice =
    item.unitPrice ?? item.unit_price ?? item.price ?? item.unitPriceSnapshot;
  const paise = toPaise(rawPrice);
  if (paise < 0) {
    throw new RangeError(`Unit price cannot be negative: ${fromPaise(paise)}`);
  }
  return paise;
}

/**
 * Compute authoritative cart totals using integer paise math only.
 *
 * @param {Array<Record<string, any>>} items
 * @param {number | string} [deliveryFeeInr]
 * @returns {{
 *   subtotal: number,
 *   deliveryFee: number,
 *   total: number,
 *   subtotalPaise: number,
 *   deliveryFeePaise: number,
 *   totalPaise: number,
 *   itemCount: number,
 *   lineItems: Array<{
 *     dishId: string,
 *     quantity: number,
 *     unitPrice: number,
 *     unitPricePaise: number,
 *     lineTotal: number,
 *     lineTotalPaise: number
 *   }>
 * }}
 */
export function computeCartTotals(items, deliveryFeeInr = config.deliveryFeeInr) {
  if (!Array.isArray(items)) {
    throw new TypeError('Cart items must be an array.');
  }

  let subtotalPaise = 0;
  let itemCount = 0;
  const lineItems = [];

  for (const item of items) {
    const dishId = String(item.dishId ?? item.dish_id ?? item.id ?? '');
    const quantity = item.quantity;
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new RangeError(
        `Item quantity for ${dishId || 'dish'} must be a positive integer, received: ${String(quantity)}`,
      );
    }
    const unitPricePaise = extractUnitPricePaise(item);
    const lineTotalPaise = unitPricePaise * quantity;
    if (!Number.isSafeInteger(lineTotalPaise)) {
      throw new RangeError(`Line total overflow for dish ${dishId}`);
    }

    subtotalPaise += lineTotalPaise;
    itemCount += quantity;
    lineItems.push({
      dishId,
      quantity,
      unitPrice: fromPaise(unitPricePaise),
      unitPricePaise,
      lineTotal: fromPaise(lineTotalPaise),
      lineTotalPaise,
    });
  }

  const deliveryFeePaise = items.length === 0 ? 0 : toPaise(deliveryFeeInr);
  if (deliveryFeePaise < 0) {
    throw new RangeError(`Delivery fee cannot be negative: ${fromPaise(deliveryFeePaise)}`);
  }

  const totalPaise = subtotalPaise + deliveryFeePaise;
  if (!Number.isSafeInteger(totalPaise)) {
    throw new RangeError('Cart total exceeds safe integer paise.');
  }

  return {
    subtotal: fromPaise(subtotalPaise),
    deliveryFee: fromPaise(deliveryFeePaise),
    total: fromPaise(totalPaise),
    subtotalPaise,
    deliveryFeePaise,
    totalPaise,
    itemCount,
    lineItems,
  };
}

/**
 * Compute a deterministic SHA-256 hex digest over sorted
 * `{ restaurantId, items: [{ dishId, quantity, unitPricePaise }] }`.
 * Used to bind an `OrderConfirmation` strictly to the exact cart state and
 * prices previewed by the user.
 *
 * @param {{ restaurantId: string | null | undefined, items: Array<Record<string, any>> }} input
 * @returns {string}
 */
export function computeCartHash({ restaurantId, items }) {
  if (!Array.isArray(items)) {
    throw new TypeError('computeCartHash requires an items array.');
  }

  const normalizedItems = items
    .map((item) => {
      const dishId = String(item.dishId ?? item.dish_id ?? '');
      const quantity = item.quantity;
      if (!Number.isInteger(quantity) || quantity <= 0) {
        throw new RangeError(
          `Cart hash item quantity must be a positive integer for ${dishId}`,
        );
      }
      const unitPricePaise = extractUnitPricePaise(item);
      return { dishId, quantity, unitPricePaise };
    })
    .sort((a, b) => {
      if (a.dishId !== b.dishId) {
        return a.dishId < b.dishId ? -1 : 1;
      }
      if (a.quantity !== b.quantity) {
        return a.quantity - b.quantity;
      }
      return a.unitPricePaise - b.unitPricePaise;
    });

  const payload = JSON.stringify({
    restaurantId: String(restaurantId ?? ''),
    items: normalizedItems,
  });

  return createHash('sha256').update(payload).digest('hex');
}
