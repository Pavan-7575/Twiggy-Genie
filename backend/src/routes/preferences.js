import { Router } from 'express';
import { createRequireAuth } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/error.js';
import { getUserUsuals } from '../services/preferences.js';

/**
 * Create G2 real order-history usuals route (`GET /api/preferences/usuals`).
 * @param {Record<string, any>} [deps]
 */
export function createPreferencesRouter(deps = {}) {
  const router = Router();
  const requireAuth = createRequireAuth(deps);
  const fetcher = deps.getUserUsuals ?? getUserUsuals;

  router.get(
    '/api/preferences/usuals',
    requireAuth,
    asyncHandler(async (req, res) => {
      const limitRaw = req.query.limit;
      const limit = limitRaw ? Number.parseInt(String(limitRaw), 10) : 6;
      const result = await fetcher(
        {
          user: req.auth.user,
          limit: Number.isFinite(limit) ? limit : 6,
        },
        deps,
      );
      res.status(200).json(result);
    }),
  );

  return router;
}

export default createPreferencesRouter;
