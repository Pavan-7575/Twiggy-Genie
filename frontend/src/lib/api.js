const RAW_BASE_URL =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL
    ? String(import.meta.env.VITE_API_BASE_URL)
    : 'http://localhost:3000';

export const API_BASE_URL = RAW_BASE_URL.replace(/\/+$/, '');

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'API_ERROR', details = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function buildUrl(path, query) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(`${API_BASE_URL}${normalizedPath}`);
  if (query && typeof query === 'object') {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

async function resolveHeaders(getToken, extra = {}, tokenOptions) {
  const headers = { ...extra };
  if (typeof getToken === 'function') {
    const token = await getToken(tokenOptions);
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }
  return headers;
}

async function parseErrorResponse(res) {
  let message = `Request failed (${res.status})`;
  let code = `HTTP_${res.status}`;
  let details = null;

  try {
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = await res.json();
      message = data?.error?.message || data?.message || data?.error || message;
      if (typeof message !== 'string') {
        message = JSON.stringify(message);
      }
      code = data?.error?.code || data?.code || code;
      details = data?.error?.details || data?.details || null;
    } else {
      const text = await res.text();
      if (text && text.length < 300) message = text;
    }
  } catch {
    // Keep default message if body cannot be parsed.
  }

  return new ApiError(message, { status: res.status, code, details });
}

export async function apiRequest(path, { method = 'GET', query, body, getToken, signal } = {}) {
  const headers = await resolveHeaders(getToken, {
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    Accept: 'application/json',
  });

  const res = await fetch(buildUrl(path, query), {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  if (res.status === 204) return null;
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return res.json();
  }
  return res.text();
}

/**
 * Pure SSE frame parser (works with fetch ReadableStream so Bearer tokens
 * and Last-Event-ID headers can be sent securely).
 */
export async function readSseStream(response, onEvent) {
  if (!response.body) {
    throw new ApiError('Server did not return a readable stream.', { code: 'NO_STREAM' });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let eventName = 'message';
  let eventId = null;
  let dataLines = [];

  const flush = () => {
    if (dataLines.length === 0) {
      eventName = 'message';
      return;
    }
    const rawData = dataLines.join('\n');
    let parsed = rawData;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      // Leave plain text payload intact.
    }
    onEvent({ event: eventName, id: eventId, data: parsed, rawData });
    eventName = 'message';
    dataLines = [];
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

      let newlineIndex;
      while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);

        if (line === '') {
          flush();
          continue;
        }
        if (line.startsWith(':')) {
          // Heartbeat / keepalive comment
          continue;
        }
        const colonIdx = line.indexOf(':');
        const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
        let val = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
        if (val.startsWith(' ')) val = val.slice(1);

        if (field === 'event') {
          eventName = val || 'message';
        } else if (field === 'data') {
          dataLines.push(val);
        } else if (field === 'id') {
          eventId = val || null;
        }
      }
    }
    if (dataLines.length > 0) {
      flush();
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Stream already released.
    }
  }
}

export function createEvalToken({ city, diet, allergens = [], budget } = {}, signal) {
  const payload = { city, diet, allergens };
  if (budget !== undefined && budget !== null && budget !== '' && Number(budget) > 0) {
    payload.budget = Number(budget);
  }
  return apiRequest('/api/eval/token', {
    method: 'POST',
    body: payload,
    signal,
  });
}

export function getHealth(signal) {
  return apiRequest('/health', { signal });
}

export function getProfile(getToken, signal) {
  return apiRequest('/api/profile', { getToken, signal });
}

export function updateProfile(getToken, patch, signal) {
  return apiRequest('/api/profile', { method: 'PATCH', body: patch, getToken, signal });
}

export function searchRestaurants(getToken, params, signal) {
  return apiRequest('/api/restaurants', { query: params, getToken, signal });
}

export function getRestaurantMenu(getToken, restaurantId, params, signal) {
  return apiRequest(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu`, {
    query: params,
    getToken,
    signal,
  });
}

export function getCart(getToken, signal) {
  return apiRequest('/api/cart', { getToken, signal });
}

export function mutateCartItem(getToken, { dish_id, quantity, mode = 'set' }, signal) {
  return apiRequest('/api/cart/items', {
    method: 'POST',
    body: { dish_id, quantity, mode },
    getToken,
    signal,
  });
}

export function clearCart(getToken, signal) {
  return apiRequest('/api/cart', { method: 'DELETE', getToken, signal });
}

export function previewOrder(getToken, signal) {
  return apiRequest('/api/orders/preview', { method: 'POST', getToken, signal });
}

export function placeOrder(
  getToken,
  { confirmation_id, confirm_high_value = false, idempotency_key },
  signal,
) {
  return apiRequest('/api/orders', {
    method: 'POST',
    body: {
      confirmation_id,
      confirm_high_value,
      ...(idempotency_key ? { idempotency_key } : {}),
    },
    getToken,
    signal,
  });
}

export function listOrders(getToken, signal) {
  return apiRequest('/api/orders', { getToken, signal });
}

export function getOrder(getToken, orderId, signal) {
  return apiRequest(`/api/orders/${encodeURIComponent(orderId)}`, { getToken, signal });
}

export function cancelOrder(getToken, orderId, signal) {
  return apiRequest(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
    method: 'POST',
    getToken,
    signal,
  });
}

export function getUsuals(getToken, signal) {
  return apiRequest('/api/preferences/usuals', { getToken, signal });
}

export function getSuggestions(getToken, signal) {
  return apiRequest('/api/suggestions', { getToken, signal });
}

export function getChatHistory(getToken, signal) {
  return apiRequest('/api/chat/history', { getToken, signal });
}

export function clearChatHistory(getToken, signal) {
  return apiRequest('/api/chat/history', { method: 'DELETE', getToken, signal });
}

export async function streamChat(
  getToken,
  { message, history, voiceInitiated = false },
  { onEvent, signal } = {},
) {
  const headers = await resolveHeaders(
    getToken,
    {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    { skipCache: true },
  );

  const payload = { message, voiceInitiated };
  if (Array.isArray(history) && history.length > 0) {
    payload.history = history;
  }

  const res = await fetch(buildUrl('/api/chat'), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  await readSseStream(res, (frame) => {
    if (typeof onEvent === 'function') onEvent(frame);
  });
}

/**
 * Connects to GET /api/orders/:id/stream using fetch + SSE with Last-Event-ID
 * reconnect until terminal status (DELIVERED/CANCELLED) or abort.
 */
export function subscribeOrderStream(
  getToken,
  orderId,
  { onStatus, onConnectionChange, onError, signal } = {},
) {
  let stopped = false;
  let lastEventId = null;
  let retryDelayMs = 1500;
  let retryTimer = null;

  const isTerminal = (status) => status === 'DELIVERED' || status === 'CANCELLED';

  const stop = () => {
    stopped = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  if (signal) {
    if (signal.aborted) {
      stop();
      return stop;
    }
    signal.addEventListener('abort', stop, { once: true });
  }

  const connect = async () => {
    if (stopped) return;
    onConnectionChange?.('connecting');

    try {
      const headers = await resolveHeaders(getToken, {
        Accept: 'text/event-stream',
        ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}),
      });

      const res = await fetch(buildUrl(`/api/orders/${encodeURIComponent(orderId)}/stream`), {
        method: 'GET',
        headers,
        signal,
      });

      if (!res.ok) {
        const err = await parseErrorResponse(res);
        if (err.status === 401 || err.status === 403 || err.status === 404) {
          onConnectionChange?.('closed');
          onError?.(err);
          stop();
          return;
        }
        throw err;
      }

      retryDelayMs = 1500;
      onConnectionChange?.('live');

      let sawTerminal = false;
      await readSseStream(res, (frame) => {
        if (frame.id) lastEventId = frame.id;
        if (frame.event === 'status' || frame.event === 'message') {
          onStatus?.(frame.data, frame.id);
          const nextStatus = frame.data?.status || frame.data?.order?.status;
          if (isTerminal(nextStatus)) {
            sawTerminal = true;
          }
        }
      });

      if (sawTerminal || stopped) {
        onConnectionChange?.('complete');
        stop();
        return;
      }
    } catch (err) {
      if (stopped || err?.name === 'AbortError') {
        return;
      }
      onConnectionChange?.('reconnecting');
      onError?.(err);
    }

    if (!stopped) {
      const delay = retryDelayMs;
      retryDelayMs = Math.min(10000, Math.round(retryDelayMs * 1.6));
      retryTimer = setTimeout(connect, delay);
    }
  };

  connect();
  return stop;
}
