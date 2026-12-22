import { getPrisma } from '../db/client.js';
import {
  ALLERGEN_DISCLAIMER,
  evaluateDishSafety,
  isRestaurantOpen,
} from './guardrails.js';
import { fromPaise, toPaise } from './pricing.js';

const IST_OFFSET_MS = 330 * 60 * 1000; // UTC+05:30

const MEAL_SLOTS = Object.freeze([
  {
    mealPeriod: 'breakfast',
    label: 'Breakfast',
    matches: (hour) => hour >= 5 && hour <= 10,
    keywords: [
      'dosa',
      'idli',
      'poha',
      'paratha',
      'upma',
      'vada',
      'chai',
      'coffee',
      'uttapam',
      'omelette',
      'bhurji',
      'poori',
      'pongal',
      'sambar',
    ],
  },
  {
    mealPeriod: 'lunch',
    label: 'Lunch',
    matches: (hour) => hour >= 11 && hour <= 15,
    keywords: [
      'thali',
      'biryani',
      'rice',
      'dal',
      'roti',
      'naan',
      'curry',
      'bowl',
      'pulao',
      'meals',
      'khichdi',
      'rajma',
      'chole',
      'paneer',
    ],
  },
  {
    mealPeriod: 'evening_snacks',
    label: 'Evening Snacks',
    matches: (hour) => hour >= 16 && hour <= 18,
    keywords: [
      'samosa',
      'chaat',
      'pakora',
      'roll',
      'tikka',
      'momos',
      'vada',
      'pav',
      'sandwich',
      'fries',
      'bhel',
      'pani puri',
      'kebab',
      'chai',
      'coffee',
      'spring',
      'manchurian',
    ],
  },
  {
    mealPeriod: 'dinner',
    label: 'Dinner',
    matches: (hour) => hour >= 19 && hour <= 22,
    keywords: [
      'biryani',
      'butter',
      'masala',
      'korma',
      'curry',
      'noodles',
      'fried rice',
      'naan',
      'roti',
      'paneer',
      'tandoori',
      'tikka',
      'thali',
      'pasta',
      'pizza',
      'dal',
    ],
  },
  {
    mealPeriod: 'late_night',
    label: 'Late Night',
    matches: (hour) => hour >= 23 || hour <= 4,
    keywords: [
      'roll',
      'momos',
      'noodles',
      'fried rice',
      'biryani',
      'burger',
      'pizza',
      'maggi',
      'fries',
      'sandwich',
      'shawarma',
      'paratha',
      'soup',
      'kebab',
    ],
  },
]);

/**
 * Determine the pure IST clock meal period without any external API call.
 * @param {Date | string | number} [now]
 */
export function resolveIstMealSlot(now = new Date()) {
  const date = new Date(now);
  const istDate = new Date(date.getTime() + IST_OFFSET_MS);
  const istHour = istDate.getUTCHours();
  const istMinute = istDate.getUTCMinutes();
  const istTime = `${String(istHour).padStart(2, '0')}:${String(istMinute).padStart(2, '0')} IST`;
  const slot = MEAL_SLOTS.find((entry) => entry.matches(istHour)) ?? MEAL_SLOTS[0];
  return {
    mealPeriod: slot.mealPeriod,
    label: slot.label,
    istHour,
    istTime,
    keywords: slot.keywords,
  };
}

/**
 * Score how well a dish name aligns with the current IST meal slot.
 * @param {string} dishName
 * @param {string[]} keywords
 * @returns {number}
 */
function scoreDishForSlot(dishName, keywords) {
  const lower = String(dishName ?? '').toLowerCase();
  let score = 0;
  for (const kw of keywords) {
    if (lower.includes(kw)) {
      score += 1;
    }
  }
  return score;
}

/**
 * Bonus #4: Pure IST time-of-day dish suggestions filtered strictly by open
 * restaurants in the user's city and the user's dietary/allergen profile.
 *
 * Performs ZERO external HTTP calls (no Open-Meteo dependency).
 *
 * @param {{ user: { id?: string, city?: string, diet?: string, allergens?: string[] }, now?: Date | string | number, limit?: number }} params
 * @param {{ prisma?: any }} [deps]
 */
export async function getTimeOfDaySuggestions(params, deps = {}) {
  const prisma = deps.prisma ?? getPrisma();
  const { user, now = new Date(), limit = 8 } = params;
  const clampedLimit = Math.min(20, Math.max(1, Number.parseInt(String(limit), 10) || 8));

  const activeUser =
    user?.id && prisma.user?.findUnique
      ? (await prisma.user.findUnique({ where: { id: user.id } })) ?? user
      : user;

  const slot = resolveIstMealSlot(now);
  const targetCity = String(activeUser?.city ?? '').trim();

  const restaurants = await prisma.restaurant.findMany({
    where: {
      isOpen: true,
      ...(targetCity
        ? {
            city: {
              equals: targetCity,
              mode: 'insensitive',
            },
          }
        : {}),
    },
    include: {
      dishes: true,
    },
  });

  const candidates = [];

  for (const restaurant of restaurants) {
    if (!isRestaurantOpen(restaurant).open) {
      continue;
    }
    if (
      targetCity &&
      String(restaurant.city ?? '').trim().toLowerCase() !== targetCity.toLowerCase()
    ) {
      continue;
    }

    const dishes = Array.isArray(restaurant.dishes) ? restaurant.dishes : [];
    for (const dish of dishes) {
      if (!evaluateDishSafety(dish, activeUser).allowed) {
        continue;
      }
      const slotScore = scoreDishForSlot(dish.name, slot.keywords);
      candidates.push({
        dish_id: dish.id,
        dishId: dish.id,
        name: dish.name,
        restaurantId: restaurant.id,
        restaurantName: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
        price: fromPaise(toPaise(dish.price)),
        spiceLevel: dish.spiceLevel,
        vegType: dish.vegType,
        jainFriendly: Boolean(dish.jainFriendly),
        rating: Number(dish.rating),
        prepMinutes: dish.prepMinutes,
        openHours: restaurant.openHours,
        slotScore,
      });
    }
  }

  candidates.sort((a, b) => {
    if (b.slotScore !== a.slotScore) {
      return b.slotScore - a.slotScore;
    }
    if (b.rating !== a.rating) {
      return b.rating - a.rating;
    }
    return a.dish_id.localeCompare(b.dish_id);
  });

  // Spread suggestions across distinct restaurants (max 2 per restaurant first).
  const perRestaurant = new Map();
  const picked = [];
  const deferred = [];

  for (const item of candidates) {
    const count = perRestaurant.get(item.restaurantId) ?? 0;
    if (count < 1) {
      perRestaurant.set(item.restaurantId, count + 1);
      picked.push(item);
    } else {
      deferred.push(item);
    }
    if (picked.length >= clampedLimit) {
      break;
    }
  }

  for (const item of deferred) {
    if (picked.length >= clampedLimit) {
      break;
    }
    const count = perRestaurant.get(item.restaurantId) ?? 0;
    if (count < 2) {
      perRestaurant.set(item.restaurantId, count + 1);
      picked.push(item);
    }
  }

  const suggestions = picked.map(({ slotScore, ...entry }) => ({
    ...entry,
    mealMatch: slotScore > 0,
  }));

  return {
    mealPeriod: slot.mealPeriod,
    istHour: slot.istHour,
    istTime: slot.istTime,
    label: slot.label,
    city: targetCity || null,
    suggestions,
    allergenDisclaimer: ALLERGEN_DISCLAIMER,
  };
}
