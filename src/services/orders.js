import { config } from '../config/env.js';
import { TX_OPTIONS, getPrisma } from '../db/client.js';
import { AppError } from '../middleware/error.js';
import { MAX_ITEM_QUANTITY, lockCartRow } from './cart.js';
import { computeEta } from './eta.js';
import {
  ALLERGEN_DISCLAIMER,
  evaluateDishSafety,
  isRestaurantOpen,
  requiresHighValueApproval,
  wrapUntrustedText,
} from './guardrails.js';
import {
  CANCELLABLE_ORDER_STATUSES,
  computeLifecycleState,
  insertMissingOrderEvents,
  syncOrderLifecycle,
} from './lifecycle.js';
import { computeCartHash, computeCartTotals, fromPaise, toPaise } from './pricing.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Format integer paise as an exact 2-decimal string suitable for Prisma Decimal columns.
 * @param {number} paise
 * @returns {string}
 */
function paiseToDecimalString(paise) {
  return (paise / 100).toFixed(2);
}

/**
 * Normalize a Decimal/string/number price to a 2-decimal number.
 * @param {unknown} value
 * @returns {number}
 */
function toPriceNumber(value) {
  return fromPaise(toPaise(value));
}

/**
 * Lock an `order_confirmations` row inside a transaction.
 * @param {any} tx
 * @param {string} confirmationId
 * @param {{ lockConfirmation?: (tx: any, id: string) => Promise<void> }} deps
 */
async function lockConfirmationRow(tx, confirmationId, deps = {}) {
  if (typeof deps.lockConfirmation === 'function') {
    await deps.lockConfirmation(tx, confirmationId);
    return;
  }
  if (typeof tx.$queryRaw === 'function') {
    await tx.$queryRaw`SELECT id FROM order_confirmations WHERE id = ${confirmationId}::uuid FOR UPDATE`;
  }
}

/**
 * Lock an `orders` row inside a transaction.
 * @param {any} tx
 * @param {string} orderId
 * @param {{ lockOrder?: (tx: any, id: string) => Promise<void> }} deps
 */
async function lockOrderRow(tx, orderId, deps = {}) {
  if (typeof deps.lockOrder === 'function') {
    await deps.lockOrder(tx, orderId);
    return;
  }
  if (typeof tx.$queryRaw === 'function') {
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
  }
}

/**
 * Serialize a persisted `Order` with its snapshot items, timeline events, and
 * optional lifecycle forecast.
 *
 * @param {any} order
 * @param {any} [lifecycle]
 * @param {boolean} [idempotentReplay]
 */
export function formatOrder(order, lifecycle = null, idempotentReplay = false) {
  const sortedEvents = [...(order?.events ?? [])]
    .sort((a, b) => new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime())
    .map((ev) => ({
      id: ev.id,
      status: ev.status,
      occurredAt: new Date(ev.occurredAt).toISOString(),
    }));

  const items = (order?.items ?? []).map((item) => {
    const unitPricePaise = toPaise(item.unitPriceSnapshot);
    return {
      id: item.id,
      dish_id: item.dishId,
      dishId: item.dishId,
      name: item.dishNameSnapshot,
      unitPrice: fromPaise(unitPricePaise),
      quantity: item.quantity,
      lineTotal: fromPaise(unitPricePaise * item.quantity),
    };
  });

  const restaurant = order?.restaurant
    ? {
        id: order.restaurant.id,
        name: order.restaurant.name,
        city: order.restaurant.city,
        cuisine: order.restaurant.cuisine,
        description: wrapUntrustedText(order.restaurant.description ?? ''),
        openHours: order.restaurant.openHours,
      }
    : {
        id: order?.restaurantId ?? null,
      };

  return {
    id: order.id,
    orderId: order.id,
    order_id: order.id,
    confirmationId: order.confirmationId,
    status: order.status,
    restaurant,
    items,
    subtotal: toPriceNumber(order.subtotal),
    deliveryFee: toPriceNumber(order.deliveryFee),
    total: toPriceNumber(order.total),
    deliveryAddress: order.deliveryAddress ?? null,
    etaMinutes: order.etaMinutes ?? null,
    etaPrecision: order.etaPrecision ?? 'unavailable',
    highValueApprovedAt: order.highValueApprovedAt
      ? new Date(order.highValueApprovedAt).toISOString()
      : null,
    placedAt: new Date(order.placedAt).toISOString(),
    cancelledAt: order.cancelledAt ? new Date(order.cancelledAt).toISOString() : null,
    timeline: sortedEvents,
    events: sortedEvents,
    canCancel: CANCELLABLE_ORDER_STATUSES.includes(order.status),
    ...(lifecycle
      ? {
          lifecycle: {
            status: order.status,
            elapsedSeconds: lifecycle.elapsedSeconds,
            nextStatus: order.status === 'CANCELLED' ? null : lifecycle.nextStatus,
            nextTransitionAt:
              order.status === 'CANCELLED' || !lifecycle.nextTransitionAt
                ? null
                : new Date(lifecycle.nextTransitionAt).toISOString(),
            secondsUntilNext:
              order.status === 'CANCELLED' ? null : lifecycle.secondsUntilNext,
          },
        }
      : {}),
    idempotentReplay,
    allergenDisclaimer: ALLERGEN_DISCLAIMER,
  };
}

/**
 * Place an order strictly from a single-use, unexpired `OrderConfirmation`
 * inside one ACID transaction with row-level locks on confirmation & cart.
 *
 * Enforces:
 * - `(userId, idempotencyKey)` replay safety
 * - Ownership isolation (`confirmation.userId === user.id`)
 * - Status `PENDING` & `expiresAt > now`
 * - Exact canonical `cartHash` & `approvedTotal` match (rejects drift)
 * - Fresh restaurant `isOpen === true` + dish diet + allergen revalidation
 * - Explicit `confirmHighValue === true` when total > `config.highValueThresholdInr`
 * - Atomic single-use consumption (`updateMany` count === 1)
 * - Snapshot `Order`, `OrderItem`s, initial `PLACED` `OrderEvent`
 * - Cart cleared + `restaurantId = null` + `version` incremented
 *
 * @param {{
 *   user: { id: string, city?: string, address?: string | null, diet?: string, allergens?: string[], latitude?: number | null, longitude?: number | null },
 *   confirmationId: string,
 *   confirmHighValue?: boolean,
 *   idempotencyKey?: string | null,
 * }} params
 * @param {{
 *   prisma?: any,
 *   now?: Date | string | number,
 *   lockConfirmation?: (tx: any, id: string) => Promise<void>,
 *   lockCart?: (tx: any, id: string) => Promise<void>,
 *   schedule?: Record<string, number>,
 * }} [deps]
 */
export async function placeOrder(params, deps = {}) {
  const prisma = deps.prisma ?? getPrisma();
  const { user, confirmationId, confirmHighValue = false } = params;
  const rawConfirmationId = String(confirmationId ?? '').trim();

  if (!rawConfirmationId || !UUID_PATTERN.test(rawConfirmationId)) {
    throw new AppError(
      400,
      'INVALID_CONFIRMATION_ID',
      'A valid UUID confirmation_id is required to place an order.',
    );
  }

  const rawKey =
    params.idempotencyKey !== undefined && params.idempotencyKey !== null
      ? String(params.idempotencyKey).trim()
      : '';
  const idempotencyKey = rawKey.length > 0 ? rawKey : null;
  if (idempotencyKey && idempotencyKey.length > 128) {
    throw new AppError(
      400,
      'INVALID_IDEMPOTENCY_KEY',
      'idempotency_key must be 128 characters or fewer.',
    );
  }

  const now = deps.now ? new Date(deps.now) : new Date();

  const findReplayOrder = async (tx) => {
    if (!idempotencyKey) {
      return null;
    }
    return tx.order.findUnique({
      where: {
        userId_idempotencyKey: {
          userId: user.id,
          idempotencyKey,
        },
      },
      include: {
        restaurant: true,
        items: true,
        events: { orderBy: { occurredAt: 'asc' } },
      },
    });
  };

  try {
    return await prisma.$transaction(async (tx) => {
      // Check idempotent replay first before attempting to consume anything.
      const priorOrder = await findReplayOrder(tx);
      if (priorOrder) {
        const lifecycle = computeLifecycleState(priorOrder.placedAt, now, deps.schedule);
        return formatOrder(priorOrder, lifecycle, true);
      }

      // Peek ownership + cartId before locking so we ALWAYS lock in canonical
      // order (carts -> order_confirmations), eliminating AB-BA deadlocks and
      // avoiding locking another user's row.
      const peek = await tx.orderConfirmation.findUnique({
        where: { id: rawConfirmationId },
      });

      if (!peek || peek.userId !== user.id) {
        throw new AppError(
          404,
          'CONFIRMATION_NOT_FOUND',
          'Order confirmation was not found.',
        );
      }

      await lockCartRow(tx, peek.cartId, deps);
      await lockConfirmationRow(tx, rawConfirmationId, deps);

      // Re-check replay after locks in case a parallel identical request committed while waiting.
      const replayAfterLock = await findReplayOrder(tx);
      if (replayAfterLock) {
        const lifecycle = computeLifecycleState(replayAfterLock.placedAt, now, deps.schedule);
        return formatOrder(replayAfterLock, lifecycle, true);
      }

      const confirmation = await tx.orderConfirmation.findUnique({
        where: { id: rawConfirmationId },
      });

      if (!confirmation || confirmation.userId !== user.id) {
        throw new AppError(
          404,
          'CONFIRMATION_NOT_FOUND',
          'Order confirmation was not found.',
        );
      }

      if (confirmation.status === 'CONSUMED') {
        throw new AppError(
          409,
          'CONFIRMATION_ALREADY_USED',
          'This order confirmation has already been used.',
        );
      }

      if (confirmation.status === 'INVALIDATED') {
        throw new AppError(
          409,
          'CONFIRMATION_INVALIDATED',
          'Your cart changed after this preview. Please preview your order again.',
        );
      }

      const expiresAtMs = new Date(confirmation.expiresAt).getTime();
      if (confirmation.status === 'EXPIRED' || !Number.isFinite(expiresAtMs) || expiresAtMs <= now.getTime()) {
        throw new AppError(
          409,
          'CONFIRMATION_EXPIRED',
          'This order confirmation has expired. Please preview your order again.',
        );
      }

      if (confirmation.status !== 'PENDING') {
        throw new AppError(
          409,
          'CONFIRMATION_INVALID',
          'This order confirmation is no longer valid.',
        );
      }

      const cart = await tx.cart.findUnique({
        where: { id: confirmation.cartId },
        include: {
          restaurant: true,
          items: {
            include: {
              dish: {
                include: { restaurant: true },
              },
            },
            orderBy: { dishId: 'asc' },
          },
        },
      });

      if (!cart || cart.userId !== user.id) {
        throw new AppError(404, 'CART_NOT_FOUND', 'Cart associated with this confirmation was not found.');
      }

      const cartItems = Array.isArray(cart.items) ? cart.items : [];
      if (cartItems.length === 0) {
        throw new AppError(400, 'EMPTY_CART', 'Your cart is empty. Please add items and preview again.');
      }

      const restaurantId = cart.restaurantId;
      const restaurant = cart.restaurant ?? cartItems[0]?.dish?.restaurant ?? null;
      if (!restaurantId || !restaurant) {
        throw new AppError(
          409,
          'CART_CORRUPTED',
          'Cart restaurant metadata is missing. Please clear your cart and try again.',
        );
      }

      const activeUser =
        (await tx.user?.findUnique?.({ where: { id: user.id } })) ?? user;

      // Revalidate restaurant open status freshly.
      const openStatus = isRestaurantOpen(restaurant);
      if (!openStatus.open) {
        throw new AppError(
          409,
          'RESTAURANT_CLOSED',
          openStatus.reason || `${restaurant.name} is currently closed and cannot accept orders.`,
          { restaurantId: restaurant.id },
        );
      }

      // Revalidate every dish's restaurant, quantity bounds, diet, and allergens freshly.
      for (const item of cartItems) {
        const dish = item.dish;
        if (!dish || dish.restaurantId !== restaurantId) {
          throw new AppError(
            409,
            'DIFFERENT_RESTAURANT',
            'Your cart contains dishes from multiple restaurants.',
          );
        }
        if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_ITEM_QUANTITY) {
          throw new AppError(
            400,
            'INVALID_QUANTITY',
            `Quantity for ${dish.name} (${dish.id}) must be between 1 and ${MAX_ITEM_QUANTITY}.`,
          );
        }
        const safety = evaluateDishSafety(dish, activeUser);
        if (!safety.allowed) {
          const code =
            safety.blockedAllergens.length > 0
              ? 'ALLERGEN_VIOLATION'
              : safety.unknownMetadata
                ? 'SAFETY_METADATA_MISSING'
                : 'DIET_VIOLATION';
          throw new AppError(
            400,
            code,
            `Dish ${dish.name} (${dish.id}) violates your current safety settings: ${safety.reasons.join(' ')}`,
            {
              dishId: dish.id,
              reasons: safety.reasons,
              blockedAllergens: safety.blockedAllergens,
            },
          );
        }
      }

      // Recompute canonical cartHash & totals in integer paise and reject any drift.
      const pricingItems = cartItems.map((item) => ({
        dishId: item.dishId,
        quantity: item.quantity,
        unitPricePaise: toPaise(item.dish.price),
      }));
      const totals = computeCartTotals(pricingItems, config.deliveryFeeInr);
      const currentHash = computeCartHash({
        restaurantId,
        items: pricingItems,
      });

      if (
        currentHash !== confirmation.cartHash ||
        totals.totalPaise !== toPaise(confirmation.approvedTotal)
      ) {
        throw new AppError(
          409,
          'CART_HASH_MISMATCH',
          'Your cart contents or menu prices changed since preview. Please preview your order again.',
        );
      }

      // Enforce explicit second confirmation for high-value orders (> ₹2,000).
      const highValueRequired =
        Boolean(confirmation.requiresHighValueApproval) ||
        requiresHighValueApproval(totals.total);

      if (highValueRequired && confirmHighValue !== true) {
        throw new AppError(
          400,
          'HIGH_VALUE_CONFIRMATION_REQUIRED',
          `Orders above ₹${config.highValueThresholdInr} require explicit second confirmation (confirm_high_value: true).`,
          {
            total: totals.total,
            threshold: config.highValueThresholdInr,
          },
        );
      }

      // Atomically consume confirmation EXACTLY ONCE.
      const consumed = await tx.orderConfirmation.updateMany({
        where: {
          id: confirmation.id,
          userId: activeUser.id,
          status: 'PENDING',
          expiresAt: { gt: now },
        },
        data: {
          status: 'CONSUMED',
          consumedAt: now,
          ...(highValueRequired ? { highValueConfirmedAt: now } : {}),
        },
      });

      if (consumed.count !== 1) {
        throw new AppError(
          409,
          'CONFIRMATION_ALREADY_USED',
          'This order confirmation has already been consumed or expired.',
        );
      }

      const eta = computeEta({
        restaurant,
        user: activeUser,
        prepMinutesList: cartItems.map((item) => Number(item.dish.prepMinutes)),
      });

      const order = await tx.order.create({
        data: {
          userId: activeUser.id,
          restaurantId,
          confirmationId: confirmation.id,
          idempotencyKey,
          deliveryAddress: activeUser.address ?? null,
          subtotal: paiseToDecimalString(totals.subtotalPaise),
          deliveryFee: paiseToDecimalString(totals.deliveryFeePaise),
          total: paiseToDecimalString(totals.totalPaise),
          etaMinutes: eta.etaMinutes,
          etaPrecision: eta.etaPrecision,
          status: 'PLACED',
          highValueApprovedAt: highValueRequired ? now : null,
          placedAt: now,
        },
      });

      const orderItemRows = cartItems.map((item) => ({
        orderId: order.id,
        dishId: item.dish.id,
        dishNameSnapshot: item.dish.name,
        unitPriceSnapshot: paiseToDecimalString(toPaise(item.dish.price)),
        quantity: item.quantity,
      }));

      if (typeof tx.orderItem.createMany === 'function') {
        await tx.orderItem.createMany({ data: orderItemRows });
      } else {
        for (const row of orderItemRows) {
          await tx.orderItem.create({ data: row });
        }
      }

      await tx.orderEvent.create({
        data: {
          orderId: order.id,
          status: 'PLACED',
          occurredAt: now,
        },
      });

      // Clear cart and release restaurant lock in the same transaction.
      await tx.cartItem.deleteMany({
        where: { cartId: cart.id },
      });
      await tx.cart.update({
        where: { id: cart.id },
        data: {
          restaurantId: null,
          version: { increment: 1 },
        },
      });

      const fullOrder = {
        ...order,
        restaurant,
        items: orderItemRows.map((row, idx) => ({ id: `snapshot-${idx}`, ...row })),
        events: [{ id: 'placed-event', orderId: order.id, status: 'PLACED', occurredAt: now }],
      };

      const lifecycle = computeLifecycleState(order.placedAt, now, deps.schedule);
      return formatOrder(fullOrder, lifecycle, false);
    }, TX_OPTIONS);
  } catch (error) {
    if (error?.code === 'P2002' && idempotencyKey) {
      const existing = await findReplayOrder(prisma);
      if (existing) {
        const lifecycle = computeLifecycleState(existing.placedAt, now, deps.schedule);
        return formatOrder(existing, lifecycle, true);
      }
    }
    throw error;
  }
}

/**
 * Retrieve and deterministically synchronize lifecycle status for one order
 * owned by the authenticated user.
 *
 * @param {{ user: { id: string }, orderId: string }} params
 * @param {{ prisma?: any, now?: Date | string | number, schedule?: Record<string, number> }} [deps]
 */
export async function trackOrder(params, deps = {}) {
  const prisma = deps.prisma ?? getPrisma();
  const { user, orderId } = params;
  const trimmedOrderId = String(orderId ?? '').trim();

  if (!trimmedOrderId || !UUID_PATTERN.test(trimmedOrderId)) {
    throw new AppError(400, 'INVALID_ORDER_ID', 'A valid UUID order_id is required.');
  }

  const ownedCheck = await prisma.order.findUnique({
    where: { id: trimmedOrderId },
    select: { id: true, userId: true },
  });

  if (!ownedCheck || ownedCheck.userId !== user.id) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order was not found.');
  }

  const synced = await syncOrderLifecycle(trimmedOrderId, deps);
  if (!synced) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order was not found.');
  }

  return formatOrder(synced.order, synced.lifecycle, false);
}

/**
 * Cancel an order owned by the authenticated user. Allowed ONLY when the
 * deterministic lifecycle status (computed from `placedAt` and `now`) is
 * `PLACED` or `ACCEPTED`. Runs under a row lock so concurrent lifecycle syncs
 * or double-cancels cannot corrupt state.
 *
 * @param {{ user: { id: string }, orderId: string }} params
 * @param {{ prisma?: any, now?: Date | string | number, schedule?: Record<string, number>, lockOrder?: (tx: any, id: string) => Promise<void> }} [deps]
 */
export async function cancelOrder(params, deps = {}) {
  const prisma = deps.prisma ?? getPrisma();
  const { user, orderId } = params;
  const trimmedOrderId = String(orderId ?? '').trim();

  if (!trimmedOrderId || !UUID_PATTERN.test(trimmedOrderId)) {
    throw new AppError(400, 'INVALID_ORDER_ID', 'A valid UUID order_id is required.');
  }

  const now = deps.now ? new Date(deps.now) : new Date();

  return prisma.$transaction(async (tx) => {
    await lockOrderRow(tx, trimmedOrderId, deps);

    const order = await tx.order.findUnique({
      where: { id: trimmedOrderId },
      include: {
        restaurant: true,
        items: true,
        events: { orderBy: { occurredAt: 'asc' } },
      },
    });

    if (!order || order.userId !== user.id) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order was not found.');
    }

    if (order.status === 'CANCELLED') {
      throw new AppError(
        409,
        'ORDER_ALREADY_CANCELLED',
        'This order has already been cancelled.',
      );
    }

    // Always compute effective status from clock so stale DB rows cannot bypass window.
    const lifecycle = computeLifecycleState(order.placedAt, now, deps.schedule);
    if (!CANCELLABLE_ORDER_STATUSES.includes(lifecycle.status)) {
      throw new AppError(
        409,
        'ORDER_NOT_CANCELLABLE',
        `Order cannot be cancelled once it has reached ${lifecycle.status}. Cancellation is only allowed in PLACED or ACCEPTED.`,
        { currentStatus: lifecycle.status },
      );
    }

    const eventsToPersist = [
      ...lifecycle.reachedStatuses,
      { status: 'CANCELLED', occurredAt: now },
    ];
    await insertMissingOrderEvents(tx, order.id, order.events ?? [], eventsToPersist);

    await tx.order.update({
      where: { id: order.id },
      data: {
        status: 'CANCELLED',
        cancelledAt: now,
      },
    });

    const refreshed = await tx.order.findUnique({
      where: { id: order.id },
      include: {
        restaurant: true,
        items: true,
        events: { orderBy: { occurredAt: 'asc' } },
      },
    });

    const finalOrder = refreshed ?? {
      ...order,
      status: 'CANCELLED',
      cancelledAt: now,
    };

    return formatOrder(
      finalOrder,
      {
        ...lifecycle,
        status: 'CANCELLED',
        nextStatus: null,
        nextTransitionAt: null,
        secondsUntilNext: null,
      },
      false,
    );
  }, TX_OPTIONS);
}

/**
 * List the authenticated user's order history, synchronizing lifecycle status
 * deterministically for active orders.
 *
 * @param {{ user: { id: string }, limit?: number }} params
 * @param {{ prisma?: any, now?: Date | string | number, schedule?: Record<string, number> }} [deps]
 */
export async function listOrders(params, deps = {}) {
  const prisma = deps.prisma ?? getPrisma();
  const { user, limit = 25 } = params;
  const clampedLimit = Math.min(100, Math.max(1, Number.parseInt(String(limit), 10) || 25));

  const orders = await prisma.order.findMany({
    where: { userId: user.id },
    include: {
      restaurant: true,
      items: true,
      events: { orderBy: { occurredAt: 'asc' } },
    },
    orderBy: { placedAt: 'desc' },
    take: clampedLimit,
  });

  const results = [];
  for (const order of orders) {
    if (order.status === 'CANCELLED' || order.status === 'DELIVERED') {
      results.push(formatOrder(order, null, false));
      continue;
    }
    const synced = await syncOrderLifecycle(order.id, deps);
    if (synced) {
      results.push(formatOrder(synced.order, synced.lifecycle, false));
    } else {
      results.push(formatOrder(order, null, false));
    }
  }

  return {
    orders: results,
    count: results.length,
  };
}
