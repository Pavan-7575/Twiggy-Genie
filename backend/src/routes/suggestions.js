import { Router } from 'express';
import { createRequireAuth } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/error.js';
import { getTimeOfDaySuggestions } from '../services/suggestions.js';

/**
 * Create Bonus #4 pure IST time-of-day suggestions route (`GET /api/suggestions`).
 * Zero external API calls.
 *
 * @param {Record<string, any>} [deps]
 */
export function createSuggestionsRouter(deps = {}) {
  const router = Router();
  const requireAuth = createRequireAuth(deps);
  const fetcher = deps.getTimeOfDaySuggestions ?? getTimeOfDaySuggestions;

  router.get(
    '/api/suggestions',
    requireAuth,
    asyncHandler(async (req, res) => {
      const limitRaw = req.query.limit;
      const limit = limitRaw ? Number.parseInt(String(limitRaw), 10) : 8;
      const result = await fetcher(
        {
          user: req.auth.user,
          limit: Number.isFinite(limit) ? limit : 8,
        },
        deps,
      );
      res.status(200).json(result);
    }),
  );

  return router;
}

export default createSuggestionsRouter;
