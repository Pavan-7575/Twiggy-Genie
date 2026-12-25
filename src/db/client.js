import { neonConfig } from '@neondatabase/serverless';
import { PrismaNeon } from '@prisma/adapter-neon';
import { PrismaClient } from '@prisma/client';
import ws from 'ws';
import { requireEnv } from '../config/env.js';

/** @type {import('@prisma/client').PrismaClient | null} */
let prismaInstance = null;

/**
 * Shared interactive transaction timeouts generous enough for remote Neon WAN
 * latency and brief scale-to-zero jitter.
 */
export const TX_OPTIONS = Object.freeze({
  maxWait: 10_000,
  timeout: 20_000,
});

/**
 * Return a lazily initialized Prisma 7 singleton backed by `@prisma/adapter-neon`
 * over `@neondatabase/serverless` WebSockets (`ws`).
 *
 * Note: In Prisma 7 / `@prisma/adapter-neon` v7.x, `PrismaNeon` accepts a
 * `PoolConfig` object (`{ connectionString }`) directly rather than a
 * pre-constructed `Pool` instance.
 *
 * @returns {import('@prisma/client').PrismaClient}
 */
export function getPrisma() {
  if (prismaInstance) {
    return prismaInstance;
  }

  const connectionString = requireEnv(
    'DATABASE_URL',
    'pooled Neon PostgreSQL connection string for PrismaNeon',
  );

  if (typeof globalThis.WebSocket === 'undefined') {
    neonConfig.webSocketConstructor = ws;
  }
  const adapter = new PrismaNeon({ connectionString });
  prismaInstance = new PrismaClient({ adapter });
  return prismaInstance;
}

/**
 * Cleanly disconnect Prisma and release underlying Neon adapter connections.
 * @returns {Promise<void>}
 */
export async function disconnectPrisma() {
  const client = prismaInstance;
  prismaInstance = null;

  if (client) {
    await client.$disconnect();
  }
}

/**
 * Lightweight readiness probe for `GET /ready`.
 * Accepts an optional injected Prisma-like client for unit testing.
 *
 * @param {{ prisma?: { $queryRaw?: Function } }} [deps]
 * @returns {Promise<{ ready: boolean, error?: string }>}
 */
export async function checkDatabaseReady(deps = {}) {
  try {
    const client = deps.prisma ?? getPrisma();
    await client.$queryRaw`SELECT 1`;
    return { ready: true };
  } catch (error) {
    return {
      ready: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
