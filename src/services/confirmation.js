import { config } from '../config/env.js';
import { TX_OPTIONS, getPrisma } from '../db/client.js';
import { AppError } from '../middleware/error.js';
import {
  MAX_ITEM_QUANTITY,
  buildBudgetComparison,
  getOrCreateCart,
  invalidatePendingConfirmations,
  lockCartRow,
} from './cart.js';
import { computeEta } from './eta.js';
import {
  ALLERGEN_DISCLAIMER,
  evaluateDishSafety,
  isRestaurantOpen,
  requiresHighValueApproval,
  wrapUntrustedText,
} from './guardrails.js';
import { computeCartHash, computeCartTotals, toPaise } from './pricing.js';

/**
 * Format integer paise as an exact 2-decimal string suitable for Prisma Decimal columns.
 * @param {number} paise
 * @returns {string}
 */
function paiseToDecimalString(paise) {
  return (paise / 100).toFixed(2);
}

/**
 * Create a single-use, TTL-bound `OrderConfirmation` snapshot for the user's
 * current cart after revalidating open status, diet, allergens, and totals.
 *
 * Invalidates any previous `PENDING` confirmations for the same cart in the
 * same transaction.
 *
 * @param {{ user: { id: string, city?: string, diet?: string, allergens?: string[], defaultBudget?: unknown, latitude?: number | null, longitude?: number | null } }} params
 * @param {{ prisma?: any, now?: Date | string | number, ttlSeconds?: number, lockCart?: (tx: any, cartId: string) => Promise<void> }} [deps]
 */
export async function previewOrder(params, deps = {}) {
  const prisma = deps.prisma ?? getPrisma();
  const { user } = params;
  const now = deps.now ? new Date(deps.now) : new Date();
  const ttlSeconds = deps.ttlSeconds ?? config.confirmationTtlSeconds;

  return prisma.$transaction(async (tx) => {
    const activeUser =
      (await tx.user?.findUnique?.({ where: { id: user.id } })) ?? user;
    const stubCart = await getOrCreateCart(tx, activeUser.id);
    await lockCartRow(tx, stubCart.id, deps);
    // Re-read cart state AFTER holding the FOR UPDATE row lock (prevents stale preview hash).
    const cart =
      (await tx.cart.findUnique({
        where: { id: stubCart.id },
        include: {
          restaurant: true,
          items: {
            include: { dish: { include: { restaurant: true } } },
            orderBy: { dishId: 'asc' },
          },
        },
      })) ?? stubCart;

    const items = Array.isArray(cart.items) ? cart.items : [];
    if (items.length === 0) {
      throw new AppError(
        400,
        'EMPTY_CART',
        'Your cart is empty. Add at least one dish before previewing your order.',
      );
    }

    const restaurantId = cart.restaurantId ?? items[0]?.dish?.restaurantId;
    const restaurant =
      cart.restaurant ?? items[0]?.dish?.restaurant ?? null;

    if (!restaurant || !restaurantId) {
      throw new AppError(
        409,
        'CART_CORRUPTED',
        'Cart restaurant metadata is missing. Please clear your cart and re-add items.',
      );
    }

    const openStatus = isRestaurantOpen(restaurant);
    if (!openStatus.open) {
      throw new AppError(
        409,
        'RESTAURANT_CLOSED',
        openStatus.reason || `${restaurant.name} is currently closed and cannot accept orders.`,
        { restaurantId: restaurant.id },
      );
    }

    for (const item of items) {
      const dish = item.dish;
      if (!dish || dish.restaurantId !== restaurantId) {
        throw new AppError(
          409,
          'DIFFERENT_RESTAURANT',
          'Your cart contains dishes from multiple restaurants. Clear your cart and try again.',
        );
      }

      if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_ITEM_QUANTITY) {
        throw new AppError(
          400,
          'INVALID_QUANTITY',
          `Quantity for ${dish.name} (${dish.id}) must be between 1 and ${MAX_ITEM_QUANTITY}.`,
        );
      }

      const safety = evaluateDishSafety(dish, activeUser);
      if (!safety.allowed) {
        const code =
          safety.blockedAllergens.length > 0
            ? 'ALLERGEN_VIOLATION'
            : safety.unknownMetadata
              ? 'SAFETY_METADATA_MISSING'
              : 'DIET_VIOLATION';
        throw new AppError(
          400,
          code,
          `Dish ${dish.name} (${dish.id}) cannot be ordered: ${safety.reasons.join(' ')}`,
          {
            dishId: dish.id,
            reasons: safety.reasons,
            blockedAllergens: safety.blockedAllergens,
          },
        );
      }
    }

    const pricingItems = items.map((item) => ({
      dishId: item.dishId,
      quantity: item.quantity,
      unitPricePaise: toPaise(item.dish.price),
    }));

    const totals = computeCartTotals(pricingItems, config.deliveryFeeInr);
    const cartHash = computeCartHash({
      restaurantId,
      items: pricingItems,
    });

    const eta = computeEta({
      restaurant,
      user: activeUser,
      prepMinutesList: items.map((item) => Number(item.dish.prepMinutes)),
    });

    const highValueRequired = requiresHighValueApproval(totals.total);
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);

    await invalidatePendingConfirmations(tx, cart.id);

    const confirmation = await tx.orderConfirmation.create({
      data: {
        userId: activeUser.id,
        cartId: cart.id,
        cartHash,
        subtotal: paiseToDecimalString(totals.subtotalPaise),
        deliveryFee: paiseToDecimalString(totals.deliveryFeePaise),
        approvedTotal: paiseToDecimalString(totals.totalPaise),
        requiresHighValueApproval: highValueRequired,
        status: 'PENDING',
        expiresAt,
      },
    });

    const lineByDishId = new Map(totals.lineItems.map((line) => [line.dishId, line]));
    const formattedItems = items.map((item) => {
      const line = lineByDishId.get(item.dishId);
      return {
        dish_id: item.dish.id,
        dishId: item.dish.id,
        name: item.dish.name,
        quantity: item.quantity,
        unitPrice: line.unitPrice,
        lineTotal: line.lineTotal,
        vegType: item.dish.vegType,
        jainFriendly: Boolean(item.dish.jainFriendly),
        spiceLevel: item.dish.spiceLevel,
        allergens: Array.isArray(item.dish.allergens) ? item.dish.allergens : null,
      };
    });

    return {
      confirmationId: confirmation.id,
      confirmation_id: confirmation.id,
      status: confirmation.status,
      expiresAt: new Date(confirmation.expiresAt).toISOString(),
      expiresInSeconds: ttlSeconds,
      cartVersion: cart.version,
      cartHash,
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
        description: wrapUntrustedText(restaurant.description ?? ''),
        openHours: restaurant.openHours,
        isOpen: true,
      },
      items: formattedItems,
      itemCount: totals.itemCount,
      subtotal: totals.subtotal,
      deliveryFee: totals.deliveryFee,
      total: totals.total,
      etaMinutes: eta.etaMinutes,
      etaPrecision: eta.etaPrecision,
      distanceKm: eta.distanceKm,
      requiresHighValueApproval: highValueRequired,
      highValueThresholdInr: config.highValueThresholdInr,
      budgetComparison: buildBudgetComparison(totals.totalPaise, activeUser?.defaultBudget),
      allergenDisclaimer: ALLERGEN_DISCLAIMER,
      ...(highValueRequired
        ? {
            highValueNotice: `This order exceeds ₹${config.highValueThresholdInr}. Explicit second confirmation (confirm_high_value: true) is required to place it.`,
          }
        : {}),
    };
  }, TX_OPTIONS);
}
