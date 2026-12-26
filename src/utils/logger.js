import pino from 'pino';
import { config } from '../config/env.js';

/**
 * Redaction paths to ensure credentials, bearer tokens, API keys, and cookies
 * never appear in structured logs.
 */
export const REDACTION_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-internal-clerk-refresh"]',
  'headers.authorization',
  'headers.cookie',
  'headers["x-internal-clerk-refresh"]',
  'res.headers["set-cookie"]',
  'authorization',
  '*.authorization',
  '["x-internal-clerk-refresh"]',
  '*.["x-internal-clerk-refresh"]',
  '*.token',
  '*.rawToken',
  '*.password',
  'cookie',
  '*.cookie',
  'apiKey',
  '*.apiKey',
  'DATABASE_URL',
  '*.DATABASE_URL',
  'DATABASE_URL_UNPOOLED',
  '*.DATABASE_URL_UNPOOLED',
  'DIRECT_URL',
  '*.DIRECT_URL',
  'GROQ_API_KEY',
  'CLERK_SECRET_KEY',
  'EVAL_TOKEN_SECRET',
  '*.GROQ_API_KEY',
  '*.CLERK_SECRET_KEY',
  '*.EVAL_TOKEN_SECRET',
];

/**
 * Shared Pino logger instance configured with secret redaction.
 */
export const logger = pino({
  level: config.logLevel,
  redact: {
    paths: REDACTION_PATHS,
    censor: '[REDACTED]',
  },
  base: {
    service: 'twiggy-genie',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});

export default logger;
