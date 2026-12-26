import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { resolveAuthenticatedUser } from '../services/auth.js';
import { logger } from '../utils/logger.js';
import { registerTwiggyTools } from './tools.js';

/**
 * Create a scoped stateless MCP server instance exposing the EXACT 8 Twiggy
 * tools bound strictly to `userContext`.
 *
 * @param {{ userContext: { userId: string, authType: string, user: any }, deps?: Record<string, any> }} params
 * @returns {McpServer}
 */
export function createTwiggyMcpServer({ userContext, deps = {} }) {
  const server = new McpServer({
    name: 'twiggy-genie-mcp',
    version: '1.0.0',
  });

  registerTwiggyTools(server, userContext, deps);
  return server;
}

/**
 * Mount the stateless Streamable HTTP MCP endpoint on `app.all('/mcp', ...)`.
 * Every request is authenticated via `resolveAuthenticatedUser` (strictly
 * supporting isolated eval JWTs and Clerk Core 3 session tokens with zero
 * fallback between them), gets an isolated transport + server instance, and
 * cleans up cleanly when the HTTP response closes.
 *
 * @param {import('express').Express} app
 * @param {Record<string, any>} [deps]
 */
export function mountMcpEndpoint(app, deps = {}) {
  const resolver = deps.resolveAuthenticatedUser ?? resolveAuthenticatedUser;
  const handlers = [];

  if (deps.mcpRateLimiter) {
    handlers.push(deps.mcpRateLimiter);
  }

  handlers.push(async function handleMcpRequest(req, res) {
    let userContext;
    try {
      userContext = await resolver(req, {
        ...deps,
        clerkDeps: {
          ...(deps.clerkDeps ?? {}),
          allowInternalRefresh: true,
        },
      });
      if (!userContext?.userId || !userContext?.user) {
        return res.status(401).json({
          error: {
            code: 'UNAUTHORIZED',
            message: 'Valid Bearer token is required for /mcp.',
          },
        });
      }
    } catch (error) {
      const status = Number(error?.statusCode ?? error?.status);
      const statusCode = status >= 400 && status < 500 ? status : 401;
      const code =
        typeof error?.code === 'string' && error.code.length > 0
          ? error.code
          : 'UNAUTHORIZED';
      return res.status(statusCode).json({
        error: {
          code,
          message:
            error instanceof Error && error.message
              ? error.message
              : 'Authentication failed for /mcp.',
        },
      });
    }

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    const server = createTwiggyMcpServer({ userContext, deps });

    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) {
        return;
      }
      cleanedUp = true;
      Promise.resolve(transport.close()).catch(() => {});
      Promise.resolve(server.close()).catch(() => {});
    };

    res.on('close', cleanup);

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      logger.error(
        {
          errName: error?.name || 'Error',
          errMessage: error instanceof Error ? error.message : String(error),
          method: req.method,
          authType: userContext.authType,
        },
        'MCP request handling error',
      );
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: 'Internal MCP server error.',
          },
          id: null,
        });
      }
      cleanup();
    }
  });

  app.all('/mcp', ...handlers);
}
