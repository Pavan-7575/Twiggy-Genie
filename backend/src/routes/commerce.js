import { Router } from 'express';
import { z } from 'zod';
import { createRequireAuth } from '../middleware/auth.js';
import { AppError, asyncHandler } from '../middleware/error.js';
import { addToCart, clearCart, viewCart } from '../services/cart.js';
import { getRestaurantMenu } from '../services/menu.js';
import { searchRestaurants } from '../services/restaurant-search.js';

const addCartItemSchema = z
  .object({
    dish_id: z.string().trim().min(1).max(64),
    quantity: z.number().int().min(0).max(50),
    mode: z.enum(['add', 'set']).optional().default('add'),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.mode === 'add' && val.quantity < 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['quantity'],
        message: "Quantity must be at least 1 when mode is 'add'.",
      });
    }
  });

/**
 * Parse an optional finite numeric query parameter.
 * @param {unknown} raw
 * @param {string} fieldName
 * @param {{ integer?: boolean, min?: number, max?: number }} [bounds]
 */
function parseOptionalNumber(raw, fieldName, bounds = {}) {
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new AppError(400, 'INVALID_QUERY_PARAM', `${fieldName} must be a valid number.`);
  }
  if (bounds.integer && !Number.isInteger(num)) {
    throw new AppError(400, 'INVALID_QUERY_PARAM', `${fieldName} must be an integer.`);
  }
  if (bounds.min !== undefined && num < bounds.min) {
    throw new AppError(400, 'INVALID_QUERY_PARAM', `${fieldName} must be at least ${bounds.min}.`);
  }
  if (bounds.max !== undefined && num > bounds.max) {
    throw new AppError(400, 'INVALID_QUERY_PARAM', `${fieldName} must be at most ${bounds.max}.`);
  }
  return num;
}

/**
 * Parse an optional boolean query parameter.
 * @param {unknown} raw
 * @returns {boolean}
 */
function parseOptionalBoolean(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return false;
  }
  const str = String(raw).trim().toLowerCase();
  return str === 'true' || str === '1';
}

/**
 * Create commerce REST routes:
 * - `GET /api/restaurants`
 * - `GET /api/restaurants/:id/menu`
 * - `GET /api/cart`
 * - `POST /api/cart/items`
 * - `DELETE /api/cart`
 *
 * @param {Record<string, any>} [deps]
 */
export function createCommerceRouter(deps = {}) {
  const router = Router();
  const requireAuth = createRequireAuth(deps);
  const services = {
    searchRestaurants: deps.searchRestaurants ?? searchRestaurants,
    getRestaurantMenu: deps.getRestaurantMenu ?? getRestaurantMenu,
    viewCart: deps.viewCart ?? viewCart,
    addToCart: deps.addToCart ?? addToCart,
    clearCart: deps.clearCart ?? clearCart,
  };

  router.get(
    '/api/restaurants',
    requireAuth,
    asyncHandler(async (req, res) => {
      const q = req.query;
      const result = await services.searchRestaurants(
        {
          user: req.auth.user,
          query: typeof q.query === 'string' ? q.query.slice(0, 128) : undefined,
          cuisine: typeof q.cuisine === 'string' ? q.cuisine.slice(0, 64) : undefined,
          city: typeof q.city === 'string' ? q.city.slice(0, 64) : undefined,
          maxPrice: parseOptionalNumber(q.maxPrice ?? q.max_price, 'maxPrice', { min: 1, max: 1_000_000 }),
          minRating: parseOptionalNumber(q.minRating ?? q.min_rating, 'minRating', { min: 0, max: 5 }),
          maxEta: parseOptionalNumber(q.maxEta ?? q.max_eta, 'maxEta', { integer: true, min: 1, max: 300 }),
          minSpiceLevel: parseOptionalNumber(q.minSpiceLevel ?? q.min_spice_level, 'minSpiceLevel', { integer: true, min: 0, max: 5 }),
          maxSpiceLevel: parseOptionalNumber(q.maxSpiceLevel ?? q.max_spice_level, 'maxSpiceLevel', { integer: true, min: 0, max: 5 }),
          limit: parseOptionalNumber(q.limit, 'limit', { integer: true, min: 1, max: 25 }) ?? 10,
        },
        deps,
      );
      res.status(200).json(result);
    }),
  );

  router.get(
    '/api/restaurants/:id/menu',
    requireAuth,
    asyncHandler(async (req, res) => {
      const q = req.query;
      const restaurantId = String(req.params.id ?? '').trim();
      if (!restaurantId || restaurantId.length > 64) {
        throw new AppError(400, 'INVALID_RESTAURANT_ID', 'Invalid restaurant ID.');
      }
      const result = await services.getRestaurantMenu(
        {
          user: req.auth.user,
          restaurantId,
          maxPrice: parseOptionalNumber(q.maxPrice ?? q.max_price, 'maxPrice', { min: 1, max: 1_000_000 }),
          minSpiceLevel: parseOptionalNumber(q.minSpiceLevel ?? q.min_spice_level, 'minSpiceLevel', { integer: true, min: 0, max: 5 }),
          maxSpiceLevel: parseOptionalNumber(q.maxSpiceLevel ?? q.max_spice_level, 'maxSpiceLevel', { integer: true, min: 0, max: 5 }),
          includeBlocked: parseOptionalBoolean(q.includeBlocked ?? q.include_blocked),
        },
        deps,
      );
      res.status(200).json(result);
    }),
  );

  router.get(
    '/api/cart',
    requireAuth,
    asyncHandler(async (req, res) => {
      const cart = await services.viewCart({ user: req.auth.user }, deps);
      res.status(200).json(cart);
    }),
  );

  router.post(
    '/api/cart/items',
    requireAuth,
    asyncHandler(async (req, res) => {
      const parsed = addCartItemSchema.safeParse(req.body);
      if (!parsed.success) {
        throw parsed.error;
      }

      const cart = await services.addToCart(
        {
          user: req.auth.user,
          dishId: parsed.data.dish_id,
          quantity: parsed.data.quantity,
          mode: parsed.data.mode,
        },
        deps,
      );
      res.status(200).json(cart);
    }),
  );

  router.delete(
    '/api/cart',
    requireAuth,
    asyncHandler(async (req, res) => {
      const cart = await services.clearCart({ user: req.auth.user }, deps);
      res.status(200).json(cart);
    }),
  );

  return router;
}

export default createCommerceRouter;
