/**
 * OpenAI-compatible Groq streaming LLM client with tool_calls assembly,
 * HTTP 429 retry-after backoff, fallback model routing, token accounting,
 * and injectable mock factory for offline tests.
 */

import { config } from '../config/env.js';

/**
 * Redact potential API keys / bearer tokens from error strings.
 * @param {string} text
 * @param {string[]} [secrets]
 * @returns {string}
 */
export function redactLlmSecrets(text, secrets = []) {
  let out = String(text ?? '');
  out = out.replace(/Bearer(?:\s+|%20)+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  out = out.replace(/eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[REDACTED_JWT]');
  out = out.replace(/\bgsk_[A-Za-z0-9_-]+/g, 'gsk_[REDACTED]');
  out = out.replace(/\bsk_(?:test|live)_[A-Za-z0-9_-]+/g, 'sk_[REDACTED]');
  for (const s of secrets) {
    if (typeof s === 'string' && s.length >= 6) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  return out;
}

/**
 * Parse retry-after delay (ms) from response headers or Groq rate-limit message.
 * @param {any} err
 * @param {number} attempt
 * @returns {number}
 */
export function parseRetryAfterMs(err, attempt = 0) {
  const headerVal =
    err?.headers?.get?.('retry-after') ??
    err?.headers?.['retry-after'] ??
    err?.response?.headers?.get?.('retry-after') ??
    err?.response?.headers?.['retry-after'];

  if (headerVal !== undefined && headerVal !== null) {
    const secs = Number(headerVal);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(60_000, Math.ceil(secs * 1000) + 150);
    }
    const parsedDate = Date.parse(String(headerVal));
    if (!Number.isNaN(parsedDate)) {
      return Math.min(60_000, Math.max(250, parsedDate - Date.now() + 150));
    }
  }

  const msg = String(err?.message ?? '');
  const secMatch = msg.match(/try again in\s+(\d+(?:\.\d+)?)\s*s\b/i);
  if (secMatch) {
    return Math.min(60_000, Math.ceil(Number(secMatch[1]) * 1000) + 250);
  }
  const msMatch = msg.match(/try again in\s+(\d+(?:\.\d+)?)\s*ms\b/i);
  if (msMatch) {
    return Math.min(60_000, Math.ceil(Number(msMatch[1])) + 200);
  }

  return Math.min(15_000, 1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 250));
}

/**
 * Sleep honoring an optional AbortSignal.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
function sleepWithAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('Aborted'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Merge streamed OpenAI delta.tool_calls fragments into final tool call list.
 * @param {Map<number, { id: string, type: string, function: { name: string, arguments: string } }>} acc
 * @param {Array<any>} deltas
 */
const MAX_TOOL_CALLS_PER_ROUND = 8;

function mergeToolCallDeltas(acc, deltas) {
  if (!Array.isArray(deltas)) return;
  for (const delta of deltas) {
    const idx = typeof delta.index === 'number' && Number.isInteger(delta.index) ? delta.index : -1;
    if (idx < 0 || idx >= MAX_TOOL_CALLS_PER_ROUND) continue;
    let entry = acc.get(idx);
    if (!entry) {
      entry = {
        id: delta.id ?? `call_${idx}`,
        type: 'function',
        function: { name: '', arguments: '' },
      };
      acc.set(idx, entry);
    }
    if (delta.id) entry.id = String(delta.id).slice(0, 128);
    if (delta.type) entry.type = delta.type;
    if (delta.function?.name && entry.function.name.length < 128) {
      entry.function.name += String(delta.function.name).slice(0, 128 - entry.function.name.length);
    }
    if (typeof delta.function?.arguments === 'string' && entry.function.arguments.length < 16_384) {
      entry.function.arguments += delta.function.arguments.slice(0, 16_384 - entry.function.arguments.length);
    }
  }
}

/**
 * Normalize usage accounting object.
 * @param {any} usage
 */
export function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') {
    return { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };
  }
  const promptTokens = Number(usage.prompt_tokens ?? usage.promptTokens ?? 0) || 0;
  const completionTokens = Number(usage.completion_tokens ?? usage.completionTokens ?? 0) || 0;
  const totalTokens = Number(usage.total_tokens ?? usage.totalTokens ?? promptTokens + completionTokens) || 0;
  const cachedTokens =
    Number(usage.prompt_tokens_details?.cached_tokens ?? usage.cachedTokens ?? 0) || 0;
  return { promptTokens, completionTokens, totalTokens, cachedTokens };
}

/**
 * Determine whether an error is retryable (HTTP 429 or transient 5xx).
 * @param {any} err
 */
function isRetryableError(err) {
  const status = err?.status ?? err?.statusCode ?? err?.response?.status;
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = String(err?.message ?? '').toLowerCase();
  return msg.includes('rate limit') || msg.includes('429') || msg.includes('overloaded');
}

/**
 * Determine whether fallback model should be tried after primary fails.
 * @param {any} err
 */
function shouldTryFallback(err) {
  const status = err?.status ?? err?.statusCode ?? err?.response?.status;
  return status === 429 || status === 404 || status === 500 || status === 502 || status === 503 || status === 504;
}

/**
 * Create an OpenAI-compatible Groq streaming client.
 * Uses lazy dynamic import('openai') so offline tests run cleanly even before dependencies are loaded.
 *
 * @param {{
 *   apiKey?: string,
 *   baseURL?: string,
 *   model?: string,
 *   fallbackModel?: string,
 *   maxRetries?: number,
 *   client?: any,
 *   sleep?: (ms: number, signal?: AbortSignal) => Promise<void>,
 * }} [options]
 */
export function createLlmClient(options = {}) {
  const apiKey = options.apiKey ?? config.groqApiKey;
  const baseURL = options.baseURL ?? config.groqBaseUrl ?? 'https://api.groq.com/openai/v1';
  const primaryModel = options.model ?? config.groqModel ?? 'openai/gpt-oss-120b';
  const fallbackModel = options.fallbackModel ?? config.groqFallbackModel ?? 'openai/gpt-oss-20b';
  const maxRetries = options.maxRetries ?? 3;
  const sleep = options.sleep ?? sleepWithAbort;

  let sdkClient = options.client ?? null;

  async function getClient() {
    if (sdkClient) return sdkClient;
    if (!apiKey) {
      throw new Error('GROQ_API_KEY is not configured');
    }
    const { default: OpenAI } = await import('openai');
    sdkClient = new OpenAI({
      apiKey,
      baseURL,
      timeout: 45_000,
      maxRetries: 0, // handled explicitly below so retry-after & fallback stay deterministic
    });
    return sdkClient;
  }

  /**
   * Run a streaming chat completion with tool_calls assembly and retry-after handling.
   *
   * @param {{
   *   messages: Array<any>,
   *   tools?: Array<any>,
   *   temperature?: number,
   *   maxTokens?: number,
   *   signal?: AbortSignal,
   *   onToken?: (chunk: string) => void,
   * }} params
   * @returns {Promise<{
   *   content: string,
   *   toolCalls: Array<{ id: string, type: 'function', function: { name: string, arguments: string } }>,
   *   finishReason: string | null,
   *   model: string,
   *   usage: { promptTokens: number, completionTokens: number, totalTokens: number, cachedTokens: number },
   * }>}
   */
  async function streamChatCompletion({
    messages,
    tools = [],
    temperature = 0.2,
    maxTokens = 1024,
    signal,
    onToken,
  }) {
    const client = await getClient();
    const modelsToTry =
      fallbackModel && fallbackModel !== primaryModel ? [primaryModel, fallbackModel] : [primaryModel];

    let lastError = null;

    for (let mIdx = 0; mIdx < modelsToTry.length; mIdx += 1) {
      const model = modelsToTry[mIdx];
      let includeStreamOptions = true;

      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        if (signal?.aborted) {
          throw signal.reason ?? new Error('Chat stream aborted');
        }

        try {
          const payload = {
            model,
            messages,
            temperature,
            max_tokens: maxTokens,
            stream: true,
          };
          if (tools.length > 0) {
            payload.tools = tools;
            payload.tool_choice = 'auto';
          }
          if (includeStreamOptions) {
            payload.stream_options = { include_usage: true };
          }

          const stream = await client.chat.completions.create(payload, signal ? { signal } : undefined);

          let content = '';
          let finishReason = null;
          let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };
          const toolCallMap = new Map();

          for await (const chunk of stream) {
            if (signal?.aborted) {
              throw signal.reason ?? new Error('Chat stream aborted');
            }
            if (chunk?.usage) {
              usage = normalizeUsage(chunk.usage);
            }
            const choice = chunk?.choices?.[0];
            if (!choice) continue;
            if (choice.finish_reason) finishReason = choice.finish_reason;
            const delta = choice.delta;
            if (!delta) continue;
            if (typeof delta.content === 'string' && delta.content.length > 0) {
              content += delta.content;
              if (typeof onToken === 'function') onToken(delta.content);
            }
            if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
              mergeToolCallDeltas(toolCallMap, delta.tool_calls);
            }
          }

          const toolCalls = [...toolCallMap.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([, val]) => val);

          return { content, toolCalls, finishReason, model, usage };
        } catch (err) {
          lastError = err;
          if (signal?.aborted || err?.name === 'AbortError') {
            throw err;
          }

          // If provider rejects stream_options, retry once without it immediately
          if (includeStreamOptions && /stream_options/i.test(String(err?.message ?? ''))) {
            includeStreamOptions = false;
            attempt -= 1;
            continue;
          }

          if (isRetryableError(err) && attempt < maxRetries) {
            const waitMs = parseRetryAfterMs(err, attempt);
            await sleep(waitMs, signal);
            continue;
          }

          if (mIdx < modelsToTry.length - 1 && shouldTryFallback(err)) {
            break; // try fallback model
          }

          const safeMsg = redactLlmSecrets(err?.message ?? 'LLM request failed', [apiKey]);
          const wrapped = new Error(safeMsg);
          wrapped.status = err?.status ?? err?.statusCode ?? 502;
          wrapped.cause = undefined;
          throw wrapped;
        }
      }
    }

    const safeMsg = redactLlmSecrets(lastError?.message ?? 'LLM request failed', [apiKey]);
    const wrapped = new Error(safeMsg);
    wrapped.status = lastError?.status ?? 502;
    throw wrapped;
  }

  return { streamChatCompletion, primaryModel, fallbackModel };
}

/**
 * Create a deterministic mock LLM client for offline unit/eval tests.
 * Each entry in `turns` is `{ content?, toolCalls?, finishReason?, usage?, model? }`.
 *
 * @param {Array<any>} turns
 */
export function createMockLlmClient(turns = []) {
  let cursor = 0;
  const calls = [];

  async function streamChatCompletion({ messages, tools = [], onToken }) {
    calls.push({ messages: structuredClone(messages), tools });
    const spec = turns[cursor] ?? { content: '', toolCalls: [] };
    cursor += 1;

    if (typeof spec === 'function') {
      const res = await spec({ messages, tools, turnIndex: cursor - 1 });
      if (res.content && typeof onToken === 'function') {
        onToken(res.content);
      }
      return {
        content: res.content ?? '',
        toolCalls: res.toolCalls ?? [],
        finishReason: res.finishReason ?? (res.toolCalls?.length ? 'tool_calls' : 'stop'),
        model: res.model ?? 'mock-model',
        usage: normalizeUsage(res.usage),
      };
    }

    const text = spec.content ?? '';
    if (text && typeof onToken === 'function') {
      // Simulate chunked streaming
      const midpoint = Math.ceil(text.length / 2);
      onToken(text.slice(0, midpoint));
      if (midpoint < text.length) onToken(text.slice(midpoint));
    }

    return {
      content: text,
      toolCalls: spec.toolCalls ?? [],
      finishReason: spec.finishReason ?? (spec.toolCalls?.length ? 'tool_calls' : 'stop'),
      model: spec.model ?? 'mock-model',
      usage: normalizeUsage(spec.usage),
    };
  }

  return {
    streamChatCompletion,
    primaryModel: 'mock-model',
    fallbackModel: 'mock-model',
    calls,
  };
}
