import { getPrisma } from '../db/client.js';
import { computeEta } from './eta.js';
import {
  ALLERGEN_DISCLAIMER,
  evaluateDishSafety,
  isRestaurantOpen,
  wrapUntrustedText,
} from './guardrails.js';
import { fromPaise, toPaise } from './pricing.js';

/**
 * Compute median numeric value from a non-empty array of numbers.
 * @param {number[]} values
 * @returns {number | null}
 */
function median(values) {
  if (!Array.isArray(values) || values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    : sorted[mid];
}

/**
 * Normalize a Prisma Decimal/string/number price to an exact 2-decimal number.
 * @param {unknown} value
 * @returns {number}
 */
function toPriceNumber(value) {
  return Number(fromPaise(toPaise(value)));
}

/**
 * Search open restaurants with at least one diet- and allergen-safe dish for
 * the authenticated user. Returns a compact payload to stay lean for Groq TPM.
 *
 * All restaurant descriptions are wrapped inside `<untrusted_catalog_data>`.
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
 *   query?: string,
 *   cuisine?: string,
 *   city?: string,
 *   maxPrice?: number,
 *   minRating?: number,
 *   maxEta?: number,
 *   minSpiceLevel?: number,
 *   maxSpiceLevel?: number,
 *   limit?: number,
 * }} params
 * @param {{ prisma?: any }} [deps]
 */
export async function searchRestaurants(params, deps = {}) {
  const prisma = deps.prisma ?? getPrisma();
  const {
    user,
    query,
    cuisine,
    city,
    maxPrice,
    minRating,
    maxEta,
    minSpiceLevel,
    maxSpiceLevel,
    limit = 10,
  } = params;

  const targetCity = (city ?? user?.city ?? '').trim();
  const normalizedQuery = (query ?? '').trim().toLowerCase();
  const normalizedCuisine = (cuisine ?? '').trim().toLowerCase();
  const maxPricePaise =
    maxPrice !== undefined && maxPrice !== null ? toPaise(maxPrice) : null;
  const clampedLimit = Math.min(25, Math.max(1, Number.parseInt(String(limit), 10) || 10));

  const where = {
    isOpen: true,
    ...(targetCity
      ? {
          city: {
            equals: targetCity,
            mode: 'insensitive',
          },
        }
      : {}),
    ...(minRating !== undefined && minRating !== null
      ? { rating: { gte: Number(minRating) } }
      : {}),
  };

  const candidates = await prisma.restaurant.findMany({
    where,
    include: {
      dishes: true,
    },
    orderBy: [{ rating: 'desc' }, { name: 'asc' }],
  });

  const results = [];

  for (const restaurant of candidates) {
    // Re-check strictly in JS as well (protects DI fakes & ignores open_hours).
    if (!isRestaurantOpen(restaurant).open) {
      continue;
    }

    if (
      targetCity &&
      String(restaurant.city ?? '').trim().toLowerCase() !== targetCity.toLowerCase()
    ) {
      continue;
    }

    if (
      minRating !== undefined &&
      minRating !== null &&
      Number(restaurant.rating) < Number(minRating)
    ) {
      continue;
    }

    if (
      normalizedCuisine &&
      !String(restaurant.cuisine ?? '').toLowerCase().includes(normalizedCuisine)
    ) {
      continue;
    }

    const dishes = Array.isArray(restaurant.dishes) ? restaurant.dishes : [];
    const safeDishes = dishes.filter((dish) => evaluateDishSafety(dish, user).allowed);

    // Must offer at least one diet+allergen safe dish.
    if (safeDishes.length === 0) {
      continue;
    }

    const filteredSafeDishes = safeDishes.filter((dish) => {
      if (maxPricePaise !== null && toPaise(dish.price) > maxPricePaise) {
        return false;
      }
      if (
        minSpiceLevel !== undefined &&
        minSpiceLevel !== null &&
        Number(dish.spiceLevel) < Number(minSpiceLevel)
      ) {
        return false;
      }
      if (
        maxSpiceLevel !== undefined &&
        maxSpiceLevel !== null &&
        Number(dish.spiceLevel) > Number(maxSpiceLevel)
      ) {
        return false;
      }
      return true;
    });

    if (filteredSafeDishes.length === 0) {
      continue;
    }

    // Match query against restaurant metadata OR matching safe dish names only.
    let rankedDishes = filteredSafeDishes;
    if (normalizedQuery) {
      const restaurantText = `${restaurant.name ?? ''} ${restaurant.cuisine ?? ''} ${restaurant.description ?? ''}`.toLowerCase();
      const restaurantMatches = restaurantText.includes(normalizedQuery);
      const dishMatches = filteredSafeDishes.filter((dish) =>
        String(dish.name ?? '').toLowerCase().includes(normalizedQuery),
      );

      if (!restaurantMatches && dishMatches.length === 0) {
        continue;
      }
      if (dishMatches.length > 0) {
        rankedDishes = dishMatches;
      }
    }

    const medianPrep = median(rankedDishes.map((d) => Number(d.prepMinutes)));
    const eta = computeEta({
      restaurant,
      user,
      prepMinutesList: medianPrep !== null ? [medianPrep] : [],
    });

    if (
      maxEta !== undefined &&
      maxEta !== null &&
      (eta.etaMinutes === null || eta.etaMinutes > Number(maxEta))
    ) {
      continue;
    }

    const sortedPrices = rankedDishes
      .map((d) => toPaise(d.price))
      .sort((a, b) => a - b);

    const sampleDishes = [...rankedDishes]
      .sort((a, b) => Number(b.rating ?? 0) - Number(a.rating ?? 0) || a.id.localeCompare(b.id))
      .slice(0, 3)
      .map((d) => ({
        dish_id: d.id,
        name: d.name,
        price: toPriceNumber(d.price),
        spiceLevel: d.spiceLevel,
        vegType: d.vegType,
      }));

    results.push({
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      description: wrapUntrustedText(restaurant.description ?? ''),
      rating: Number(restaurant.rating),
      priceBand: restaurant.priceBand,
      openHours: restaurant.openHours,
      isOpen: true,
      etaMinutes: eta.etaMinutes,
      etaPrecision: eta.etaPrecision,
      distanceKm: eta.distanceKm,
      safeDishCount: filteredSafeDishes.length,
      minSafePrice: sortedPrices.length > 0 ? Number(fromPaise(sortedPrices[0])) : null,
      maxSafePrice:
        sortedPrices.length > 0
          ? Number(fromPaise(sortedPrices[sortedPrices.length - 1]))
          : null,
      sampleDishes,
    });
  }

  results.sort((a, b) => {
    if (b.rating !== a.rating) {
      return b.rating - a.rating;
    }
    const etaA = a.etaMinutes ?? Number.POSITIVE_INFINITY;
    const etaB = b.etaMinutes ?? Number.POSITIVE_INFINITY;
    if (etaA !== etaB) {
      return etaA - etaB;
    }
    return a.name.localeCompare(b.name);
  });

  const restaurants = results.slice(0, clampedLimit);

  return {
    city: targetCity || null,
    totalMatches: results.length,
    returnedCount: restaurants.length,
    restaurants,
    allergenDisclaimer: ALLERGEN_DISCLAIMER,
    ...(restaurants.length === 0
      ? {
          note:
            'No open restaurants matched your search and dietary/allergen filters. Try relaxing price, spice, cuisine, or rating filters.',
        }
      : {}),
  };
}
