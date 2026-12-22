import { getPrisma } from '../db/client.js';
import { AppError } from '../middleware/error.js';
import { computeEta } from './eta.js';
import {
  ALLERGEN_DISCLAIMER,
  evaluateDishSafety,
  isRestaurantOpen,
  wrapUntrustedText,
} from './guardrails.js';
import { fromPaise, toPaise } from './pricing.js';

/**
 * Convert a Decimal/string/number price to a clean 2-decimal number.
 * @param {unknown} value
 * @returns {number}
 */
function toPriceNumber(value) {
  return Number(fromPaise(toPaise(value)));
}

/**
 * Fetch a restaurant's menu with strict diet + allergen evaluation applied to
 * every dish, preserving `dish_id` so duplicate-name dish groups stay distinct.
 *
 * When `forOrdering === true`, closed restaurants throw 409 `RESTAURANT_CLOSED`.
 *
 * @param {{
 *   user: {
 *     id?: string,
 *     city?: string,
 *     diet?: string,
 *     allergens?: string[],
 *     latitude?: number | null,
 *     longitude?: number | null,
 *   },
 *   restaurantId: string,
 *   maxPrice?: number,
 *   minSpiceLevel?: number,
 *   maxSpiceLevel?: number,
 *   includeBlocked?: boolean,
 *   forOrdering?: boolean,
 * }} params
 * @param {{ prisma?: any }} [deps]
 */
export async function getRestaurantMenu(params, deps = {}) {
  const prisma = deps.prisma ?? getPrisma();
  const {
    user,
    restaurantId,
    maxPrice,
    minSpiceLevel,
    maxSpiceLevel,
    includeBlocked = false,
    forOrdering = false,
  } = params;

  const trimmedId = String(restaurantId ?? '').trim();
  if (!trimmedId) {
    throw new AppError(400, 'INVALID_RESTAURANT_ID', 'A valid restaurant_id is required.');
  }

  const restaurant = await prisma.restaurant.findUnique({
    where: { id: trimmedId },
    include: {
      dishes: {
        orderBy: { id: 'asc' },
      },
    },
  });

  if (!restaurant) {
    throw new AppError(404, 'RESTAURANT_NOT_FOUND', `Restaurant ${trimmedId} was not found.`);
  }

  const openStatus = isRestaurantOpen(restaurant);
  if (!openStatus.open && forOrdering) {
    throw new AppError(
      409,
      'RESTAURANT_CLOSED',
      openStatus.reason || `${restaurant.name} is currently closed and not accepting orders.`,
      { restaurantId: restaurant.id, openHours: restaurant.openHours },
    );
  }

  const maxPricePaise =
    maxPrice !== undefined && maxPrice !== null ? toPaise(maxPrice) : null;

  const rawDishes = [...(Array.isArray(restaurant.dishes) ? restaurant.dishes : [])].sort(
    (a, b) => String(a.id).localeCompare(String(b.id)),
  );

  let safeCount = 0;
  let blockedCount = 0;
  let hiddenByFiltersCount = 0;
  const outputDishes = [];

  for (const dish of rawDishes) {
    const safety = evaluateDishSafety(dish, user);
    if (safety.allowed) {
      safeCount += 1;
    } else {
      blockedCount += 1;
    }

    const matchesFilters =
      (maxPricePaise === null || toPaise(dish.price) <= maxPricePaise) &&
      (minSpiceLevel === undefined ||
        minSpiceLevel === null ||
        Number(dish.spiceLevel) >= Number(minSpiceLevel)) &&
      (maxSpiceLevel === undefined ||
        maxSpiceLevel === null ||
        Number(dish.spiceLevel) <= Number(maxSpiceLevel));

    if (!matchesFilters) {
      hiddenByFiltersCount += 1;
      continue;
    }

    if (!safety.allowed && !includeBlocked) {
      continue;
    }

    outputDishes.push({
      id: dish.id,
      dish_id: dish.id,
      name: dish.name,
      vegType: dish.vegType,
      jainFriendly: Boolean(dish.jainFriendly),
      spiceLevel: dish.spiceLevel,
      allergens: Array.isArray(dish.allergens) ? dish.allergens : null,
      price: toPriceNumber(dish.price),
      prepMinutes: dish.prepMinutes,
      rating: Number(dish.rating),
      safe: safety.allowed,
      blocked: !safety.allowed,
      reason: safety.allowed ? null : safety.reasons.join('; '),
      blockedReasons: safety.reasons,
      blockedAllergens: safety.blockedAllergens,
    });
  }

  const safePrepList = rawDishes
    .filter((dish) => evaluateDishSafety(dish, user).allowed)
    .map((dish) => Number(dish.prepMinutes))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);

  const eta = computeEta({
    restaurant,
    user,
    prepMinutesList:
      safePrepList.length > 0
        ? [safePrepList[Math.floor(safePrepList.length / 2)]]
        : [],
  });

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      description: wrapUntrustedText(restaurant.description ?? ''),
      rating: Number(restaurant.rating),
      priceBand: restaurant.priceBand,
      openHours: restaurant.openHours,
      isOpen: openStatus.open,
      orderingAllowed: openStatus.open,
      ...(openStatus.open
        ? {}
        : {
            closedReason:
              openStatus.reason || 'This restaurant is currently closed and cannot accept orders.',
          }),
      etaMinutes: eta.etaMinutes,
      etaPrecision: eta.etaPrecision,
      distanceKm: eta.distanceKm,
    },
    totalDishes: rawDishes.length,
    safeCount,
    blockedCount,
    hiddenByFiltersCount,
    dishes: outputDishes,
    allergenDisclaimer: ALLERGEN_DISCLAIMER,
    ...(!openStatus.open
      ? {
          warning: `${restaurant.name} is currently closed and cannot accept orders.`,
        }
      : safeCount === 0
        ? {
            warning:
              'None of the dishes on this menu satisfy your current dietary and allergen restrictions.',
          }
        : {}),
  };
}
