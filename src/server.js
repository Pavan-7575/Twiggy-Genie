import 'dotenv/config';
import { createApp } from './app.js';
import { assertServerEnv, config } from './config/env.js';
import { disconnectPrisma } from './db/client.js';
import { sanitizeMessage } from './middleware/error.js';
import { logger } from './utils/logger.js';

function start() {
  // Validate required runtime env early with clear actionable errors
  assertServerEnv({
    requireClerk: config.isProduction,
    requireGroq: false, // Allow Commerce/MCP server to boot even before GROQ_API_KEY is added in dev
  });

  if (!config.groqApiKey) {
    logger.warn('GROQ_API_KEY is not set; /api/chat LLM turns will fail until configured.');
  }

  const app = createApp();
  const port = config.port;
  const host = '0.0.0.0';

  const server = app.listen(port, host, () => {
    logger.info(
      { port, host, env: config.nodeEnv, mcpUrl: config.publicMcpUrl, model: config.groqModel },
      'Twiggy Genie server listening'
    );
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown initiated');

    server.close(async () => {
      try {
        await disconnectPrisma();
      } catch (err) {
        logger.error({ err: err?.message }, 'Error disconnecting Prisma');
      } finally {
        process.exit(0);
      }
    });

    // Force-exit safety net
    setTimeout(() => {
      logger.error('Shutdown timed out; forcing exit');
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger.error(
      {
        errName: reason?.name || 'UnhandledRejection',
        errMessage: sanitizeMessage(reason instanceof Error ? reason.message : String(reason)),
        stack: reason instanceof Error && !config.isProduction ? sanitizeMessage(reason.stack) : undefined,
      },
      'Unhandled promise rejection'
    );
  });
  process.on('uncaughtException', (err) => {
    logger.fatal(
      {
        errName: err?.name,
        errMessage: sanitizeMessage(err?.message),
        stack: !config.isProduction && err?.stack ? sanitizeMessage(err.stack) : undefined,
      },
      'Uncaught exception — shutting down'
    );
    shutdown('uncaughtException');
  });
}

start();
