import { getPrisma } from '../db/client.js';
import {
  ALLERGEN_DISCLAIMER,
  evaluateDishSafety,
  isRestaurantOpen,
} from './guardrails.js';
import { fromPaise, toPaise } from './pricing.js';

/**
 * G2: Compute a user's real "usual" dishes and favorite restaurants directly
 * from persisted order history (`orders` + `order_items`).
 *
 * Never hardcodes restaurants or dishes; returns empty lists for new users.
 *
 * @param {{ user: { id: string, diet?: string, allergens?: string[] }, limit?: number }} params
 * @param {{ prisma?: any }} [deps]
 */
export async function getUserUsuals(params, deps = {}) {
  const prisma = deps.prisma ?? getPrisma();
  const { user, limit = 6 } = params;
  const clampedLimit = Math.min(20, Math.max(1, Number.parseInt(String(limit), 10) || 6));

  const activeUser =
    (await prisma.user?.findUnique?.({ where: { id: user.id } })) ?? user;

  const orders = await prisma.order.findMany({
    where: {
      userId: activeUser.id,
      status: { not: 'CANCELLED' },
    },
    include: {
      restaurant: true,
      items: {
        include: {
          dish: true,
        },
      },
    },
    orderBy: { placedAt: 'desc' },
    take: 100,
  });

  /** @type {Map<string, any>} */
  const dishStats = new Map();
  /** @type {Map<string, any>} */
  const restaurantStats = new Map();

  for (const order of orders) {
    if (order.status === 'CANCELLED') {
      continue;
    }

    const placedAtMs = new Date(order.placedAt).getTime();
    const restId = order.restaurantId;
    const restaurant = order.restaurant ?? null;

    if (restId) {
      const existingRest = restaurantStats.get(restId) ?? {
        restaurantId: restId,
        restaurantName: restaurant?.name ?? restId,
        cuisine: restaurant?.cuisine ?? null,
        city: restaurant?.city ?? null,
        isOpen: restaurant ? isRestaurantOpen(restaurant).open : false,
        orderCount: 0,
        lastOrderedAtMs: 0,
      };
      existingRest.orderCount += 1;
      existingRest.lastOrderedAtMs = Math.max(existingRest.lastOrderedAtMs, placedAtMs);
      restaurantStats.set(restId, existingRest);
    }

    const items = Array.isArray(order.items) ? order.items : [];
    const seenDishesInOrder = new Set();

    for (const item of items) {
      const key = `${restId}:${item.dishId}`;
      const liveDish = item.dish ?? null;
      const safety = liveDish
        ? evaluateDishSafety(liveDish, activeUser)
        : { allowed: false, reasons: ['Dish is no longer available in the catalog.'] };

      const entry = dishStats.get(key) ?? {
        dish_id: item.dishId,
        dishId: item.dishId,
        name: liveDish?.name ?? item.dishNameSnapshot,
        restaurantId: restId,
        restaurantName: restaurant?.name ?? restId,
        cuisine: restaurant?.cuisine ?? null,
        isOpen: restaurant ? isRestaurantOpen(restaurant).open : false,
        vegType: liveDish?.vegType ?? null,
        spiceLevel: liveDish?.spiceLevel ?? null,
        allergens: Array.isArray(liveDish?.allergens) ? liveDish.allergens : null,
        currentPrice: liveDish
          ? fromPaise(toPaise(liveDish.price))
          : fromPaise(toPaise(item.unitPriceSnapshot)),
        orderCount: 0,
        totalQuantity: 0,
        lastOrderedAtMs: 0,
        safe: Boolean(safety.allowed && restaurant && isRestaurantOpen(restaurant).open),
        unavailableReason: !restaurant || !isRestaurantOpen(restaurant).open
          ? 'Restaurant is currently closed.'
          : safety.allowed
            ? null
            : safety.reasons.join('; '),
      };

      if (!seenDishesInOrder.has(key)) {
        entry.orderCount += 1;
        seenDishesInOrder.add(key);
      }
      entry.totalQuantity += Number(item.quantity) || 0;
      entry.lastOrderedAtMs = Math.max(entry.lastOrderedAtMs, placedAtMs);
      dishStats.set(key, entry);
    }
  }

  const usuals = [...dishStats.values()]
    .sort((a, b) => {
      if (b.orderCount !== a.orderCount) {
        return b.orderCount - a.orderCount;
      }
      if (b.lastOrderedAtMs !== a.lastOrderedAtMs) {
        return b.lastOrderedAtMs - a.lastOrderedAtMs;
      }
      return b.totalQuantity - a.totalQuantity;
    })
    .slice(0, clampedLimit)
    .map(({ lastOrderedAtMs, ...rest }) => ({
      ...rest,
      lastOrderedAt: new Date(lastOrderedAtMs).toISOString(),
    }));

  const topRestaurants = [...restaurantStats.values()]
    .sort((a, b) => {
      if (b.orderCount !== a.orderCount) {
        return b.orderCount - a.orderCount;
      }
      return b.lastOrderedAtMs - a.lastOrderedAtMs;
    })
    .slice(0, 5)
    .map(({ lastOrderedAtMs, ...rest }) => ({
      ...rest,
      lastOrderedAt: new Date(lastOrderedAtMs).toISOString(),
    }));

  return {
    usuals,
    topRestaurants,
    totalOrdersAnalyzed: orders.length,
    allergenDisclaimer: ALLERGEN_DISCLAIMER,
  };
}
