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

  router.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  router.get('/ready', async (_req, res) => {
    const result = await dbProbe(deps);
    if (result?.ready) {
      return res.status(200).json({
        status: 'ok',
        db: 'connected',
      });
    }
    return res.status(503).json({
      status: 'error',
      db: 'unavailable',
    });
  });

  return router;
}

export default createHealthRouter;
