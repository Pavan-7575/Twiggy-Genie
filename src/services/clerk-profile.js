import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { clerkClient as defaultClerkClient } from '@clerk/express';
import { config } from '../config/env.js';
import { getPrisma } from '../db/client.js';

export const INTERNAL_CLERK_REFRESH_HEADER = 'x-internal-clerk-refresh';

function getInternalRefreshSecret() {
  return config.clerkSecretKey || '';
}

/**
 * Sign a backend-refreshed Clerk session token so our own internal /mcp calls
 * can prove the token came from `clerkClient.sessions.getToken()` (which omits
 * browser `azp`), while keeping `authorizedParties` strict for all external requests.
 * @param {string} token
 * @returns {string | null}
 */
export function signInternalClerkToken(token) {
  const secret = getInternalRefreshSecret();
  if (!secret || typeof token !== 'string' || !token) return null;
  const digest = createHash('sha256').update(token).digest('hex');
  return createHmac('sha256', secret).update(`clerk-refresh:${digest}`).digest('hex');
}

/**
 * Verify `x-internal-clerk-refresh` against the exact Bearer token using constant-time comparison.
 * @param {string} token
 * @param {string | null | undefined} signature
 * @returns {boolean}
 */
export function isValidInternalClerkRefresh(token, signature) {
  if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/i.test(signature) || typeof token !== 'string' || !token) {
    return false;
  }
  const expected = signInternalClerkToken(token);
  if (!expected) return false;
  const expectedBuf = Buffer.from(expected, 'hex');
  const providedBuf = Buffer.from(signature, 'hex');
  if (expectedBuf.length !== providedBuf.length) return false;
  return timingSafeEqual(expectedBuf, providedBuf);
}

const DEFAULT_CLERK_CITY = 'Bengaluru';
const DEFAULT_CLERK_DIET = 'veg';

/**
 * Create an Error carrying HTTP `statusCode` and machine-readable `code`.
 * @param {number} statusCode
 * @param {string} code
 * @param {string} message
 * @returns {Error & { statusCode: number, code: string }}
 */
function createAuthError(statusCode, code, message) {
  const error = /** @type {Error & { statusCode: number, code: string }} */ (
    new Error(message)
  );
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

/**
 * Extract primary email from a Clerk session claim set or user record if present.
 * @param {Record<string, any> | null | undefined} claims
 * @param {Record<string, any> | null | undefined} clerkUser
 * @returns {string | null}
 */
function extractEmail(claims, clerkUser) {
  if (typeof claims?.email === 'string' && claims.email.trim()) {
    return claims.email.trim().toLowerCase();
  }
  if (Array.isArray(clerkUser?.emailAddresses) && clerkUser.emailAddresses.length > 0) {
    const primaryId = clerkUser.primaryEmailAddressId;
    const primary = clerkUser.emailAddresses.find((entry) => entry.id === primaryId);
    const chosen = primary ?? clerkUser.emailAddresses[0];
    if (typeof chosen?.emailAddress === 'string' && chosen.emailAddress.trim()) {
      return chosen.emailAddress.trim().toLowerCase();
    }
  }
  return null;
}

/**
 * Convert an Express `IncomingMessage` (relative `req.url` and plain `req.headers`
 * object) into a standard Fetch `Request` compatible with `@clerk/backend`'s
 * `ClerkRequest` constructor inside `clerkClient.authenticateRequest`.
 * Leaves standard Fetch `Request` instances untouched.
 *
 * @param {import('express').Request | Request | Record<string, any>} req
 * @returns {Request}
 */
export function toFetchRequest(req) {
  if (
    req instanceof Request ||
    (typeof req?.headers?.get === 'function' &&
      typeof req?.url === 'string' &&
      /^https?:\/\//i.test(req.url))
  ) {
    return /** @type {Request} */ (req);
  }

  const headers = new Headers();
  const rawHeaders = req?.headers ?? {};
  if (typeof rawHeaders.forEach === 'function' && typeof rawHeaders.get === 'function') {
    rawHeaders.forEach((value, key) => {
      if (value !== undefined && value !== null) {
        headers.append(key, String(value));
      }
    });
  } else {
    for (const [key, value] of Object.entries(rawHeaders)) {
      if (Array.isArray(value)) {
        for (const entry of value) {
          if (entry !== undefined && entry !== null) {
            headers.append(key, String(entry));
          }
        }
      } else if (value !== undefined && value !== null) {
        headers.set(key, String(value));
      }
    }
  }

  const forwardedProto = headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const protocol =
    forwardedProto ||
    req?.protocol ||
    (req?.socket?.encrypted || req?.connection?.encrypted ? 'https' : 'http');

  const forwardedHost = headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const host = forwardedHost || headers.get('host') || 'localhost';

  const rawPath = req?.originalUrl || req?.url || '/';
  const absoluteUrl = /^https?:\/\//i.test(rawPath)
    ? new URL(rawPath)
    : new URL(rawPath, `${protocol}://${host}`);

  return new Request(absoluteUrl, {
    method: typeof req?.method === 'string' && req.method ? req.method : 'GET',
    headers,
  });
}

/**
 * Verify a Clerk Core 3 session token directly via
 * `clerkClient.authenticateRequest(fetchReq, { authorizedParties })` without
 * relying on global `clerkMiddleware()` (so `/mcp` and eval tokens never
 * conflict).
 *
 * @param {import('express').Request | Request} req
 * @param {{
 *   clerkClient?: typeof defaultClerkClient,
 *   authorizedParties?: string[],
 *   fetchUserEmail?: boolean
 * }} [deps]
 * @returns {Promise<{ clerkUserId: string, email: string | null }>}
 */
export async function verifyClerkRequest(req, deps = {}) {
  const client = deps.clerkClient ?? defaultClerkClient;
  const authorizedParties = deps.authorizedParties ?? config.clerkAuthorizedParties;

  const allowInternalRefresh = Boolean(deps.allowInternalRefresh);
  let requestState;
  try {
    const fetchRequest = toFetchRequest(req);
    const authHeader = fetchRequest.headers.get('authorization') || '';
    const bearerMatch = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
    const bearerToken = bearerMatch ? bearerMatch[1] : '';
    const internalSig = fetchRequest.headers.get(INTERNAL_CLERK_REFRESH_HEADER);
    const isBackendRefreshed =
      allowInternalRefresh && isValidInternalClerkRefresh(bearerToken, internalSig);

    // Always verify Clerk RS256 signature & session validity; only skip browser
    // `azp` check on /mcp for tokens freshly minted by our own backend via
    // `clerkClient.sessions.getToken()` (which omits browser `azp`).
    requestState = await client.authenticateRequest(
      fetchRequest,
      isBackendRefreshed ? {} : { authorizedParties },
    );
  } catch (error) {
    throw createAuthError(
      401,
      'CLERK_AUTH_FAILED',
      error instanceof Error
        ? `Clerk authentication failed: ${error.message}`
        : 'Clerk authentication failed.',
    );
  }

  if (!requestState?.isSignedIn) {
    const reason = requestState?.reason ? ` (${requestState.reason})` : '';
    throw createAuthError(
      401,
      'CLERK_UNAUTHORIZED',
      `Clerk session token is invalid or unauthorized${reason}.`,
    );
  }

  const auth = typeof requestState.toAuth === 'function' ? requestState.toAuth() : null;
  const clerkUserId = auth?.userId;
  if (typeof clerkUserId !== 'string' || clerkUserId.trim() === '') {
    throw createAuthError(
      401,
      'CLERK_UNAUTHORIZED',
      'Authenticated Clerk request is missing userId.',
    );
  }

  let email = extractEmail(auth?.sessionClaims, null);
  const shouldFetchEmail = deps.fetchUserEmail ?? false;
  if (!email && shouldFetchEmail && typeof client.users?.getUser === 'function') {
    try {
      const clerkUser = await client.users.getUser(clerkUserId);
      email = extractEmail(auth?.sessionClaims, clerkUser);
    } catch {
      email = null;
    }
  }

  const sessionId =
    typeof auth?.sessionId === 'string' && auth.sessionId.trim() ? auth.sessionId.trim() : null;

  return {
    clerkUserId,
    email,
    ...(sessionId ? { sessionId } : {}),
  };
}

/**
 * Find or create the internal Neon `User` row (plus empty `Cart`) linked to a
 * verified Clerk user ID. Never links to an eval user row.
 *
 * @param {{ clerkUserId: string, email?: string | null }} identity
 * @param {{ prisma?: any }} [deps]
 * @returns {Promise<Record<string, any>>}
 */
export async function findOrCreateClerkUser({ clerkUserId, email = null }, deps = {}) {
  if (typeof clerkUserId !== 'string' || clerkUserId.trim() === '') {
    throw createAuthError(400, 'INVALID_CLERK_USER_ID', 'clerkUserId is required.');
  }

  const prisma = deps.prisma ?? getPrisma();
  const normalizedEmail =
    typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : null;

  const existing = await prisma.user.findUnique({
    where: { clerkUserId },
  });

  if (existing) {
    if (existing.isEvalUser) {
      throw createAuthError(
        403,
        'IDENTITY_TYPE_MISMATCH',
        'Clerk identity cannot bind to an evaluation user record.',
      );
    }
    if (normalizedEmail && !existing.email) {
      try {
        return await prisma.user.update({
          where: { id: existing.id },
          data: { email: normalizedEmail },
        });
      } catch (error) {
        if (error?.code === 'P2002') {
          return existing;
        }
        throw error;
      }
    }
    return existing;
  }

  try {
    return await prisma.user.create({
      data: {
        clerkUserId,
        email: normalizedEmail,
        isEvalUser: false,
        city: DEFAULT_CLERK_CITY,
        address: null,
        latitude: null,
        longitude: null,
        diet: DEFAULT_CLERK_DIET,
        allergens: [],
        defaultBudget: null,
        cart: {
          create: {},
        },
      },
    });
  } catch (error) {
    // Handle concurrent first-login creation races cleanly.
    if (error?.code === 'P2002') {
      const refetched = await prisma.user.findUnique({
        where: { clerkUserId },
      });
      if (refetched && !refetched.isEvalUser) {
        return refetched;
      }
    }
    throw error;
  }
}
