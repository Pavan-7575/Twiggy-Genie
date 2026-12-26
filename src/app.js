import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import { config } from './config/env.js';
import { mountMcpEndpoint } from './mcp/server.js';
import { errorHandler } from './middleware/error.js';
import { createRateLimiters } from './middleware/rate-limit.js';
import { createChatRouter } from './routes/chat.js';
import { createCommerceRouter } from './routes/commerce.js';
import { createEvalRouter } from './routes/eval.js';
import { createHealthRouter } from './routes/health.js';
import { createOrdersRouter } from './routes/orders.js';
import { createPreferencesRouter } from './routes/preferences.js';
import { createProfileRouter } from './routes/profile.js';
import { createSuggestionsRouter } from './routes/suggestions.js';
import { logger } from './utils/logger.js';

/**
 * Construct and wire the Twiggy Genie Express application.
 *
 * Security notes:
 * - Never mounts Clerk middleware globally so `/api/eval/token` and `/mcp`
 *   handle isolated eval tokens and Clerk Core 3 session tokens strictly per route.
 * - `GET /health` executes zero DB queries.
 * - `/mcp` runs stateless Streamable HTTP (`sessionIdGenerator: undefined`).
 *
 * @param {Record<string, any>} [deps]
 * @returns {import('express').Express}
 */
export function createApp(deps = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  const corsOrigins = deps.corsOrigins ?? config.corsOrigins;
  const limiters = deps.rateLimiters ?? createRateLimiters(deps.rateLimitOverrides);
  const appLogger = deps.logger ?? logger;

  // Security headers (CSP disabled for API/SSE server; frontend serves its own origin)
  app.use(helmet({ contentSecurityPolicy: false }));

  // CORS allowing frontend origin(s), auth bearer tokens, and SSE reconnect header
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        if (corsOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Authorization', 'Content-Type', 'Last-Event-ID', 'Idempotency-Key'],
      exposedHeaders: ['Last-Event-ID'],
    })
  );

  // Bounded JSON parsing
  app.use(express.json({ limit: '1mb' }));

  // Structured HTTP request logging with header redaction
  app.use(
    pinoHttp({
      logger: appLogger,
      autoLogging: {
        ignore: (req) => req.url === '/health',
      },
    })
  );

  // Public health & readiness probes (GET /health performs ZERO DB queries)
  app.use(createHealthRouter({ ...deps, readyRateLimiter: limiters.apiRateLimiter }));

  // Public isolated evaluation token issuer (generous rate limit, zero Clerk middleware)
  app.use('/api/eval/token', limiters.evalTokenRateLimiter);
  app.use(createEvalRouter(deps));

  // General API rate limiting for authenticated REST routes
  app.use(
    [
      '/api/profile',
      '/api/restaurants',
      '/api/cart',
      '/api/orders',
      '/api/preferences',
      '/api/suggestions',
    ],
    limiters.apiRateLimiter
  );

  // Authenticated REST routes
  app.use(createProfileRouter(deps));
  app.use(createCommerceRouter(deps));
  app.use(createOrdersRouter(deps));
  app.use(createPreferencesRouter(deps));
  app.use(createSuggestionsRouter(deps));

  // Conversational AI chat SSE & history
  app.use(
    '/api/chat',
    createChatRouter({
      ...deps,
      apiRateLimiter: deps.apiRateLimiter ?? limiters.apiRateLimiter,
      chatRateLimiter: deps.chatRateLimiter ?? limiters.chatRateLimiter,
    })
  );

  // Stateless Streamable HTTP MCP endpoint (8 tools, zero global Clerk middleware)
  mountMcpEndpoint(app, {
    ...deps,
    mcpRateLimiter: deps.mcpRateLimiter ?? limiters.mcpRateLimiter,
  });

  // 404 JSON fallback
  app.use((req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: `Route ${req.method} ${req.path} not found.`,
      },
    });
  });

  // Central error handler (hides stacks/secrets in production)
  app.use(errorHandler);

  return app;
}

export default createApp;
