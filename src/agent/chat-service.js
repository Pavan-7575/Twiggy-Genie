/**
 * Main conversational turn service orchestrating:
 *   1. Soft-load G2 usuals + IST meal-slot suggestions
 *   2. Offline language detection (en | hi | hinglish)
 *   3. Ambiguous cold antecedent short-circuit
 *   4. Authenticated MCP client tool discovery & execution
 *   5. Groq OpenAI-compatible streaming loop with deterministic place_order guards
 *   6. SSE event emission (token, tool_start, tool_result, cart_updated, preview_ready, order_placed, done, error)
 *   7. Best-effort chat history persistence (never crashes turn on DB history write failure)
 */

import { config } from '../config/env.js';
import { detectLanguage } from './language.js';
import { createLlmClient, redactLlmSecrets } from './llm-client.js';
import { createTwiggyMcpClient, redactBearerToken } from './mcp-client.js';
import {
  MAX_TOOL_ROUNDS,
  compactToolResult,
  detectAmbiguousAntecedent,
  evaluatePlaceOrderGuard,
} from './orchestrator.js';
import { buildSystemPrompt } from './prompt.js';

const NOOP_LOGGER = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

/**
 * Resolve logger lazily so standalone offline unit tests avoid loading optional runtime deps.
 * @param {any} deps
 */
async function resolveLogger(deps) {
  if (deps?.logger) return deps.logger;
  try {
    const mod = await import('../utils/logger.js');
    return mod.logger ?? NOOP_LOGGER;
  } catch {
    return NOOP_LOGGER;
  }
}

/**
 * Softly load G2 usuals without failing the chat turn.
 * @param {any} user
 * @param {any} deps
 * @param {any} log
 */
async function loadUsualsSoftly(user, deps, log) {
  try {
    const fn = deps?.getUserUsuals;
    if (typeof fn === 'function') {
      const res = await fn({ user }, deps);
      return Array.isArray(res?.usuals) ? res.usuals : Array.isArray(res) ? res : [];
    }
    if (deps?.skipContextLookup) return [];
    const mod = await import('../services/preferences.js');
    if (typeof mod.getUserUsuals === 'function') {
      const res = await mod.getUserUsuals({ user }, deps);
      return Array.isArray(res?.usuals) ? res.usuals : [];
    }
  } catch (err) {
    log.warn({ err: err?.message }, 'Soft-load usuals failed; continuing chat turn');
  }
  return [];
}

/**
 * Softly load the user's current live cart so ambiguity checks and add/set
 * quantity edits always reflect exact cart state.
 * @param {any} user
 * @param {any} deps
 * @param {any} log
 */
async function loadCurrentCartSoftly(user, deps, log) {
  if (deps?.currentCart !== undefined) {
    return deps.currentCart;
  }
  try {
    if (deps?.skipContextLookup) return null;
    const userId = user?.id ?? user?.userId;
    if (!userId) return null;
    let prisma = deps?.prisma;
    if (!prisma) {
      const mod = await import('../db/client.js');
      prisma = mod.getPrisma?.();
    }
    if (!prisma?.cart?.findUnique) return null;
    return await prisma.cart.findUnique({
      where: { userId },
      select: {
        restaurantId: true,
        restaurant: { select: { id: true, name: true } },
        items: {
          orderBy: { dishId: 'asc' },
          select: {
            dishId: true,
            quantity: true,
            dish: { select: { id: true, name: true, price: true } },
          },
        },
      },
    });
  } catch (err) {
    log.warn({ err: err?.message }, 'Soft-load current cart failed; continuing chat turn');
  }
  return null;
}

/**
 * Softly load the user's most recent orders so track_order/cancel_order work
 * even when an order was placed via the UI button rather than in chat.
 * @param {any} user
 * @param {any} deps
 * @param {any} log
 */
async function loadRecentOrdersSoftly(user, deps, log) {
  try {
    if (typeof deps?.getRecentOrders === 'function') {
      const res = await deps.getRecentOrders({ user }, deps);
      return Array.isArray(res) ? res : Array.isArray(res?.orders) ? res.orders : [];
    }
    if (deps?.skipContextLookup) return [];
    const userId = user?.id ?? user?.userId;
    if (!userId) return [];
    let prisma = deps?.prisma;
    if (!prisma) {
      const mod = await import('../db/client.js');
      prisma = mod.getPrisma?.();
    }
    if (!prisma?.order?.findMany) return [];
    const rows = await prisma.order.findMany({
      where: { userId },
      orderBy: { placedAt: 'desc' },
      take: 3,
      select: {
        id: true,
        status: true,
        total: true,
        restaurant: { select: { name: true } },
      },
    });
    return Array.isArray(rows) ? rows : [];
  } catch (err) {
    log.warn({ err: err?.message }, 'Soft-load recent orders failed; continuing chat turn');
  }
  return [];
}

/**
 * Softly load IST time-of-day suggestions without failing the chat turn.
 * @param {any} user
 * @param {any} deps
 * @param {any} log
 */
async function loadSuggestionsSoftly(user, deps, log) {
  try {
    const fn = deps?.getTimeOfDaySuggestions;
    if (typeof fn === 'function') {
      return await fn({ user }, deps);
    }
    if (deps?.skipContextLookup) return null;
    const mod = await import('../services/suggestions.js');
    if (typeof mod.getTimeOfDaySuggestions === 'function') {
      return await mod.getTimeOfDaySuggestions({ user }, deps);
    }
  } catch (err) {
    log.warn({ err: err?.message }, 'Soft-load suggestions failed; continuing chat turn');
  }
  return null;
}

/**
 * Persist a chat message via injected Prisma or lazy getPrisma().
 * Never throws so history storage hiccups cannot break live ordering.
 * @param {any} deps
 * @param {any} data
 * @param {any} log
 */
async function persistMessageSoftly(deps, data, log) {
  try {
    let prisma = deps?.prisma;
    if (!prisma && !deps?.skipHistoryPersistence) {
      const mod = await import('../db/client.js');
      prisma = mod.getPrisma?.();
    }
    if (prisma?.chatMessage?.create) {
      await prisma.chatMessage.create({ data });
    }
  } catch (err) {
    log.warn({ err: err?.message, role: data?.role }, 'Failed to persist chat message; continuing');
  }
}

/**
 * Build compact human-readable string summary for tool_result SSE payload.
 * Always returns a plain string (never an object) so UI renderers cannot crash.
 * @param {string} name
 * @param {boolean} isError
 * @param {any} data
 * @returns {string}
 */
function summarizeToolResult(name, isError, data) {
  if (isError) {
    if (typeof data?.error?.message === 'string' && data.error.message.trim()) {
      return data.error.message;
    }
    if (typeof data?.error === 'string' && data.error.trim()) {
      return data.error;
    }
    if (typeof data?.message === 'string' && data.message.trim()) {
      return data.message;
    }
    return `${name} failed`;
  }
  switch (name) {
    case 'search_restaurants': {
      const count = Array.isArray(data?.restaurants) ? data.restaurants.length : 0;
      return `Found ${count} open matching restaurant${count === 1 ? '' : 's'}`;
    }
    case 'get_menu': {
      const items = Array.isArray(data?.dishes)
        ? data.dishes
        : Array.isArray(data?.items)
          ? data.items
          : [];
      return `Loaded ${items.length} menu item${items.length === 1 ? '' : 's'}`;
    }
    case 'add_to_cart':
    case 'view_cart': {
      const count = data?.itemCount ?? data?.item_count ?? (Array.isArray(data?.items) ? data.items.length : 0);
      const total = data?.total ?? data?.subtotal;
      return total !== undefined ? `Cart: ${count} item(s), ₹${total}` : `Cart: ${count} item(s)`;
    }
    case 'preview_order': {
      const total = data?.total ?? data?.approvedTotal ?? '?';
      return `Preview ready: ₹${total}${data?.requiresHighValueApproval ? ' (>₹2,000 extra approval required)' : ''}`;
    }
    case 'place_order': {
      return `Order placed: ${data?.orderId ?? data?.order_id ?? data?.id ?? 'confirmed'}`;
    }
    case 'track_order': {
      return `Order status: ${data?.status ?? 'unknown'}`;
    }
    case 'cancel_order': {
      return `Order cancelled: ${data?.status ?? 'CANCELLED'}`;
    }
    default:
      return `${name} completed`;
  }
}

/**
 * Convert persisted/request history entries into OpenAI Chat Completions messages.
 * Keeps window compact for Groq 8k TPM.
 * @param {Array<any>} history
 */
function normalizeHistoryMessages(history) {
  if (!Array.isArray(history)) return [];
  return history
    .slice(-10)
    .filter((m) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({
      role: m.role,
      content: m.content.slice(0, 1500),
    }));
}

/**
 * Safe JSON parse for tool call arguments.
 * @param {string} rawArgs
 */
function safeParseToolArgs(rawArgs) {
  if (!rawArgs || typeof rawArgs !== 'string') return {};
  try {
    const parsed = JSON.parse(rawArgs);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Execute one conversational turn for Twiggy Genie.
 *
 * @param {{
 *   user: any,
 *   bearerToken: string,
 *   refreshBearerToken?: () => Promise<string | null>,
 *   signRefreshedToken?: (token: string) => string | null,
 *   message: string,
 *   history?: Array<any>,
 *   voiceInitiated?: boolean,
 *   signal?: AbortSignal,
 *   onEvent?: (eventName: string, payload: any) => void,
 * }} params
 * @param {{
 *   llmClient?: any,
 *   mcpClient?: any,
 *   mcpClientFactory?: Function,
 *   prisma?: any,
 *   logger?: any,
 *   getUserUsuals?: Function,
 *   getTimeOfDaySuggestions?: Function,
 *   skipContextLookup?: boolean,
 *   skipHistoryPersistence?: boolean,
 *   maxToolRounds?: number,
 * }} [deps]
 */
export async function runChatTurn(
  { user, bearerToken, refreshBearerToken, signRefreshedToken, message, history = [], voiceInitiated = false, signal, onEvent },
  deps = {}
) {
  const startedAt = Date.now();
  const emit = (eventName, payload) => {
    if (typeof onEvent === 'function') {
      onEvent(eventName, payload);
    }
  };

  const log = await resolveLogger(deps);
  const maxToolRounds = deps.maxToolRounds ?? MAX_TOOL_ROUNDS;
  const trimmedMessage = typeof message === 'string' ? message.trim() : '';

  if (!trimmedMessage) {
    const errPayload = { code: 'EMPTY_MESSAGE', message: 'Message cannot be empty.' };
    emit('error', errPayload);
    return { error: errPayload };
  }

  const langDetection = detectLanguage(trimmedMessage);
  const userId = user?.id ?? user?.userId;

  // Soft-load current cart before ambiguity check so "add one more" / "make it two" works
  const currentCart = await loadCurrentCartSoftly(user, deps, log);

  // Deterministic shortcut for ambiguous cold references ("make it two", "isko hata do")
  const ambiguity = detectAmbiguousAntecedent({
    message: trimmedMessage,
    history,
    cart: currentCart,
    language: langDetection.language,
  });

  if (ambiguity.ambiguous && !deps.skipAmbiguityShortcut) {
    const reply = ambiguity.clarifyingQuestion;
    emit('token', { text: reply });
    if (userId) {
      await persistMessageSoftly(deps, { userId, role: 'user', content: trimmedMessage }, log);
      await persistMessageSoftly(
        deps,
        { userId, role: 'assistant', content: reply, toolTraces: [] },
        log
      );
    }
    const donePayload = {
      message: reply,
      language: langDetection.language,
      script: langDetection.script,
      toolCalls: 0,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 },
      model: 'guardrail-clarify',
      durationMs: Date.now() - startedAt,
    };
    emit('done', donePayload);
    return donePayload;
  }

  // Soft-load personalization and recent orders context
  const [usuals, suggestions, recentOrders] = await Promise.all([
    loadUsualsSoftly(user, deps, log),
    loadSuggestionsSoftly(user, deps, log),
    loadRecentOrdersSoftly(user, deps, log),
  ]);

  const systemPrompt = buildSystemPrompt({
    user,
    language: langDetection.language,
    usuals,
    suggestions,
    recentOrders,
    currentCart,
  });

  const llmClient = deps.llmClient ?? createLlmClient();
  let mcpClient = deps.mcpClient ?? null;
  const shouldCloseMcp = !deps.mcpClient;

  const totalUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };
  const toolTraces = [];
  let toolCallCount = 0;
  let lastModel = llmClient.primaryModel ?? config.groqModel;
  let assistantReply = '';
  let latestPreviewInTurn = null;
  let historyState = Array.isArray(history) ? [...history] : [];

  try {
    if (!mcpClient) {
      mcpClient = await createTwiggyMcpClient({
        bearerToken,
        refreshBearerToken,
        signRefreshedToken,
        mcpUrl: deps.mcpUrl ?? config.publicMcpUrl,
        clientFactory: deps.mcpClientFactory,
      });
    }

    const { openAiTools } = await mcpClient.listTools();

    const messages = [
      { role: 'system', content: systemPrompt },
      ...normalizeHistoryMessages(history),
      { role: 'user', content: trimmedMessage },
    ];

    if (userId) {
      await persistMessageSoftly(deps, { userId, role: 'user', content: trimmedMessage }, log);
    }

    for (let round = 0; round < maxToolRounds; round += 1) {
      if (signal?.aborted) {
        throw signal.reason ?? new Error('Client disconnected');
      }

      const completion = await llmClient.streamChatCompletion({
        messages,
        tools: openAiTools,
        signal,
        onToken: (chunk) => emit('token', { text: chunk }),
      });

      lastModel = completion.model ?? lastModel;
      totalUsage.promptTokens += completion.usage?.promptTokens ?? 0;
      totalUsage.completionTokens += completion.usage?.completionTokens ?? 0;
      totalUsage.totalTokens += completion.usage?.totalTokens ?? 0;
      totalUsage.cachedTokens += completion.usage?.cachedTokens ?? 0;

      if (!completion.toolCalls || completion.toolCalls.length === 0) {
        assistantReply = completion.content ?? '';
        break;
      }

      // Append assistant message with tool_calls for protocol compliance
      messages.push({
        role: 'assistant',
        content: completion.content || null,
        tool_calls: completion.toolCalls,
      });

      for (const tc of completion.toolCalls.slice(0, 8)) {
        if (signal?.aborted) {
          throw signal.reason ?? new Error('Client disconnected');
        }

        const toolName = tc?.function?.name ?? '';
        const callId = tc?.id ?? `call_${toolCallCount}`;
        const parsedArgs = safeParseToolArgs(tc?.function?.arguments);
        const callStartedAt = Date.now();
        toolCallCount += 1;

        emit('tool_start', { id: callId, name: toolName, args: parsedArgs ?? {} });

        let isError = false;
        let data;

        if (parsedArgs === null) {
          isError = true;
          data = { error: 'Invalid JSON arguments for tool call.', code: 'INVALID_TOOL_ARGS' };
        } else if (toolName === 'place_order') {
          const guard = evaluatePlaceOrderGuard({
            userMessage: trimmedMessage,
            history: historyState,
            toolArgs: parsedArgs,
            voiceInitiated,
            latestPreviewInTurn,
          });
          if (!guard.allowed) {
            isError = true;
            data = { error: guard.reason, code: guard.code };
          } else {
            const res = await mcpClient.callTool(toolName, parsedArgs);
            isError = res.isError;
            data = res.data;
          }
        } else {
          const res = await mcpClient.callTool(toolName, parsedArgs);
          isError = res.isError;
          data = res.data;
        }

        const durationMs = Date.now() - callStartedAt;
        const compacted = compactToolResult(toolName, data);
        const summary = summarizeToolResult(toolName, isError, data);

        const trace = {
          id: callId,
          name: toolName,
          args: parsedArgs ?? {},
          ok: !isError,
          durationMs,
          summary,
          data: compacted,
        };
        toolTraces.push(trace);

        emit('tool_result', {
          id: callId,
          name: toolName,
          args: parsedArgs ?? {},
          ok: !isError,
          durationMs,
          summary,
          data: compacted,
        });

        // Domain SSE events for live cart, preview & order tracking sync
        if (!isError) {
          if (toolName === 'add_to_cart') {
            emit('cart_updated', { cart: data });
            // Cart mutation invalidates previous previews
            latestPreviewInTurn = null;
          } else if (toolName === 'preview_order') {
            emit('preview_ready', { preview: data });
            latestPreviewInTurn = {
              confirmationId: data?.confirmationId ?? data?.confirmation_id ?? null,
              requiresHighValueApproval: Boolean(
                data?.requiresHighValueApproval ?? data?.requires_high_value_approval
              ),
            };
          } else if (toolName === 'place_order') {
            emit('order_placed', { order: data });
          }
        }

        // Update local shadow history so subsequent tool calls in same turn see state changes
        historyState.push({ role: 'tool', trustedForApproval: true, toolTraces: [trace] });

        messages.push({
          role: 'tool',
          tool_call_id: callId,
          content: JSON.stringify(compacted),
        });
      }

      // If final round hit without a closing text message, synthesize a concise safe wrap-up
      if (round === maxToolRounds - 1 && !assistantReply) {
        const fallbackText =
          langDetection.language === 'hi'
            ? 'मैंने उपलब्ध विकल्प जांच लिए हैं। कृपया बताएं कि क्या आप किसी आइटम को जोड़ना या प्रीव्यू देखना चाहते हैं।'
            : langDetection.language === 'hinglish'
              ? 'Maine options check kar liye hain. Bata do kaunsa item add karna hai ya preview dekhna hai.'
              : 'I reached the maximum tool steps for this turn. Please let me know which item you would like to add or preview next.';
        assistantReply = fallbackText;
        emit('token', { text: fallbackText });
      }
    }

    if (userId) {
      await persistMessageSoftly(
        deps,
        { userId, role: 'assistant', content: assistantReply, toolTraces },
        log
      );
    }

    const donePayload = {
      message: assistantReply,
      language: langDetection.language,
      script: langDetection.script,
      toolCalls: toolCallCount,
      toolTraces,
      usage: totalUsage,
      model: lastModel,
      durationMs: Date.now() - startedAt,
    };
    emit('done', donePayload);
    return donePayload;
  } catch (err) {
    if (signal?.aborted) {
      return { aborted: true, durationMs: Date.now() - startedAt };
    }
    const safeMsg = redactLlmSecrets(
      redactBearerToken(err?.message ?? 'Chat turn failed', bearerToken),
      [config.groqApiKey]
    );
    log.error({ err: safeMsg, userId }, 'Chat turn error');
    const errorPayload = {
      code: err?.status === 429 ? 'RATE_LIMITED' : err?.code ?? 'CHAT_ERROR',
      message: safeMsg,
    };
    emit('error', errorPayload);
    return { error: errorPayload, durationMs: Date.now() - startedAt };
  } finally {
    if (shouldCloseMcp && mcpClient?.close) {
      await mcpClient.close();
    }
  }
}
