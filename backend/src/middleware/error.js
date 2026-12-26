import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';

/**
 * Typed operational error mapped cleanly to HTTP status codes and JSON error
 * responses without leaking internal stack traces or secrets.
 */
export class AppError extends Error {
  /**
   * @param {number} statusCode
   * @param {string} code
   * @param {string} message
   * @param {unknown} [details]
   */
  constructor(statusCode, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = true;
    Error.captureStackTrace?.(this, AppError);
  }
}

/**
 * Wrap an async Express route handler so rejections flow into `errorHandler`.
 * @param {(req: import('express').Request, res: import('express').Response, next: import('express').NextFunction) => Promise<unknown>} fn
 * @returns {import('express').RequestHandler}
 */
export function asyncHandler(fn) {
  return function wrappedHandler(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/**
 * Format Zod validation issues into a compact, non-sensitive array.
 * @param {Array<{ path?: Array<string | number>, message?: string, code?: string }>} issues
 */
function formatZodIssues(issues) {
  return issues.map((issue) => ({
    path: Array.isArray(issue.path) ? issue.path.join('.') : '',
    message: issue.message || 'Invalid value',
    code: issue.code || 'invalid',
  }));
}

/**
 * Scrub obvious bearer tokens, API keys, JWTs, and DB URLs from error strings.
 * @param {unknown} value
 * @returns {string}
 */
export function sanitizeMessage(value) {
  const raw = typeof value === 'string' ? value : String(value ?? '');
  return raw
    .replace(/Bearer(?:\s+|%20)+[A-Za-z0-9._\-~+/=]+/gi, 'Bearer [REDACTED]')
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[REDACTED_JWT]')
    .replace(/gsk_[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/sk_(?:test|live)_[A-Za-z0-9_-]+/g, '[REDACTED]');
}

/**
 * Express central error-handling middleware. Never leaks stack traces or
 * secrets in production responses.
 *
 * @type {import('express').ErrorRequestHandler}
 */
export function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  const isProduction = config.isProduction;

  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    });
  }

  if (err?.name === 'ZodError' && Array.isArray(err.issues)) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed.',
        details: formatZodIssues(err.issues),
      },
    });
  }

  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
    return res.status(400).json({
      error: {
        code: 'INVALID_JSON',
        message: 'Request body contains malformed JSON.',
      },
    });
  }

  if (err?.code === 'P2002') {
    return res.status(409).json({
      error: {
        code: 'CONFLICT',
        message: 'A conflicting record already exists.',
      },
    });
  }

  if (err?.code === 'P2025') {
    return res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'Requested record was not found.',
      },
    });
  }

  const statusCandidate = Number(err?.statusCode ?? err?.status);
  if (Number.isInteger(statusCandidate) && statusCandidate >= 400 && statusCandidate < 500) {
    return res.status(statusCandidate).json({
      error: {
        code: typeof err?.code === 'string' ? err.code : 'REQUEST_ERROR',
        message: sanitizeMessage(err?.message || 'Request failed.'),
      },
    });
  }

  logger.error(
    {
      errName: err?.name || 'Error',
      errCode: err?.code,
      errMessage: sanitizeMessage(err?.message),
      method: req?.method,
      path: req?.path,
      ...(!isProduction && err?.stack ? { stack: sanitizeMessage(err.stack) } : {}),
    },
    'Unhandled request error',
  );

  return res.status(500).json({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: isProduction
        ? 'An unexpected server error occurred.'
        : sanitizeMessage(err?.message || 'An unexpected server error occurred.'),
    },
  });
}

export default errorHandler;
