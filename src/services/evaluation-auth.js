import { randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { config } from '../config/env.js';
import { getCityCentroid } from '../config/cities.js';
import { getPrisma } from '../db/client.js';
import { normalizeAllergens, normalizeDiet } from './guardrails.js';

const EVAL_TOKEN_TYP = 'eval';
const EVAL_TOKEN_ALG = 'HS256';
const MIN_SECRET_LENGTH = 32;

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
 * Encode and validate the HS256 signing key for isolated evaluation tokens.
 * @param {string} [secretOverride]
 * @returns {Uint8Array}
 */
function getSigningKey(secretOverride) {
  const secret = (secretOverride ?? config.evalTokenSecret ?? '').trim();
  if (!secret || /^REPLACE_WITH/i.test(secret)) {
    throw createAuthError(
      500,
      'EVAL_SECRET_MISSING',
      'EVAL_TOKEN_SECRET is not configured on the server.',
    );
  }
  if (secret.length < MIN_SECRET_LENGTH) {
    throw createAuthError(
      500,
      'EVAL_SECRET_WEAK',
      `EVAL_TOKEN_SECRET must be at least ${MIN_SECRET_LENGTH} characters long.`,
    );
  }
  return new TextEncoder().encode(secret);
}

/**
 * Issue a signed HS256 JWT strictly scoped to an isolated evaluation user.
 * Sets `typ: 'eval'` in both protected header and payload, plus `iss`, `aud`,
 * `sub`, `jti`, `iat`, and `exp`.
 *
 * @param {string} userId
 * @param {{
 *   secret?: string,
 *   ttlSeconds?: number,
 *   issuer?: string,
 *   audience?: string,
 *   jti?: string
 * }} [options]
 * @returns {Promise<string>}
 */
export async function issueEvalToken(userId, options = {}) {
  if (typeof userId !== 'string' || userId.trim() === '') {
    throw createAuthError(400, 'INVALID_USER_ID', 'userId must be a non-empty string.');
  }

  const key = getSigningKey(options.secret);
  const ttlSeconds = options.ttlSeconds ?? config.evalTokenTtlSeconds;
  const issuer = options.issuer ?? config.evalTokenIssuer;
  const audience = options.audience ?? config.evalTokenAudience;
  const jti = options.jti ?? randomUUID();

  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw createAuthError(400, 'INVALID_TTL', 'ttlSeconds must be a positive integer.');
  }

  const nowSeconds = Math.floor(Date.now() / 1000);

  return new SignJWT({ typ: EVAL_TOKEN_TYP })
    .setProtectedHeader({ alg: EVAL_TOKEN_ALG, typ: EVAL_TOKEN_TYP })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(userId.trim())
    .setJti(jti)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(nowSeconds + ttlSeconds)
    .sign(key);
}

/**
 * Strictly verify an HS256 evaluation token. Rejects missing/wrong `typ`,
 * `aud`, `iss`, `alg`, `sub`, `jti`, or expired/invalid signatures.
 *
 * @param {string} token
 * @param {{
 *   secret?: string,
 *   issuer?: string,
 *   audience?: string
 * }} [options]
 * @returns {Promise<{ userId: string, jti: string, authType: 'evaluation' }>}
 */
export async function verifyEvalToken(token, options = {}) {
  if (typeof token !== 'string' || token.trim() === '') {
    throw createAuthError(401, 'INVALID_EVAL_TOKEN', 'Evaluation token is missing.');
  }

  const key = getSigningKey(options.secret);
  const issuer = options.issuer ?? config.evalTokenIssuer;
  const audience = options.audience ?? config.evalTokenAudience;

  let verified;
  try {
    verified = await jwtVerify(token, key, {
      algorithms: [EVAL_TOKEN_ALG],
      issuer,
      audience,
    });
  } catch (error) {
    throw createAuthError(
      401,
      'INVALID_EVAL_TOKEN',
      error instanceof Error
        ? `Invalid evaluation token: ${error.message}`
        : 'Invalid evaluation token.',
    );
  }

  const { payload, protectedHeader } = verified;

  if (protectedHeader.alg !== EVAL_TOKEN_ALG) {
    throw createAuthError(401, 'INVALID_EVAL_TOKEN', 'Unexpected JWT algorithm.');
  }
  if (payload.typ !== EVAL_TOKEN_TYP) {
    throw createAuthError(401, 'INVALID_EVAL_TOKEN', 'Token payload typ must be "eval".');
  }
  if (protectedHeader.typ !== EVAL_TOKEN_TYP) {
    throw createAuthError(401, 'INVALID_EVAL_TOKEN', 'Token header typ must be "eval".');
  }
  if (typeof payload.sub !== 'string' || payload.sub.trim() === '') {
    throw createAuthError(401, 'INVALID_EVAL_TOKEN', 'Token is missing valid sub claim.');
  }
  if (typeof payload.jti !== 'string' || payload.jti.trim() === '') {
    throw createAuthError(401, 'INVALID_EVAL_TOKEN', 'Token is missing valid jti claim.');
  }
  if (typeof payload.exp !== 'number') {
    throw createAuthError(401, 'INVALID_EVAL_TOKEN', 'Token is missing exp claim.');
  }

  return {
    userId: payload.sub,
    jti: payload.jti,
    authType: 'evaluation',
  };
}

/**
 * Create a brand-new isolated evaluation user + empty cart in Neon (never
 * routes through Clerk, never reuses existing users) and issue an eval token.
 *
 * @param {{
 *   diet: string,
 *   allergens?: string[],
 *   city: string,
 *   budget?: number | null
 * }} profileInput
 * @param {{
 *   prisma?: { user: { create: Function } },
 *   createUser?: (data: Record<string, any>) => Promise<{ id: string }>,
 *   tokenOptions?: Parameters<typeof issueEvalToken>[1]
 * }} [deps]
 * @returns {Promise<{ token: string, userId: string }>}
 */
export async function createEvalUserAndToken(profileInput, deps = {}) {
  if (!profileInput || typeof profileInput !== 'object') {
    throw createAuthError(400, 'INVALID_PROFILE', 'Profile input object is required.');
  }

  let diet;
  try {
    diet = normalizeDiet(profileInput.diet);
  } catch (error) {
    throw createAuthError(
      400,
      'INVALID_DIET',
      error instanceof Error ? error.message : 'Invalid diet.',
    );
  }

  let allergens;
  try {
    allergens = normalizeAllergens(profileInput.allergens ?? []);
  } catch (error) {
    throw createAuthError(
      400,
      'INVALID_ALLERGENS',
      error instanceof Error ? error.message : 'Invalid allergens list.',
    );
  }

  const rawCity = typeof profileInput.city === 'string' ? profileInput.city.trim() : '';
  if (!rawCity) {
    throw createAuthError(400, 'INVALID_CITY', 'city must be a non-empty string.');
  }
  const canonicalCity = getCityCentroid(rawCity)?.label ?? rawCity;

  let defaultBudget = null;
  if (profileInput.budget !== undefined && profileInput.budget !== null) {
    const budgetNum = Number(profileInput.budget);
    if (!Number.isFinite(budgetNum) || budgetNum < 0) {
      throw createAuthError(
        400,
        'INVALID_BUDGET',
        'budget must be a non-negative finite number.',
      );
    }
    defaultBudget = Number(budgetNum.toFixed(2));
  }

  const userData = {
    isEvalUser: true,
    clerkUserId: null,
    email: null,
    city: canonicalCity,
    address: null,
    latitude: null,
    longitude: null,
    diet,
    allergens,
    defaultBudget,
  };

  let createdUser;
  if (typeof deps.createUser === 'function') {
    createdUser = await deps.createUser(userData);
  } else {
    const prisma = deps.prisma ?? getPrisma();
    createdUser = await prisma.user.create({
      data: {
        ...userData,
        cart: {
          create: {},
        },
      },
      select: { id: true },
    });
  }

  if (!createdUser?.id) {
    throw createAuthError(500, 'USER_CREATE_FAILED', 'Failed to create isolated evaluation user.');
  }

  const token = await issueEvalToken(createdUser.id, deps.tokenOptions);
  return { token, userId: createdUser.id };
}
