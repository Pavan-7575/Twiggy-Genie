import { config } from '../config/env.js';
import { TX_OPTIONS, getPrisma } from '../db/client.js';
import { AppError } from '../middleware/error.js';
import { computeEta } from './eta.js';
import {
  ALLERGEN_DISCLAIMER,
  evaluateDishSafety,
  isRestaurantOpen,
  requiresHighValueApproval,
  wrapUntrustedText,
} from './guardrails.js';
import { computeCartHash, computeCartTotals, fromPaise, toPaise } from './pricing.js';

export const MAX_ITEM_QUANTITY = 50;

/**
 * Compute budget comparison using integer paise arithmetic.
 * @param {number} totalPaise
 * @param {unknown} rawBudget
 */
export function buildBudgetComparison(totalPaise, rawBudget) {
  if (rawBudget === null || rawBudget === undefined || rawBudget === '') {
    return {
      budget: null,
      total: fromPaise(totalPaise),
      withinBudget: null,
      difference: null,
    };
  }

  let budgetPaise;
  try {
    budgetPaise = toPaise(rawBudget);
  } catch {
    return {
      budget: null,
      total: fromPaise(totalPaise),
      withinBudget: null,
      difference: null,
    };
  }

  if (budgetPaise <= 0) {
    return {
      budget: null,
      total: fromPaise(totalPaise),
      withinBudget: null,
      difference: null,
    };
  }

  const diffPaise = budgetPaise - totalPaise;
  return {
    budget: fromPaise(budgetPaise),
    total: fromPaise(totalPaise),
    withinBudget: diffPaise >= 0,
    difference: fromPaise(diffPaise),
  };
}

/**
 * Acquire a row-level lock on a cart inside a Prisma transaction.
 * @param {any} tx
 * @param {string} cartId
 * @param {{ lockCart?: (tx: any, cartId: string) => Promise<void> }} deps
 */
export async function lockCartRow(tx, cartId, deps = {}) {
  if (typeof deps.lockCart === 'function') {
    await deps.lockCart(tx, cartId);
    return;
  }
  if (typeof tx.$queryRaw === 'function') {
    await tx.$queryRaw`SELECT id FROM carts WHERE id = ${cartId}::uuid FOR UPDATE`;
  }
}

/**
 * Invalidate all pending order confirmations tied to a cart inside the same
 * transaction as any cart mutation.
 *
 * @param {any} tx
 * @param {string} cartId
 */
export async function invalidatePendingConfirmations(tx, cartId) {
  await tx.orderConfirmation.updateMany({
    where: {
      cartId,
      status: 'PENDING',
    },
    data: {
      status: 'INVALIDATED',
    },
  });
}

/**
 * Load an existing cart for a user or create a new empty one.
 * @param {any} tx
 * @param {string} userId
 */
export async function getOrCreateCart(tx, userId) {
  const existing = await tx.cart.findUnique({
    where: { userId },
    include: {
      restaurant: true,
      items: {
        include: {
          dish: {
            include: { restaurant: true },
          },
        },
        orderBy: { dishId: 'asc' },
      },
    },
  });

  if (existing) {
    return existing;
  }

  return tx.cart.create({
    data: {
      userId,
      restaurantId: null,
      version: 1,
    },
    include: {
      restaurant: true,
      items: {
        include: {
          dish: {
            include: { restaurant: true },
          },
        },
        orderBy: { dishId: 'asc' },
      },
    },
  });
}

/**
 * Format a cart record into the canonical API/MCP view with exact paise
 * totals, ETA estimate, budget comparison, and current safety warnings.
 *
 * @param {any} cart
 * @param {any} user
 */
export function formatCartView(cart, user) {
  const rawItems = Array.isArray(cart?.items) ? cart.items : [];
  if (rawItems.length === 0) {
    return {
      cartId: cart?.id ?? null,
      version: cart?.version ?? 1,
      restaurant: null,
      items: [],
      itemCount: 0,
      subtotal: 0,
      deliveryFee: 0,
      total: 0,
      cartHash: null,
      etaMinutes: null,
      etaPrecision: 'unavailable',
      distanceKm: null,
      requiresHighValueApproval: false,
      highValueThresholdInr: config.highValueThresholdInr,
      budgetComparison: buildBudgetComparison(0, user?.defaultBudget),
      hasSafetyWarnings: false,
      warnings: [],
      allergenDisclaimer: ALLERGEN_DISCLAIMER,
    };
  }

  const restaurant =
    cart.restaurant ?? rawItems[0]?.dish?.restaurant ?? null;

  const totalsInput = rawItems.map((item) => ({
    dishId: item.dishId,
    quantity: item.quantity,
    unitPricePaise: toPaise(item.dish.price),
  }));

  const totals = computeCartTotals(totalsInput, config.deliveryFeeInr);
  const cartHash = computeCartHash({
    restaurantId: cart.restaurantId ?? restaurant?.id ?? '',
    items: totalsInput,
  });

  const lineByDishId = new Map(totals.lineItems.map((line) => [line.dishId, line]));
  const warnings = [];
  if (restaurant) {
    const openStatus = isRestaurantOpen(restaurant);
    if (!openStatus.open) {
      warnings.push(
        openStatus.reason || `${restaurant.name} is currently closed and cannot accept orders.`,
      );
    }
  }

  const items = rawItems.map((item) => {
    const dish = item.dish;
    const line = lineByDishId.get(item.dishId);
    const safety = evaluateDishSafety(dish, user);
    if (!safety.allowed) {
      warnings.push(`${dish.name} (${dish.id}): ${safety.reasons.join('; ')}`);
    }
    return {
      id: item.id,
      dish_id: dish.id,
      dishId: dish.id,
      name: dish.name,
      quantity: item.quantity,
      unitPrice: line.unitPrice,
      lineTotal: line.lineTotal,
      vegType: dish.vegType,
      jainFriendly: Boolean(dish.jainFriendly),
      spiceLevel: dish.spiceLevel,
      allergens: Array.isArray(dish.allergens) ? dish.allergens : null,
      prepMinutes: dish.prepMinutes,
      safe: safety.allowed,
      blockedReasons: safety.reasons,
    };
  });

  const eta = restaurant
    ? computeEta({
        restaurant,
        user,
        prepMinutesList: rawItems.map((item) => Number(item.dish.prepMinutes)),
      })
    : {
        etaMinutes: null,
        etaPrecision: 'unavailable',
        distanceKm: null,
      };

  return {
    cartId: cart.id,
    version: cart.version,
    restaurant: restaurant
      ? {
          id: restaurant.id,
          name: restaurant.name,
          city: restaurant.city,
          cuisine: restaurant.cuisine,
          description: wrapUntrustedText(restaurant.description ?? ''),
          openHours: restaurant.openHours,
          isOpen: isRestaurantOpen(restaurant).open,
          rating: Number(restaurant.rating),
        }
      : null,
    items,
    itemCount: totals.itemCount,
    subtotal: totals.subtotal,
    deliveryFee: totals.deliveryFee,
    total: totals.total,
    cartHash,
    etaMinutes: eta.etaMinutes,
    etaPrecision: eta.etaPrecision,
    distanceKm: eta.distanceKm,
    requiresHighValueApproval: requiresHighValueApproval(totals.total),
    highValueThresholdInr: config.highValueThresholdInr,
    budgetComparison: buildBudgetComparison(totals.totalPaise, user?.defaultBudget),
    hasSafetyWarnings: warnings.length > 0,
    warnings,
    allergenDisclaimer: ALLERGEN_DISCLAIMER,
  };
}

/**
 * Add or set the quantity of a dish in the authenticated user's cart.
 * Enforces single-restaurant rule, `isOpen === true`, diet + allergen safety,
 * positive integer cap `1..50`, pending-confirmation invalidation, and version
 * bump in one ACID transaction.
 *
 * `mode: 'set', quantity: 0` removes the item and clears `cart.restaurantId = null`
 * when the last item is removed.
 *
 * @param {{
 *   user: { id: string, city?: string, diet?: string, allergens?: string[], defaultBudget?: unknown, latitude?: number | null, longitude?: number | null },
 *   dishId: string,
 *   quantity: number,
 *   mode?: 'add' | 'set',
 * }} params
 * @param {{ prisma?: any, lockCart?: (tx: any, cartId: string) => Promise<void> }} [deps]
 */
export async function addToCart(params, deps = {}) {
  const prisma = deps.prisma ?? getPrisma();
  const { user, dishId, quantity, mode = 'add' } = params;

  const trimmedDishId = String(dishId ?? '').trim();
  if (!trimmedDishId) {
    throw new AppError(400, 'INVALID_DISH_ID', 'A valid dish_id is required.');
  }

  if (mode !== 'add' && mode !== 'set') {
    throw new AppError(400, 'INVALID_MODE', "Cart mode must be 'add' or 'set'.");
  }

  if (!Number.isInteger(quantity)) {
    throw new AppError(400, 'INVALID_QUANTITY', 'Quantity must be an integer.');
  }

  if (mode === 'add' && (quantity < 1 || quantity > MAX_ITEM_QUANTITY)) {
    throw new AppError(
      400,
      'INVALID_QUANTITY',
      `Quantity for mode 'add' must be between 1 and ${MAX_ITEM_QUANTITY}.`,
    );
  }

  if (mode === 'set' && (quantity < 0 || quantity > MAX_ITEM_QUANTITY)) {
    throw new AppError(
      400,
      'INVALID_QUANTITY',
      `Quantity for mode 'set' must be between 0 and ${MAX_ITEM_QUANTITY}.`,
    );
  }

  return prisma.$transaction(async (tx) => {
    const activeUser =
      (await tx.user?.findUnique?.({ where: { id: user.id } })) ?? user;

    const dish = await tx.dish.findUnique({
      where: { id: trimmedDishId },
      include: { restaurant: true },
    });

    if (!dish) {
      throw new AppError(404, 'DISH_NOT_FOUND', `Dish ${trimmedDishId} was not found.`);
    }

    const stubCart = await getOrCreateCart(tx, activeUser.id);
    await lockCartRow(tx, stubCart.id, deps);
    // Re-read cart state AFTER holding the FOR UPDATE row lock (prevents TOCTOU races).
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

    const currentItems = Array.isArray(cart.items) ? cart.items : [];
    const existingItem =
      currentItems.find((item) => item.dishId === dish.id) ?? null;

    // Always allow removing items, even if restaurant later closed or profile changed.
    if (mode === 'set' && quantity === 0) {
      if (existingItem) {
        await tx.cartItem.delete({
          where: { id: existingItem.id },
        });
      }

      const remainingCount = existingItem
        ? currentItems.length - 1
        : currentItems.length;

      await tx.cart.update({
        where: { id: cart.id },
        data: {
          version: { increment: 1 },
          ...(remainingCount === 0 ? { restaurantId: null } : {}),
        },
      });
      await invalidatePendingConfirmations(tx, cart.id);

      const refreshed = await getOrCreateCart(tx, activeUser.id);
      return formatCartView(refreshed, activeUser);
    }

    // Adding or setting positive quantity: enforce open restaurant + safety + single restaurant.
    const openStatus = isRestaurantOpen(dish.restaurant);
    if (!openStatus.open) {
      throw new AppError(
        409,
        'RESTAURANT_CLOSED',
        openStatus.reason || `${dish.restaurant.name} is currently closed and cannot accept orders.`,
        { restaurantId: dish.restaurantId, dishId: dish.id },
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
        `Cannot add ${dish.name} (${dish.id}): ${safety.reasons.join(' ')}`,
        {
          dishId: dish.id,
          reasons: safety.reasons,
          blockedAllergens: safety.blockedAllergens,
        },
      );
    }

    if (
      currentItems.length > 0 &&
      cart.restaurantId &&
      cart.restaurantId !== dish.restaurantId
    ) {
      throw new AppError(
        409,
        'DIFFERENT_RESTAURANT',
        `Your cart already has items from ${cart.restaurant?.name ?? cart.restaurantId} (${cart.restaurantId}). Clear your cart or remove existing items before adding from ${dish.restaurant.name} (${dish.restaurantId}).`,
        {
          currentRestaurantId: cart.restaurantId,
          requestedRestaurantId: dish.restaurantId,
        },
      );
    }

    const nextQuantity =
      mode === 'add' ? (existingItem?.quantity ?? 0) + quantity : quantity;

    if (nextQuantity > MAX_ITEM_QUANTITY) {
      throw new AppError(
        400,
        'QUANTITY_LIMIT_EXCEEDED',
        `Quantity for ${dish.name} (${dish.id}) cannot exceed ${MAX_ITEM_QUANTITY}.`,
        { dishId: dish.id, maxQuantity: MAX_ITEM_QUANTITY, requestedQuantity: nextQuantity },
      );
    }

    await tx.cartItem.upsert({
      where: {
        cartId_dishId: {
          cartId: cart.id,
          dishId: dish.id,
        },
      },
      create: {
        cartId: cart.id,
        dishId: dish.id,
        quantity: nextQuantity,
      },
      update: {
        quantity: nextQuantity,
      },
    });

    await tx.cart.update({
      where: { id: cart.id },
      data: {
        restaurantId: dish.restaurantId,
        version: { increment: 1 },
      },
    });
    await invalidatePendingConfirmations(tx, cart.id);

    const refreshed = await getOrCreateCart(tx, activeUser.id);
    return formatCartView(refreshed, activeUser);
  }, TX_OPTIONS);
}

/**
 * Retrieve the authenticated user's current cart view.
 *
 * @param {{ user: { id: string, city?: string, diet?: string, allergens?: string[], defaultBudget?: unknown, latitude?: number | null, longitude?: number | null } }} params
 * @param {{ prisma?: any }} [deps]
 */
export async function viewCart(params, deps = {}) {
  const prisma = deps.prisma ?? getPrisma();
  const { user } = params;
  const activeUser =
    (await prisma.user?.findUnique?.({ where: { id: user.id } })) ?? user;
  const cart = await getOrCreateCart(prisma, activeUser.id);
  return formatCartView(cart, activeUser);
}

/**
 * Remove all items from the user's cart, reset `restaurantId = null`,
 * increment `version`, and invalidate all pending confirmations atomically.
 *
 * @param {{ user: { id: string, city?: string, diet?: string, allergens?: string[], defaultBudget?: unknown } }} params
 * @param {{ prisma?: any, lockCart?: (tx: any, cartId: string) => Promise<void> }} [deps]
 */
export async function clearCart(params, deps = {}) {
  const prisma = deps.prisma ?? getPrisma();
  const { user } = params;

  return prisma.$transaction(async (tx) => {
    const activeUser =
      (await tx.user?.findUnique?.({ where: { id: user.id } })) ?? user;
    const stubCart = await getOrCreateCart(tx, activeUser.id);
    await lockCartRow(tx, stubCart.id, deps);
    // Re-read cart state AFTER holding the FOR UPDATE row lock (prevents TOCTOU races).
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

    await tx.cartItem.deleteMany({
      where: { cartId: cart.id },
    });

    await tx.cart.update({
      where: { id: cart.id },
      data: {
        restaurantId: null,
        version: { increment: 1 },
      },
    });
    await invalidatePendingConfirmations(tx, cart.id);

    const refreshed = await getOrCreateCart(tx, activeUser.id);
    return formatCartView(refreshed, activeUser);
  }, TX_OPTIONS);
}
