import { Router } from 'express';
import { z } from 'zod';
import { createRequireAuth } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/error.js';
import { previewOrder } from '../services/confirmation.js';
import {
  ORDER_LIFECYCLE_SEQUENCE,
  TERMINAL_ORDER_STATUSES,
  syncOrderLifecycle,
} from '../services/lifecycle.js';
import {
  cancelOrder,
  formatOrder,
  listOrders,
  placeOrder,
  trackOrder,
} from '../services/orders.js';

const placeOrderSchema = z
  .object({
    confirmation_id: z.string().uuid(),
    confirm_high_value: z.boolean().optional().default(false),
    idempotency_key: z.string().trim().min(1).max(128).optional(),
  })
  .strict();

/**
 * Extract the last seen status from an SSE `Last-Event-ID` header formatted as
 * `<orderId>:<status>`.
 * @param {string | undefined} lastEventId
 * @param {string} orderId
 * @returns {string | null}
 */
function parseLastSeenStatus(lastEventId, orderId) {
  if (!lastEventId || typeof lastEventId !== 'string') {
    return null;
  }
  const prefix = `${orderId}:`;
  if (!lastEventId.startsWith(prefix)) {
    return null;
  }
  return lastEventId.slice(prefix.length) || null;
}

/**
 * Format a single SSE status frame.
 * @param {string} orderId
 * @param {string} status
 * @param {unknown} payload
 */
function formatSseStatusEvent(orderId, status, payload) {
  return `id: ${orderId}:${status}\nevent: status\ndata: ${JSON.stringify(payload)}\n\n`;
}

/**
 * Create orders & SSE lifecycle streaming routes:
 * - `POST /api/orders/preview`
 * - `POST /api/orders`
 * - `GET /api/orders`
 * - `GET /api/orders/:id`
 * - `POST /api/orders/:id/cancel`
 * - `GET /api/orders/:id/stream`
 *
 * @param {Record<string, any>} [deps]
 */
export function createOrdersRouter(deps = {}) {
  const router = Router();
  const requireAuth = createRequireAuth(deps);
  const services = {
    previewOrder: deps.previewOrder ?? previewOrder,
    placeOrder: deps.placeOrder ?? placeOrder,
    listOrders: deps.listOrders ?? listOrders,
    trackOrder: deps.trackOrder ?? trackOrder,
    cancelOrder: deps.cancelOrder ?? cancelOrder,
    syncOrderLifecycle: deps.syncOrderLifecycle ?? syncOrderLifecycle,
  };

  const pollIntervalMs = deps.pollIntervalMs ?? 5000;
  const keepaliveIntervalMs = deps.keepaliveIntervalMs ?? 15000;

  router.post(
    '/api/orders/preview',
    requireAuth,
    asyncHandler(async (req, res) => {
      const preview = await services.previewOrder({ user: req.auth.user }, deps);
      res.status(201).json(preview);
    }),
  );

  router.post(
    '/api/orders',
    requireAuth,
    asyncHandler(async (req, res) => {
      const parsed = placeOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        throw parsed.error;
      }

      const headerKey = req.get('Idempotency-Key')?.trim();
      const order = await services.placeOrder(
        {
          user: req.auth.user,
          confirmationId: parsed.data.confirmation_id,
          confirmHighValue: parsed.data.confirm_high_value,
          idempotencyKey: parsed.data.idempotency_key ?? (headerKey || undefined),
        },
        deps,
      );

      res.status(order.idempotentReplay ? 200 : 201).json(order);
    }),
  );

  router.get(
    '/api/orders',
    requireAuth,
    asyncHandler(async (req, res) => {
      const limitRaw = req.query.limit;
      const limit = limitRaw ? Number.parseInt(String(limitRaw), 10) : 25;
      const result = await services.listOrders(
        { user: req.auth.user, limit: Number.isFinite(limit) ? limit : 25 },
        deps,
      );
      res.status(200).json(result);
    }),
  );

  router.get(
    '/api/orders/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const order = await services.trackOrder(
        { user: req.auth.user, orderId: req.params.id },
        deps,
      );
      res.status(200).json(order);
    }),
  );

  router.post(
    '/api/orders/:id/cancel',
    requireAuth,
    asyncHandler(async (req, res) => {
      const order = await services.cancelOrder(
        { user: req.auth.user, orderId: req.params.id },
        deps,
      );
      res.status(200).json(order);
    }),
  );

  router.get(
    '/api/orders/:id/stream',
    requireAuth,
    asyncHandler(async (req, res) => {
      // Verify ownership and materialize initial lifecycle BEFORE starting SSE headers.
      const initialOrder = await services.trackOrder(
        { user: req.auth.user, orderId: req.params.id },
        deps,
      );

      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const lastEventId =
        req.get('Last-Event-ID') ??
        (typeof req.query.lastEventId === 'string' ? req.query.lastEventId : undefined);
      const lastSeenStatus = parseLastSeenStatus(lastEventId, initialOrder.id);

      let lastEmittedStatus = lastSeenStatus;
      let closed = false;
      /** @type {ReturnType<typeof setInterval> | null} */
      let pollTimer = null;
      /** @type {ReturnType<typeof setInterval> | null} */
      let keepaliveTimer = null;

      const cleanup = () => {
        if (closed) {
          return;
        }
        closed = true;
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        if (keepaliveTimer) {
          clearInterval(keepaliveTimer);
          keepaliveTimer = null;
        }
      };

      const emitOrderStatus = (payload) => {
        if (closed || res.writableEnded) {
          return;
        }
        res.write(formatSseStatusEvent(payload.id, payload.status, payload));
        lastEmittedStatus = payload.status;
      };

      req.on('close', cleanup);
      res.on('close', cleanup);

      // Replay missed state or send current status if client hasn't seen it yet.
      if (!lastSeenStatus || lastSeenStatus !== initialOrder.status) {
        const lastIdx = lastSeenStatus
          ? ORDER_LIFECYCLE_SEQUENCE.indexOf(lastSeenStatus)
          : -1;
        const currentIdx = ORDER_LIFECYCLE_SEQUENCE.indexOf(initialOrder.status);
        const shouldEmit =
          !lastSeenStatus ||
          initialOrder.status === 'CANCELLED' ||
          currentIdx > lastIdx ||
          currentIdx === -1;

        if (shouldEmit) {
          emitOrderStatus(initialOrder);
        }
      }

      if (TERMINAL_ORDER_STATUSES.includes(initialOrder.status)) {
        cleanup();
        res.end();
        return;
      }

      keepaliveTimer = setInterval(() => {
        if (closed || res.writableEnded) {
          cleanup();
          return;
        }
        res.write(': keepalive\n\n');
      }, keepaliveIntervalMs);
      keepaliveTimer.unref?.();

      let polling = false;
      pollTimer = setInterval(async () => {
        if (closed || res.writableEnded || polling) {
          if (closed || res.writableEnded) {
            cleanup();
          }
          return;
        }
        polling = true;
        try {
          const synced = await services.syncOrderLifecycle(initialOrder.id, deps);
          if (!synced || closed || res.writableEnded) {
            return;
          }
          const payload = formatOrder(synced.order, synced.lifecycle, false);
          if (payload.status !== lastEmittedStatus) {
            emitOrderStatus(payload);
          }
          if (TERMINAL_ORDER_STATUSES.includes(payload.status)) {
            cleanup();
            res.end();
          }
        } catch {
          // Keep stream alive across transient polling errors; next tick retries.
        } finally {
          polling = false;
        }
      }, pollIntervalMs);
      pollTimer.unref?.();
    }),
  );

  return router;
}

export default createOrdersRouter;
