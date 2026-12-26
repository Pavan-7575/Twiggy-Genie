import { clerkClient as defaultClerkClient } from '@clerk/express';
import express from 'express';
import { z } from 'zod';
import { runChatTurn } from '../agent/chat-service.js';
import { config } from '../config/env.js';
import { getPrisma } from '../db/client.js';
import { createRequireAuth } from '../middleware/auth.js';
import { AppError, asyncHandler, sanitizeMessage } from '../middleware/error.js';
import { chatRateLimiter } from '../middleware/rate-limit.js';
import { signInternalClerkToken } from '../services/clerk-profile.js';
import { logger } from '../utils/logger.js';

const chatBodySchema = z
  .object({
    message: z.string().trim().min(1, 'message is required').max(2000),
    history: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant', 'tool']),
          content: z.string().max(4000).optional().default(''),
          toolTraces: z.array(z.any()).optional(),
          tool_traces: z.array(z.any()).optional(),
        })
      )
      .max(40)
      .optional(),
    voiceInitiated: z.boolean().optional().default(false),
  })
  .strict();

/**
 * Format an SSE frame.
 * @param {string} event
 * @param {any} data
 */
function formatSseEvent(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * Create the `/api/chat` router (history GET/DELETE + SSE POST).
 * @param {any} [deps]
 */
export function createChatRouter(deps = {}) {
  const router = express.Router();
  const authMiddleware = deps.requireAuth ?? createRequireAuth(deps);
  const limiter = deps.chatRateLimiter ?? chatRateLimiter;
  const historyHandlers = [authMiddleware];
  if (deps.apiRateLimiter) {
    historyHandlers.push(deps.apiRateLimiter);
  }

  router.get(
    '/history',
    ...historyHandlers,
    asyncHandler(async (req, res) => {
      const limitRaw = Number.parseInt(String(req.query.limit ?? '40'), 10);
      const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, limitRaw)) : 40;
      const prisma = deps.prisma ?? getPrisma();

      const rows = await prisma.chatMessage.findMany({
        where: { userId: req.auth.userId },
        orderBy: { createdAt: 'desc' },
        take: limit,
      });

      const messages = rows.reverse().map((row) => ({
        id: row.id,
        role: row.role,
        content: row.content,
        toolTraces: row.toolTraces ?? [],
        createdAt: row.createdAt,
      }));

      res.json({ messages });
    })
  );

  router.delete(
    '/history',
    ...historyHandlers,
    asyncHandler(async (req, res) => {
      const prisma = deps.prisma ?? getPrisma();
      const result = await prisma.chatMessage.deleteMany({
        where: { userId: req.auth.userId },
      });
      res.json({ cleared: true, deletedCount: result?.count ?? 0 });
    })
  );

  router.post(
    '/',
    authMiddleware,
    limiter,
    asyncHandler(async (req, res) => {
      const parsed = chatBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid chat request body.', parsed.error.issues);
      }

      const { message, history, voiceInitiated } = parsed.data;

      // Always prefer authoritative persisted DB history (incl. real toolTraces)
      // so approval/high-value guards cannot lose state or be spoofed by client payloads.
      let dbHistory = [];
      try {
        const prisma = deps.prisma ?? getPrisma();
        const recent = await prisma.chatMessage.findMany({
          where: { userId: req.auth.userId },
          orderBy: { createdAt: 'desc' },
          take: 10,
        });
        dbHistory = recent.reverse().map((m) => ({
          role: m.role,
          content: m.content,
          toolTraces: Array.isArray(m.toolTraces) ? m.toolTraces : [],
          trustedForApproval: true,
        }));
      } catch {
        dbHistory = [];
      }

      // Only fall back to client-supplied seed history when DB history is empty,
      // and ALWAYS strip tool traces and mark untrustedForApproval so it can
      // never satisfy preview_order / place_order / >₹2,000 confirmation guards.
      const sanitizedClientHistory = (history ?? [])
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({
          role: m.role,
          content: m.content ?? '',
          toolTraces: [],
          trustedForApproval: false,
        }));

      const effectiveHistory = dbHistory.length > 0 ? dbHistory : sanitizedClientHistory;

      // Configure SSE headers
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const abortController = new AbortController();
      let closed = false;

      const keepaliveTimer = setInterval(() => {
        if (!closed && !res.writableEnded) {
          res.write(': keepalive\n\n');
        }
      }, 15_000);
      keepaliveTimer.unref?.();

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(keepaliveTimer);
        if (!abortController.signal.aborted) {
          abortController.abort(new Error('Client disconnected'));
        }
      };

      req.on('aborted', cleanup);
      res.on('close', () => {
        if (!res.writableEnded) {
          cleanup();
        }
      });

      const safeWrite = (chunk) => {
        if (!closed && !res.writableEnded) {
          res.write(chunk);
        }
      };

      const clerkClient = deps.clerkClient ?? defaultClerkClient;
      const refreshBearerToken =
        req.auth.authType === 'clerk' &&
        req.auth.clerkSessionId &&
        typeof clerkClient?.sessions?.getToken === 'function'
          ? async () => {
              const result = await clerkClient.sessions.getToken(req.auth.clerkSessionId);
              return typeof result?.jwt === 'string' ? result.jwt : null;
            }
          : undefined;

      try {
        await (deps.runChatTurn ?? runChatTurn)(
          {
            user: req.auth.user,
            bearerToken: req.auth.rawToken,
            refreshBearerToken,
            signRefreshedToken:
              req.auth.authType === 'clerk' ? signInternalClerkToken : undefined,
            message,
            history: effectiveHistory,
            voiceInitiated,
            signal: abortController.signal,
            onEvent: (eventName, payload) => {
              safeWrite(formatSseEvent(eventName, payload));
            },
          },
          deps
        );
      } catch (err) {
        if (!abortController.signal.aborted) {
          logger.error(
            { err: sanitizeMessage(err?.message ?? 'Streaming error'), userId: req.auth.userId },
            'Unhandled chat SSE error'
          );
          safeWrite(
            formatSseEvent('error', {
              code: 'CHAT_STREAM_ERROR',
              message: config.isProduction
                ? 'An error occurred while generating the response.'
                : sanitizeMessage(err?.message ?? 'Streaming error'),
            })
          );
        }
      } finally {
        clearInterval(keepaliveTimer);
        if (!closed && !res.writableEnded) {
          res.end();
        }
        closed = true;
      }
    })
  );

  return router;
}

export const chatRouter = createChatRouter();
export default chatRouter;
