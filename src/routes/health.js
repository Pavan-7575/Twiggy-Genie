import { Router } from 'express';
import { checkDatabaseReady } from '../db/client.js';

/**
 * Create `/health` (ZERO DB query — safe for Render keep-alive pings without
 * waking Neon compute) and `/ready` (active DB connectivity check).
 *
 * @param {{ checkDatabaseReady?: typeof checkDatabaseReady, prisma?: unknown }} [deps]
 */
export function createHealthRouter(deps = {}) {
  const router = Router();
  const dbProbe = deps.checkDatabaseReady ?? checkDatabaseReady;
  const readyHandlers = [];
  if (deps.readyRateLimiter) {
    readyHandlers.push(deps.readyRateLimiter);
  }

  let cachedReady = null;
  let cachedAt = 0;

  router.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  router.get('/ready', ...readyHandlers, async (_req, res) => {
    const now = Date.now();
    if (cachedReady && now - cachedAt < 3000) {
      return res.status(cachedReady.ready ? 200 : 503).json(cachedReady.body);
    }
    const result = await dbProbe(deps);
    const body = result?.ready
      ? { status: 'ok', db: 'connected' }
      : { status: 'error', db: 'unavailable' };
    cachedReady = { ready: Boolean(result?.ready), body };
    cachedAt = now;
    return res.status(cachedReady.ready ? 200 : 503).json(body);
  });

  return router;
}

export default createHealthRouter;
