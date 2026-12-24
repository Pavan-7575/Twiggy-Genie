import { getPrisma } from '../db/client.js';
import { verifyEvalToken as defaultVerifyEvalToken } from './evaluation-auth.js';
import {
  findOrCreateClerkUser as defaultFindOrCreateClerkUser,
  verifyClerkRequest as defaultVerifyClerkRequest,
} from './clerk-profile.js';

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
 * Extract raw bearer token from Express `req.headers.authorization` or Web
 * `Request.headers.get('authorization')`.
 *
 * @param {any} req
 * @returns {string}
 */
function extractBearerToken(req) {
  const header =
    typeof req?.headers?.get === 'function'
      ? req.headers.get('authorization')
      : req?.headers?.authorization ?? req?.headers?.Authorization;

  if (typeof header !== 'string') {
    throw createAuthError(
      401,
      'MISSING_TOKEN',
      'Missing Authorization Bearer token.',
    );
  }

  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match) {
    throw createAuthError(
      401,
      'INVALID_AUTH_HEADER',
      'Authorization header must use the format "Bearer <token>".',
    );
  }

  return match[1];
}

/**
 * Decode a base64url JSON segment strictly for routing between eval and Clerk
 * verification paths. NEVER trust the returned claims for identity or auth!
 *
 * @param {string} segment
 * @returns {Record<string, unknown>}
 */
function decodeJwtSegmentUnverified(segment) {
  if (typeof segment !== 'string' || !/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw createAuthError(401, 'MALFORMED_TOKEN', 'JWT segment is not valid base64url.');
  }
  try {
    const json = Buffer.from(segment, 'base64url').toString('utf8');
    const parsed = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('JWT segment is not a JSON object');
    }
    return parsed;
  } catch {
    throw createAuthError(401, 'MALFORMED_TOKEN', 'JWT segment could not be decoded.');
  }
}

/**
 * Determine whether an unverified JWT declares itself as an evaluation token
 * in either its payload (`typ === 'eval'`) or header (`typ === 'eval'`).
 *
 * Checking both ensures tampered hybrid tokens (e.g. header `typ: 'eval'` with
 * payload `typ: 'JWT'`) route strictly to `verifyEvalToken`, which rejects
 * them with zero fallback to Clerk.
 *
 * @param {string} token
 * @returns {boolean}
 */
function isDeclaredEvalToken(token) {
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
    throw createAuthError(401, 'MALFORMED_TOKEN', 'Bearer token is not a valid JWT.');
  }
  const header = decodeJwtSegmentUnverified(parts[0]);
  const payload = decodeJwtSegmentUnverified(parts[1]);
  return payload.typ === 'eval' || header.typ === 'eval';
}

/**
 * Authenticate an incoming HTTP/MCP request and load the fresh user profile
 * from the database.
 *
 * Dispatches STRICTLY on unverified `typ === 'eval'`:
 * - Eval path -> `verifyEvalToken` ONLY (rejects on error; zero Clerk fallback)
 * - Clerk path -> `verifyClerkRequest` ONLY (rejects on error; zero eval fallback)
 *
 * @param {any} req
 * @param {{
 *   prisma?: any,
 *   verifyEvalToken?: typeof defaultVerifyEvalToken,
 *   verifyClerkRequest?: typeof defaultVerifyClerkRequest,
 *   findOrCreateClerkUser?: typeof defaultFindOrCreateClerkUser,
 *   evalTokenOptions?: Parameters<typeof defaultVerifyEvalToken>[1],
 *   clerkDeps?: Parameters<typeof defaultVerifyClerkRequest>[1]
 * }} [deps]
 * @returns {Promise<{
 *   userId: string,
 *   authType: 'clerk' | 'evaluation',
 *   user: Record<string, any>,
 *   rawToken: string
 * }>}
 */
export async function resolveAuthenticatedUser(req, deps = {}) {
  const rawToken = extractBearerToken(req);
  const declaredEval = isDeclaredEvalToken(rawToken);

  if (declaredEval) {
    const verifyEval = deps.verifyEvalToken ?? defaultVerifyEvalToken;
    const claims = await verifyEval(rawToken, deps.evalTokenOptions);

    const prisma = deps.prisma ?? getPrisma();
    const user = await prisma.user.findUnique({
      where: { id: claims.userId },
    });

    if (!user) {
      throw createAuthError(
        401,
        'EVAL_USER_NOT_FOUND',
        'Evaluation user profile no longer exists.',
      );
    }
    if (!user.isEvalUser) {
      throw createAuthError(
        403,
        'IDENTITY_TYPE_MISMATCH',
        'Evaluation tokens cannot access non-evaluation user accounts.',
      );
    }

    return {
      userId: user.id,
      authType: 'evaluation',
      user,
      rawToken,
    };
  }

  const verifyClerk = deps.verifyClerkRequest ?? defaultVerifyClerkRequest;
  const findOrCreate = deps.findOrCreateClerkUser ?? defaultFindOrCreateClerkUser;
  const identity = await verifyClerk(req, deps.clerkDeps);
  const user = await findOrCreate(identity, { prisma: deps.prisma });

  if (!user || user.isEvalUser) {
    throw createAuthError(
      403,
      'IDENTITY_TYPE_MISMATCH',
      'Clerk tokens cannot access evaluation user accounts.',
    );
  }

  return {
    userId: user.id,
    authType: 'clerk',
    user,
    rawToken,
    ...(identity.sessionId ? { clerkSessionId: identity.sessionId } : {}),
  };
}
