import { Router } from 'express';
import { z } from 'zod';
import { SUPPORTED_CITIES, getCityCentroid } from '../config/cities.js';
import { getPrisma } from '../db/client.js';
import { createRequireAuth } from '../middleware/auth.js';
import { AppError, asyncHandler } from '../middleware/error.js';
import {
  ALLERGEN_DISCLAIMER,
  normalizeAllergens,
  normalizeDiet,
} from '../services/guardrails.js';
import { fromPaise, toPaise } from '../services/pricing.js';

const patchProfileSchema = z
  .object({
    city: z.string().trim().min(1).max(64).optional(),
    address: z.string().trim().max(300).nullable().optional(),
    latitude: z.number().finite().min(-90).max(90).nullable().optional(),
    longitude: z.number().finite().min(-180).max(180).nullable().optional(),
    diet: z.string().trim().min(1).max(32).optional(),
    allergens: z.array(z.string().trim().min(1).max(64)).max(25).optional(),
    defaultBudget: z.number().finite().positive().max(1000000).nullable().optional(),
  })
  .strict();

/**
 * Serialize a User record for API responses without exposing internal secrets.
 * @param {any} user
 */
export function serializeUserProfile(user) {
  let defaultBudget = null;
  if (user?.defaultBudget !== null && user?.defaultBudget !== undefined && user?.defaultBudget !== '') {
    try {
      defaultBudget = fromPaise(toPaise(user.defaultBudget));
    } catch {
      defaultBudget = null;
    }
  }

  return {
    id: user.id,
    email: user.email ?? null,
    isEvalUser: Boolean(user.isEvalUser),
    city: user.city,
    address: user.address ?? null,
    latitude: user.latitude ?? null,
    longitude: user.longitude ?? null,
    diet: user.diet,
    allergens: Array.isArray(user.allergens) ? user.allergens : [],
    defaultBudget,
    supportedCities: SUPPORTED_CITIES,
    allergenDisclaimer: ALLERGEN_DISCLAIMER,
  };
}

/**
 * Create `/api/profile` GET and PATCH routes.
 * @param {{ prisma?: any, resolveAuthenticatedUser?: any }} [deps]
 */
export function createProfileRouter(deps = {}) {
  const router = Router();
  const requireAuth = createRequireAuth(deps);

  router.get(
    '/api/profile',
    requireAuth,
    asyncHandler(async (req, res) => {
      const prisma = deps.prisma ?? getPrisma();
      const fresh =
        (await prisma.user?.findUnique?.({ where: { id: req.auth.userId } })) ??
        req.auth.user;
      res.status(200).json(serializeUserProfile(fresh));
    }),
  );

  router.patch(
    '/api/profile',
    requireAuth,
    asyncHandler(async (req, res) => {
      const parsed = patchProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        throw parsed.error;
      }

      const data = {};

      if (parsed.data.city !== undefined) {
        const centroid = getCityCentroid(parsed.data.city);
        if (!centroid) {
          throw new AppError(
            400,
            'UNSUPPORTED_CITY',
            `Unsupported city "${parsed.data.city}". Supported cities: ${SUPPORTED_CITIES.join(', ')}.`,
            { supportedCities: SUPPORTED_CITIES },
          );
        }
        data.city = centroid.label;
      }

      if (parsed.data.address !== undefined) {
        data.address = parsed.data.address === '' ? null : parsed.data.address;
      }

      const hasLat = parsed.data.latitude !== undefined;
      const hasLng = parsed.data.longitude !== undefined;
      if (hasLat || hasLng) {
        const nextLat = hasLat ? parsed.data.latitude : req.auth.user.latitude ?? null;
        const nextLng = hasLng ? parsed.data.longitude : req.auth.user.longitude ?? null;
        if ((nextLat === null) !== (nextLng === null)) {
          throw new AppError(
            400,
            'INVALID_COORDINATES',
            'latitude and longitude must both be provided together or both set to null.',
          );
        }
        data.latitude = nextLat;
        data.longitude = nextLng;
      }

      if (parsed.data.diet !== undefined) {
        try {
          data.diet = normalizeDiet(parsed.data.diet);
        } catch (error) {
          throw new AppError(400, 'INVALID_DIET', error.message);
        }
      }

      if (parsed.data.allergens !== undefined) {
        data.allergens = normalizeAllergens(parsed.data.allergens);
      }

      if (parsed.data.defaultBudget !== undefined) {
        data.defaultBudget =
          parsed.data.defaultBudget === null
            ? null
            : (toPaise(parsed.data.defaultBudget) / 100).toFixed(2);
      }

      const prisma = deps.prisma ?? getPrisma();
      const updated =
        Object.keys(data).length > 0
          ? await prisma.user.update({
              where: { id: req.auth.userId },
              data,
            })
          : (await prisma.user.findUnique({ where: { id: req.auth.userId } })) ??
            req.auth.user;

      res.status(200).json(serializeUserProfile(updated));
    }),
  );

  return router;
}

export default createProfileRouter;
