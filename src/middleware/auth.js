import { resolveAuthenticatedUser } from '../services/auth.js';
import { AppError } from './error.js';

/**
 * Create an Express authentication middleware using `resolveAuthenticatedUser`
 * with optional dependency injection for tests.
 *
 * Strictly delegates auth dispatch (eval JWT vs Clerk Core 3 session token) to
 * `resolveAuthenticatedUser`, with zero fallback between auth modes.
 *
 * @param {{ resolveAuthenticatedUser?: typeof resolveAuthenticatedUser, prisma?: unknown }} [deps]
 * @returns {import('express').RequestHandler}
 */
export function createRequireAuth(deps = {}) {
  const resolver = deps.resolveAuthenticatedUser ?? resolveAuthenticatedUser;

  return async function requireAuth(req, _res, next) {
    try {
      const resolved = await resolver(req, deps);
      if (!resolved?.userId || !resolved?.user) {
        return next(new AppError(401, 'UNAUTHORIZED', 'Authentication required.'));
      }

      req.auth = {
        userId: resolved.userId,
        authType: resolved.authType,
        user: resolved.user,
        rawToken: resolved.rawToken,
        ...(resolved.clerkSessionId ? { clerkSessionId: resolved.clerkSessionId } : {}),
      };
      return next();
    } catch (error) {
      if (error instanceof AppError) {
        return next(error);
      }
      const status = Number(error?.statusCode ?? error?.status);
      const statusCode = status >= 400 && status < 500 ? status : 401;
      const code =
        typeof error?.code === 'string' && error.code.length > 0
          ? error.code
          : 'UNAUTHORIZED';
      const message =
        error instanceof Error && error.message
          ? error.message
          : 'Invalid or missing bearer token.';
      return next(new AppError(statusCode, code, message));
    }
  };
}

/**
 * Default authentication middleware attaching `req.auth`.
 */
export const requireAuth = createRequireAuth();

export default requireAuth;
