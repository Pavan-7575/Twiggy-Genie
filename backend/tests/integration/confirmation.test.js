import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { addToCart } from '../../src/services/cart.js';
import { previewOrder } from '../../src/services/confirmation.js';
import { cancelOrder, placeOrder, trackOrder } from '../../src/services/orders.js';

/**
 * Simple async per-key mutex simulating PostgreSQL `SELECT ... FOR UPDATE`.
 */
function createRowMutex() {
  const queues = new Map();
  return async (key, heldSet) => {
    if (heldSet.has(key)) return;
    while (queues.has(key)) {
      await queues.get(key);
    }
    let release;
    const promise = new Promise((resolve) => {
      release = resolve;
    });
    queues.set(key, promise);
    heldSet.set(key, () => {
      queues.delete(key);
      release();
    });
  };
}

/**
 * Transactional in-memory Prisma fake with real mutex-based row locking.
 */
function createTransactionalFakePrisma({ users, restaurants, dishes }) {
  const state = {
    users: new Map(users.map((u) => [u.id, structuredClone(u)])),
    restaurants: new Map(restaurants.map((r) => [r.id, structuredClone(r)])),
    dishes: new Map(dishes.map((d) => [d.id, structuredClone(d)])),
    carts: new Map(),
    cartItems: new Map(),
    orderConfirmations: new Map(),
    orders: new Map(),
    orderItems: new Map(),
    orderEvents: new Map(),
  };

  const acquireLock = createRowMutex();

  const attachDish = (dish) => {
    if (!dish) return null;
    const rest = state.restaurants.get(dish.restaurantId) ?? null;
    return { ...structuredClone(dish), restaurant: rest ? structuredClone(rest) : null };
  };

  const attachCart = (cart) => {
    if (!cart) return null;
    const items = [...state.cartItems.values()]
      .filter((ci) => ci.cartId === cart.id)
      .sort((a, b) => a.dishId.localeCompare(b.dishId))
      .map((ci) => ({ ...structuredClone(ci), dish: attachDish(state.dishes.get(ci.dishId)) }));
    const rest = cart.restaurantId ? state.restaurants.get(cart.restaurantId) ?? null : null;
    return { ...structuredClone(cart), restaurant: rest ? structuredClone(rest) : null, items };
  };

  const attachOrder = (order) => {
    if (!order) return null;
    const rest = state.restaurants.get(order.restaurantId) ?? null;
    const items = [...state.orderItems.values()]
      .filter((oi) => oi.orderId === order.id)
      .map((oi) => structuredClone(oi));
    const events = [...state.orderEvents.values()]
      .filter((ev) => ev.orderId === order.id)
      .sort((a, b) => new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime())
      .map((ev) => structuredClone(ev));
    return { ...structuredClone(order), restaurant: rest ? structuredClone(rest) : null, items, events };
  };

  const buildClient = (heldLocks) => ({
    $heldLocks: heldLocks,
    $queryRaw: async () => [],
    $transaction: async (fn) => {
      const txLocks = new Map();
      try {
        return await fn(buildClient(txLocks));
      } finally {
        for (const release of txLocks.values()) {
          release();
        }
      }
    },
    user: {
      findUnique: async ({ where }) =>
        where.id && state.users.has(where.id)
          ? structuredClone(state.users.get(where.id))
          : null,
    },
    dish: {
      findUnique: async ({ where, include }) => {
        const dish = state.dishes.get(where.id);
        if (!dish) return null;
        return include?.restaurant ? attachDish(dish) : structuredClone(dish);
      },
    },
    cart: {
      findUnique: async ({ where }) => {
        const cart = where.id
          ? state.carts.get(where.id)
          : [...state.carts.values()].find((c) => c.userId === where.userId);
        return attachCart(cart);
      },
      create: async ({ data }) => {
        const cart = {
          id: randomUUID(),
          userId: data.userId,
          restaurantId: data.restaurantId ?? null,
          version: data.version ?? 1,
          updatedAt: new Date(),
        };
        state.carts.set(cart.id, cart);
        return attachCart(cart);
      },
      update: async ({ where, data }) => {
        const cart = state.carts.get(where.id);
        if (data.restaurantId !== undefined) cart.restaurantId = data.restaurantId;
        if (data.version?.increment) cart.version += data.version.increment;
        cart.updatedAt = new Date();
        return attachCart(cart);
      },
    },
    cartItem: {
      findUnique: async ({ where }) => {
        const found = [...state.cartItems.values()].find(
          (ci) =>
            ci.cartId === where.cartId_dishId.cartId &&
            ci.dishId === where.cartId_dishId.dishId,
        );
        return found ? structuredClone(found) : null;
      },
      findMany: async ({ where }) =>
        [...state.cartItems.values()]
          .filter((ci) => ci.cartId === where.cartId)
          .map((ci) => structuredClone(ci)),
      upsert: async ({ where, create, update }) => {
        const existing = [...state.cartItems.values()].find(
          (ci) =>
            ci.cartId === where.cartId_dishId.cartId &&
            ci.dishId === where.cartId_dishId.dishId,
        );
        if (existing) {
          existing.quantity = update.quantity;
          return structuredClone(existing);
        }
        const created = { id: randomUUID(), ...create };
        state.cartItems.set(created.id, created);
        return structuredClone(created);
      },
      delete: async ({ where }) => {
        state.cartItems.delete(where.id);
      },
      deleteMany: async ({ where }) => {
        let count = 0;
        for (const [id, ci] of state.cartItems.entries()) {
          if (ci.cartId === where.cartId) {
            state.cartItems.delete(id);
            count += 1;
          }
        }
        return { count };
      },
    },
    orderConfirmation: {
      findUnique: async ({ where }) =>
        state.orderConfirmations.has(where.id)
          ? structuredClone(state.orderConfirmations.get(where.id))
          : null,
      create: async ({ data }) => {
        const row = { id: randomUUID(), ...data, createdAt: new Date() };
        state.orderConfirmations.set(row.id, row);
        return structuredClone(row);
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const row of state.orderConfirmations.values()) {
          if (where.id && row.id !== where.id) continue;
          if (where.userId && row.userId !== where.userId) continue;
          if (where.cartId && row.cartId !== where.cartId) continue;
          if (where.status && row.status !== where.status) continue;
          if (where.expiresAt?.gt && new Date(row.expiresAt) <= new Date(where.expiresAt.gt)) continue;
          Object.assign(row, data);
          count += 1;
        }
        return { count };
      },
    },
    order: {
      findUnique: async ({ where }) => {
        if (where.id) return attachOrder(state.orders.get(where.id));
        if (where.userId_idempotencyKey) {
          const { userId, idempotencyKey } = where.userId_idempotencyKey;
          const match = [...state.orders.values()].find(
            (o) => o.userId === userId && o.idempotencyKey === idempotencyKey,
          );
          return attachOrder(match);
        }
        return null;
      },
      create: async ({ data }) => {
        if (data.idempotencyKey) {
          const dup = [...state.orders.values()].find(
            (o) => o.userId === data.userId && o.idempotencyKey === data.idempotencyKey,
          );
          if (dup) {
            const err = new Error('Unique constraint');
            err.code = 'P2002';
            throw err;
          }
        }
        const row = { id: randomUUID(), ...data, updatedAt: new Date() };
        state.orders.set(row.id, row);
        return structuredClone(row);
      },
      update: async ({ where, data }) => {
        const order = state.orders.get(where.id);
        Object.assign(order, data);
        return structuredClone(order);
      },
      updateMany: async ({ where, data }) => {
        const order = state.orders.get(where.id);
        if (!order || (where.status && order.status !== where.status)) return { count: 0 };
        Object.assign(order, data);
        return { count: 1 };
      },
    },
    orderItem: {
      createMany: async ({ data }) => {
        for (const row of data) {
          state.orderItems.set(randomUUID(), { id: randomUUID(), ...row });
        }
        return { count: data.length };
      },
    },
    orderEvent: {
      create: async ({ data }) => {
        const dup = [...state.orderEvents.values()].find(
          (ev) => ev.orderId === data.orderId && ev.status === data.status,
        );
        if (dup) {
          const err = new Error('Unique constraint');
          err.code = 'P2002';
          throw err;
        }
        const ev = { id: randomUUID(), ...data };
        state.orderEvents.set(ev.id, ev);
        return structuredClone(ev);
      },
      createMany: async ({ data, skipDuplicates }) => {
        let count = 0;
        for (const row of data) {
          const dup = [...state.orderEvents.values()].find(
            (ev) => ev.orderId === row.orderId && ev.status === row.status,
          );
          if (dup && skipDuplicates) continue;
          state.orderEvents.set(randomUUID(), { id: randomUUID(), ...row });
          count += 1;
        }
        return { count };
      },
    },
  });

  const deps = {
    prisma: buildClient(new Map()),
    lockConfirmation: async (tx, id) => acquireLock(`conf:${id}`, tx.$heldLocks),
    lockCart: async (tx, id) => acquireLock(`cart:${id}`, tx.$heldLocks),
    lockOrder: async (tx, id) => acquireLock(`order:${id}`, tx.$heldLocks),
  };

  return { deps, state };
}

function makeFixture() {
  const userA = { id: randomUUID(), city: 'Bengaluru', diet: 'veg', allergens: ['tree_nut'], defaultBudget: 3000, address: '1 MG Road' };
  const userB = { id: randomUUID(), city: 'Bengaluru', diet: 'veg', allergens: [], defaultBudget: 3000, address: '2 Church St' };
  const restaurants = [
    {
      id: 'R001',
      name: 'Chaat Hub 1',
      city: 'Bengaluru',
      cuisine: 'South Indian',
      description: 'South Indian kitchen.',
      lat: 13.04,
      lng: 77.61,
      rating: 4.7,
      openHours: '10:00-23:00',
      isOpen: true,
      priceBand: 2,
    },
  ];
  const dishes = [
    { id: 'D0001', restaurantId: 'R001', name: 'Mysore Masala Dosa', vegType: 'veg', jainFriendly: true, spiceLevel: 3, allergens: [], price: '250.00', prepMinutes: 10, rating: 4.5 },
    { id: 'D0100', restaurantId: 'R001', name: 'Exact 2000 Thali', vegType: 'veg', jainFriendly: true, spiceLevel: 2, allergens: [], price: '2000.00', prepMinutes: 20, rating: 4.8 },
    { id: 'D0101', restaurantId: 'R001', name: 'Over 2000 Feast', vegType: 'veg', jainFriendly: true, spiceLevel: 2, allergens: [], price: '2000.01', prepMinutes: 20, rating: 4.9 },
  ];
  return { userA, userB, ...createTransactionalFakePrisma({ users: [userA, userB], restaurants, dishes }) };
}

describe('confirmation & ACID placeOrder suite', () => {
  test('5x parallel placeOrder race consumes confirmation EXACTLY ONCE', async () => {
    const { userA, deps, state } = makeFixture();
    await addToCart({ user: userA, dishId: 'D0001', quantity: 2 }, deps);
    const preview = await previewOrder({ user: userA }, deps);

    const outcomes = await Promise.allSettled(
      Array.from({ length: 5 }, (_, idx) =>
        placeOrder(
          {
            user: userA,
            confirmationId: preview.confirmationId,
            idempotencyKey: `race-key-${idx}`,
          },
          deps,
        ),
      ),
    );

    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
    const rejected = outcomes.filter((o) => o.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'exactly 1 parallel placeOrder must succeed');
    assert.equal(rejected.length, 4, 'other 4 must be rejected');
    assert.ok(rejected.every((r) => r.reason.code === 'CONFIRMATION_ALREADY_USED'));
    assert.equal(state.orders.size, 1);
    assert.equal(state.orderConfirmations.get(preview.confirmationId).status, 'CONSUMED');
    assert.equal(state.cartItems.size, 0);
    assert.equal([...state.carts.values()][0].restaurantId, null);
  });

  test('idempotent replay with same userId + idempotencyKey returns existing order', async () => {
    const { userA, deps, state } = makeFixture();
    await addToCart({ user: userA, dishId: 'D0001', quantity: 1 }, deps);
    const preview = await previewOrder({ user: userA }, deps);

    const first = await placeOrder(
      { user: userA, confirmationId: preview.confirmationId, idempotencyKey: 'idem-123' },
      deps,
    );
    const second = await placeOrder(
      { user: userA, confirmationId: preview.confirmationId, idempotencyKey: 'idem-123' },
      deps,
    );

    assert.equal(first.idempotentReplay, false);
    assert.equal(second.idempotentReplay, true);
    assert.equal(first.id, second.id);
    assert.equal(state.orders.size, 1);
  });

  test('rejects invalidated, expired, reused, hash-drifted, and cross-user confirmations', async () => {
    const { userA, userB, deps, state } = makeFixture();
    const baseNow = new Date('2026-12-22T12:00:00Z');

    // Invalidated after cart mutation.
    await addToCart({ user: userA, dishId: 'D0001', quantity: 1 }, deps);
    const p1 = await previewOrder({ user: userA }, { ...deps, now: baseNow });
    await addToCart({ user: userA, dishId: 'D0001', quantity: 2, mode: 'set' }, deps);
    await assert.rejects(
      () => placeOrder({ user: userA, confirmationId: p1.confirmationId }, { ...deps, now: baseNow }),
      (err) => err.code === 'CONFIRMATION_INVALIDATED',
    );

    // Cross-user rejection.
    const p2 = await previewOrder({ user: userA }, { ...deps, now: baseNow, ttlSeconds: 60 });
    await assert.rejects(
      () => placeOrder({ user: userB, confirmationId: p2.confirmationId }, { ...deps, now: baseNow }),
      (err) => err.code === 'CONFIRMATION_NOT_FOUND' && err.statusCode === 404,
    );

    // Expired confirmation.
    await assert.rejects(
      () =>
        placeOrder(
          { user: userA, confirmationId: p2.confirmationId },
          { ...deps, now: new Date(baseNow.getTime() + 61_000) },
        ),
      (err) => err.code === 'CONFIRMATION_EXPIRED',
    );

    // Cart hash drift (menu price changed after preview).
    const p3 = await previewOrder({ user: userA }, { ...deps, now: baseNow });
    state.dishes.get('D0001').price = '299.00';
    await assert.rejects(
      () => placeOrder({ user: userA, confirmationId: p3.confirmationId }, { ...deps, now: baseNow }),
      (err) => err.code === 'CART_HASH_MISMATCH',
    );

    // Fresh preview -> allergen added between preview & place -> blocked.
    const p4 = await previewOrder({ user: userA }, { ...deps, now: baseNow });
    state.dishes.get('D0001').allergens = ['tree_nut'];
    await assert.rejects(
      () => placeOrder({ user: userA, confirmationId: p4.confirmationId }, { ...deps, now: baseNow }),
      (err) => err.code === 'ALLERGEN_VIOLATION',
    );

    // Restaurant closed between preview & place -> blocked.
    state.dishes.get('D0001').allergens = [];
    state.restaurants.get('R001').isOpen = false;
    await assert.rejects(
      () => placeOrder({ user: userA, confirmationId: p4.confirmationId }, { ...deps, now: baseNow }),
      (err) => err.code === 'RESTAURANT_CLOSED',
    );

    // Reused confirmation rejected.
    state.restaurants.get('R001').isOpen = true;
    const okOrder = await placeOrder({ user: userA, confirmationId: p4.confirmationId }, { ...deps, now: baseNow });
    assert.equal(okOrder.status, 'PLACED');
    await assert.rejects(
      () => placeOrder({ user: userA, confirmationId: p4.confirmationId }, { ...deps, now: baseNow }),
      (err) => err.code === 'CONFIRMATION_ALREADY_USED',
    );
  });

  test('enforces high-value second confirmation strictly above INR 2000', async () => {
    const { userA, deps } = makeFixture();

    // Exactly Rs 2000.00 -> allowed without confirmHighValue.
    await addToCart({ user: userA, dishId: 'D0100', quantity: 1 }, deps);
    const exactPreview = await previewOrder({ user: userA }, deps);
    assert.equal(exactPreview.requiresHighValueApproval, false);
    const exactOrder = await placeOrder({ user: userA, confirmationId: exactPreview.confirmationId }, deps);
    assert.equal(exactOrder.total, 2000);

    // Rs 2000.01 -> requires confirmHighValue: true.
    await addToCart({ user: userA, dishId: 'D0101', quantity: 1 }, deps);
    const overPreview = await previewOrder({ user: userA }, deps);
    assert.equal(overPreview.requiresHighValueApproval, true);

    await assert.rejects(
      () => placeOrder({ user: userA, confirmationId: overPreview.confirmationId }, deps),
      (err) => err.code === 'HIGH_VALUE_CONFIRMATION_REQUIRED' && err.statusCode === 400,
    );

    const approvedOrder = await placeOrder(
      { user: userA, confirmationId: overPreview.confirmationId, confirmHighValue: true },
      deps,
    );
    assert.equal(approvedOrder.total, 2000.01);
    assert.ok(approvedOrder.highValueApprovedAt);
  });

  test('cancelOrder allowed only in PLACED/ACCEPTED and enforces ownership isolation', async () => {
    const { userA, userB, deps } = makeFixture();
    const placedAt = new Date('2026-12-22T12:00:00Z');
    const schedule = { PLACED: 0, ACCEPTED: 20, PREPARING: 50, OUT_FOR_DELIVERY: 90, DELIVERED: 140 };

    // Order 1: cancel at t=25s (ACCEPTED) succeeds.
    await addToCart({ user: userA, dishId: 'D0001', quantity: 1 }, deps);
    const p1 = await previewOrder({ user: userA }, { ...deps, now: placedAt });
    const o1 = await placeOrder({ user: userA, confirmationId: p1.confirmationId }, { ...deps, now: placedAt, schedule });

    await assert.rejects(
      () => trackOrder({ user: userB, orderId: o1.id }, { ...deps, now: placedAt, schedule }),
      (err) => err.code === 'ORDER_NOT_FOUND' && err.statusCode === 404,
    );
    await assert.rejects(
      () => cancelOrder({ user: userB, orderId: o1.id }, { ...deps, now: placedAt, schedule }),
      (err) => err.code === 'ORDER_NOT_FOUND' && err.statusCode === 404,
    );

    const cancelled = await cancelOrder(
      { user: userA, orderId: o1.id },
      { ...deps, now: new Date(placedAt.getTime() + 25_000), schedule },
    );
    assert.equal(cancelled.status, 'CANCELLED');

    await assert.rejects(
      () => cancelOrder({ user: userA, orderId: o1.id }, { ...deps, now: new Date(placedAt.getTime() + 26_000), schedule }),
      (err) => err.code === 'ORDER_ALREADY_CANCELLED',
    );

    // Order 2: skip trackOrder and try cancelling at t=55s (PREPARING) -> blocked!
    await addToCart({ user: userA, dishId: 'D0001', quantity: 1 }, deps);
    const p2 = await previewOrder({ user: userA }, { ...deps, now: placedAt });
    const o2 = await placeOrder({ user: userA, confirmationId: p2.confirmationId }, { ...deps, now: placedAt, schedule });

    await assert.rejects(
      () =>
        cancelOrder(
          { user: userA, orderId: o2.id },
          { ...deps, now: new Date(placedAt.getTime() + 55_000), schedule },
        ),
      (err) => err.code === 'ORDER_NOT_CANCELLABLE' && err.statusCode === 409,
    );
  });
});
