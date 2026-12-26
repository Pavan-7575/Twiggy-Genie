import { config } from '../config/env.js';
import { TX_OPTIONS, getPrisma } from '../db/client.js';

/**
 * Ordered progression of non-cancelled order lifecycle statuses.
 */
export const ORDER_LIFECYCLE_SEQUENCE = Object.freeze([
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
]);

/**
 * Statuses in which a user is allowed to cancel an order.
 */
export const CANCELLABLE_ORDER_STATUSES = Object.freeze(['PLACED', 'ACCEPTED']);

/**
 * Terminal statuses that never advance further.
 */
export const TERMINAL_ORDER_STATUSES = Object.freeze(['DELIVERED', 'CANCELLED']);

/**
 * Resolve lifecycle transition thresholds (seconds since `placedAt`).
 *
 * @param {Partial<Record<'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED', number>>} [override]
 * @returns {Record<'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED', number>}
 */
export function getLifecycleSchedule(override = {}) {
  const accepted = override.ACCEPTED ?? config.lifecycleAcceptedSeconds;
  const preparing = override.PREPARING ?? config.lifecyclePreparingSeconds;
  const outForDelivery =
    override.OUT_FOR_DELIVERY ?? config.lifecycleOutForDeliverySeconds;
  const delivered = override.DELIVERED ?? config.lifecycleDeliveredSeconds;

  return {
    PLACED: 0,
    ACCEPTED: Math.max(0, Number(accepted)),
    PREPARING: Math.max(0, Number(preparing)),
    OUT_FOR_DELIVERY: Math.max(0, Number(outForDelivery)),
    DELIVERED: Math.max(0, Number(delivered)),
  };
}

/**
 * Deterministically compute the current lifecycle status and reached events
 * solely from `placedAt`, `now`, and the elapsed-second schedule.
 *
 * Restart-safe: requires zero in-memory timers or background queues.
 *
 * @param {Date | string | number} placedAt
 * @param {Date | string | number} [now]
 * @param {Partial<Record<'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED', number>>} [scheduleOverride]
 */
export function computeLifecycleState(
  placedAt,
  now = new Date(),
  scheduleOverride,
) {
  const placedMs = new Date(placedAt).getTime();
  const nowMs = new Date(now).getTime();
  if (!Number.isFinite(placedMs)) {
    throw new Error('Invalid placedAt timestamp for lifecycle calculation.');
  }
  const effectiveNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const elapsedSeconds = Math.max(0, Math.floor((effectiveNowMs - placedMs) / 1000));
  const schedule = getLifecycleSchedule(scheduleOverride);

  const reachedStatuses = [];
  let status = 'PLACED';
  /** @type {string | null} */
  let nextStatus = null;
  /** @type {Date | null} */
  let nextTransitionAt = null;
  /** @type {number | null} */
  let secondsUntilNext = null;

  for (const candidate of ORDER_LIFECYCLE_SEQUENCE) {
    const thresholdSeconds = schedule[candidate];
    if (elapsedSeconds >= thresholdSeconds) {
      reachedStatuses.push({
        status: candidate,
        offsetSeconds: thresholdSeconds,
        occurredAt: new Date(placedMs + thresholdSeconds * 1000),
      });
      status = candidate;
    } else if (!nextStatus) {
      nextStatus = candidate;
      nextTransitionAt = new Date(placedMs + thresholdSeconds * 1000);
      secondsUntilNext = Math.max(0, Math.ceil((nextTransitionAt.getTime() - effectiveNowMs) / 1000));
    }
  }

  return {
    status,
    elapsedSeconds,
    reachedStatuses,
    nextStatus,
    nextTransitionAt,
    secondsUntilNext,
    schedule,
  };
}

/**
 * Compare two lifecycle statuses; returns >0 if `a` is ahead of `b`.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareLifecycleRank(a, b) {
  return ORDER_LIFECYCLE_SEQUENCE.indexOf(a) - ORDER_LIFECYCLE_SEQUENCE.indexOf(b);
}

/**
 * Insert missing `OrderEvent` rows idempotently so concurrent calls or server
 * restarts never duplicate timeline entries.
 *
 * @param {any} prisma
 * @param {string} orderId
 * @param {Array<{ status: string, occurredAt: Date }>} existingEvents
 * @param {Array<{ status: string, occurredAt: Date }>} targetEvents
 */
export async function insertMissingOrderEvents(
  prisma,
  orderId,
  existingEvents,
  targetEvents,
) {
  const existingSet = new Set((existingEvents ?? []).map((ev) => ev.status));
  const missing = targetEvents.filter((ev) => !existingSet.has(ev.status));
  if (missing.length === 0) {
    return;
  }

  const rows = missing.map((ev) => ({
    orderId,
    status: ev.status,
    occurredAt: ev.occurredAt,
  }));

  if (typeof prisma.orderEvent?.createMany === 'function') {
    await prisma.orderEvent.createMany({
      data: rows,
      skipDuplicates: true,
    });
    return;
  }

  for (const row of rows) {
    try {
      await prisma.orderEvent.create({ data: row });
    } catch (error) {
      if (error?.code !== 'P2002') {
        throw error;
      }
    }
  }
}

/**
 * Idempotently synchronize an order's persisted status and `OrderEvent`
 * timeline against elapsed time since `placedAt`.
 *
 * Never mutates a `CANCELLED` order back to an active status.
 *
 * @param {string} orderId
 * @param {{
 *   prisma?: any,
 *   now?: Date | string | number,
 *   schedule?: Partial<Record<'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED', number>>,
 * }} [deps]
 */
export async function syncOrderLifecycle(orderId, deps = {}) {
  const prisma = deps.prisma ?? getPrisma();
  const now = deps.now ? new Date(deps.now) : new Date();

  const runSync = async (tx) => {
    if (typeof tx.$queryRaw === 'function') {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
    }

    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: {
        restaurant: true,
        items: true,
        events: {
          orderBy: { occurredAt: 'asc' },
        },
      },
    });

    if (!order) {
      return null;
    }

    if (order.status === 'CANCELLED') {
      return {
        order,
        events: [...(order.events ?? [])].sort(
          (a, b) => new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime(),
        ),
        lifecycle: {
          status: 'CANCELLED',
          elapsedSeconds: Math.max(
            0,
            Math.floor((now.getTime() - new Date(order.placedAt).getTime()) / 1000),
          ),
          reachedStatuses: [],
          nextStatus: null,
          nextTransitionAt: null,
          secondsUntilNext: null,
          schedule: getLifecycleSchedule(deps.schedule),
        },
      };
    }

    const lifecycle = computeLifecycleState(order.placedAt, now, deps.schedule);
    await insertMissingOrderEvents(
      tx,
      order.id,
      order.events ?? [],
      lifecycle.reachedStatuses,
    );

    let effectiveStatus = order.status;
    if (compareLifecycleRank(lifecycle.status, order.status) > 0) {
      // Guard against concurrent cancellation overwriting CANCELLED status.
      if (typeof tx.order.updateMany === 'function') {
        const updated = await tx.order.updateMany({
          where: {
            id: order.id,
            status: order.status,
          },
          data: { status: lifecycle.status },
        });
        if (updated.count === 1) {
          effectiveStatus = lifecycle.status;
        }
      } else {
        const updatedOrder = await tx.order.update({
          where: { id: order.id },
          data: { status: lifecycle.status },
        });
        effectiveStatus = updatedOrder.status;
      }
    }

    const refreshed = await tx.order.findUnique({
      where: { id: orderId },
      include: {
        restaurant: true,
        items: true,
        events: {
          orderBy: { occurredAt: 'asc' },
        },
      },
    });

    const finalOrder = refreshed ?? { ...order, status: effectiveStatus };
    const sortedEvents = [...(finalOrder.events ?? [])].sort(
      (a, b) => new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime(),
    );

    return {
      order: finalOrder,
      events: sortedEvents,
      lifecycle:
        finalOrder.status === 'CANCELLED'
          ? {
              ...lifecycle,
              status: 'CANCELLED',
              nextStatus: null,
              nextTransitionAt: null,
              secondsUntilNext: null,
            }
          : lifecycle,
    };
  };

  return typeof prisma.$transaction === 'function'
    ? prisma.$transaction(runSync, TX_OPTIONS)
    : runSync(prisma);
}
