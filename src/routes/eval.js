import { Router } from 'express';
import { z } from 'zod';
import { SUPPORTED_CITIES, getCityCentroid } from '../config/cities.js';
import { AppError, asyncHandler } from '../middleware/error.js';
import { createEvalUserAndToken } from '../services/evaluation-auth.js';
import { normalizeAllergens, normalizeDiet } from '../services/guardrails.js';

const evalTokenBodySchema = z
  .object({
    diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']),
    allergens: z.array(z.string().trim().min(1).max(64)).max(20).optional().default([]),
    city: z.string().trim().min(1).max(64),
    budget: z.number().finite().positive().max(1000000).nullable().optional(),
  })
  .strict();

/**
 * Create the isolated `POST /api/eval/token` router.
 * Always creates a brand-new isolated eval user + empty cart and returns the
 * EXACT JSON shape `{ token }` with HTTP 201. Never routes through Clerk.
 *
 * @param {{ createEvalUserAndToken?: typeof createEvalUserAndToken, prisma?: unknown }} [deps]
 */
export function createEvalRouter(deps = {}) {
  const router = Router();
  const issuer = deps.createEvalUserAndToken ?? createEvalUserAndToken;

  router.post(
    '/api/eval/token',
    asyncHandler(async (req, res) => {
      const parsed = evalTokenBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw parsed.error;
      }

      const centroid = getCityCentroid(parsed.data.city);
      if (!centroid) {
        throw new AppError(
          400,
          'UNSUPPORTED_CITY',
          `Unsupported city "${parsed.data.city}". Supported cities: ${SUPPORTED_CITIES.join(', ')}.`,
          { supportedCities: SUPPORTED_CITIES },
        );
      }

      const diet = normalizeDiet(parsed.data.diet);
      const allergens = normalizeAllergens(parsed.data.allergens);

      const { token } = await issuer(
        {
          diet,
          allergens,
          city: centroid.label,
          budget: parsed.data.budget,
        },
        deps,
      );

      // Exact challenge contract shape: { "token": "..." }
      res.status(201).json({ token });
    }),
  );

  return router;
}

export default createEvalRouter;
