import rateLimit from 'express-rate-limit';

/**
 * Standard JSON 429 response matching API error envelope.
 * @param {string} message
 */
function buildRateLimitMessage(message) {
  return {
    error: {
      code: 'RATE_LIMITED',
      message,
    },
  };
}

/**
 * Create rate-limit middleware instances configured generously so challenge
 * evaluators (sequential intent suites + parallel concurrency tests) are not
 * falsely throttled.
 *
 * @param {{
 *   windowMs?: number,
 *   apiMax?: number,
 *   evalMax?: number,
 *   mcpMax?: number,
 *   chatMax?: number,
 * }} [overrides]
 */
export function createRateLimiters(overrides = {}) {
  const windowMs = overrides.windowMs ?? 60 * 1000;
  const skip = () => process.env.NODE_ENV === 'test';

  const baseOptions = {
    windowMs,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip,
  };

  return {
    apiRateLimiter: rateLimit({
      ...baseOptions,
      max: overrides.apiMax ?? 600,
      message: buildRateLimitMessage('Too many API requests; please retry shortly.'),
    }),
    evalTokenRateLimiter: rateLimit({
      ...baseOptions,
      max: overrides.evalMax ?? 120,
      message: buildRateLimitMessage('Too many evaluation token requests; please retry shortly.'),
    }),
    mcpRateLimiter: rateLimit({
      ...baseOptions,
      max: overrides.mcpMax ?? 600,
      message: buildRateLimitMessage('Too many MCP requests; please retry shortly.'),
    }),
    chatRateLimiter: rateLimit({
      ...baseOptions,
      max: overrides.chatMax ?? 120,
      message: buildRateLimitMessage('Too many chat requests; please retry shortly.'),
    }),
  };
}

const defaultLimiters = createRateLimiters();

export const apiRateLimiter = defaultLimiters.apiRateLimiter;
export const evalTokenRateLimiter = defaultLimiters.evalTokenRateLimiter;
export const mcpRateLimiter = defaultLimiters.mcpRateLimiter;
export const chatRateLimiter = defaultLimiters.chatRateLimiter;
