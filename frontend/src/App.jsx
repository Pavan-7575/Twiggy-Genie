import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Loader2,
  MessageSquare,
  ShoppingBag,
  Wrench,
} from 'lucide-react';
import {
  cancelOrder as apiCancelOrder,
  clearCart as apiClearCart,
  clearChatHistory as apiClearChatHistory,
  getCart,
  getChatHistory,
  getHealth,
  getOrder,
  getProfile,
  getSuggestions,
  getUsuals,
  listOrders,
  mutateCartItem,
  placeOrder as apiPlaceOrder,
  previewOrder as apiPreviewOrder,
  streamChat,
  subscribeOrderStream,
  updateProfile,
} from './lib/api.js';
import {
  normalizeCart,
  normalizeOrder,
  normalizePreview,
  normalizeProfile,
} from './lib/format.js';
import { useSession } from './lib/session.jsx';
import { Header } from './components/Header.jsx';
import { AuthGate } from './components/AuthGate.jsx';
import { ProfileModal } from './components/ProfileModal.jsx';
import { SuggestionsBar } from './components/SuggestionsBar.jsx';
import { ToolTracePanel } from './components/ToolTracePanel.jsx';
import { ChatPanel } from './components/ChatPanel.jsx';
import { CartPanel } from './components/CartPanel.jsx';

function makeId(prefix = 'id') {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function hydrateChatHistory(raw) {
  const arr = Array.isArray(raw?.messages) ? raw.messages : Array.isArray(raw) ? raw : [];
  const messages = [];
  const traces = [];

  for (const row of arr) {
    if (!row || !row.role || row.role === 'tool') continue;
    messages.push({
      id: row.id || makeId('hist'),
      role: row.role === 'user' ? 'user' : 'assistant',
      content: row.content || '',
      createdAt: row.createdAt || row.created_at || null,
    });

    const rowTraces = row.toolTraces || row.tool_traces;
    if (Array.isArray(rowTraces)) {
      for (const t of rowTraces) {
        if (!t?.name) continue;
        const isErr = Boolean(
          t.ok === false || t.error || t.isError || t.status === 'error',
        );
        traces.push({
          id: t.id || makeId('trace'),
          name: t.name,
          args: t.args ?? t.arguments ?? null,
          result: t.data ?? t.result ?? t.error ?? null,
          status: isErr ? 'error' : 'ok',
          durationMs: t.durationMs ?? t.duration_ms ?? null,
          summary: typeof t.summary === 'string' ? t.summary : null,
          untrustedData: Boolean(t.untrustedData),
        });
      }
    }
  }

  return { messages, traces };
}

export default function App() {
  const { isLoaded, isAuthenticated, authMode, getToken, signOutEval } = useSession();

  const [serverStatus, setServerStatus] = useState('checking');
  const [profile, setProfile] = useState(null);
  const [cart, setCart] = useState(() => normalizeCart(null));
  const [preview, setPreview] = useState(null);
  const [orders, setOrders] = useState([]);
  const [activeOrderId, setActiveOrderId] = useState(null);
  const [orderStreamStates, setOrderStreamStates] = useState({});
  const [usuals, setUsuals] = useState([]);
  const [suggestionsData, setSuggestionsData] = useState(null);
  const [messages, setMessages] = useState([]);
  const [traces, setTraces] = useState([]);
  const [latestAssistantReply, setLatestAssistantReply] = useState(null);

  const [profileOpen, setProfileOpen] = useState(false);
  const [traceCollapsed, setTraceCollapsed] = useState(false);
  const [rightTab, setRightTab] = useState('cart');
  const [mobileTab, setMobileTab] = useState('chat');

  const [streaming, setStreaming] = useState(false);
  const [cartBusy, setCartBusy] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [placeOrderBusy, setPlaceOrderBusy] = useState(false);
  const [toast, setToast] = useState(null);

  const chatAbortRef = useRef(null);
  const orderStreamCleanupRef = useRef(new Map());
  const toastTimerRef = useRef(null);
  const workspaceRetryTimerRef = useRef(null);
  const sessionGenRef = useRef(0);
  const loadedSessionKeyRef = useRef(null);
  const streamingRef = useRef(false);
  streamingRef.current = streaming;

  const showToast = useCallback((message, tone = 'info') => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ message, tone, id: Date.now() });
    toastTimerRef.current = setTimeout(() => setToast(null), 3600);
  }, []);

  const stopAllOrderStreams = useCallback(() => {
    for (const stop of orderStreamCleanupRef.current.values()) {
      try {
        stop();
      } catch {
        // Ignore cleanup errors.
      }
    }
    orderStreamCleanupRef.current.clear();
  }, []);

  const resetLocalState = useCallback(() => {
    sessionGenRef.current += 1;
    if (workspaceRetryTimerRef.current) {
      clearTimeout(workspaceRetryTimerRef.current);
      workspaceRetryTimerRef.current = null;
    }
    chatAbortRef.current?.abort();
    stopAllOrderStreams();
    setProfile(null);
    setCart(normalizeCart(null));
    setPreview(null);
    setOrders([]);
    setActiveOrderId(null);
    setOrderStreamStates({});
    setUsuals([]);
    setSuggestionsData(null);
    setMessages([]);
    setTraces([]);
    setLatestAssistantReply(null);
    setRightTab('cart');
    setMobileTab('chat');
  }, [stopAllOrderStreams]);

  // Health check (lightweight GET /health — zero DB load)
  useEffect(() => {
    let active = true;
    const check = async () => {
      try {
        await getHealth();
        if (active) setServerStatus('online');
      } catch {
        if (active) setServerStatus('offline');
      }
    };
    check();
    return () => {
      active = false;
    };
  }, []);

  const upsertOrder = useCallback((incomingOrder) => {
    const normalized = normalizeOrder(incomingOrder);
    if (!normalized) return null;
    setOrders((prev) => {
      const idx = prev.findIndex((o) => o.id === normalized.id);
      if (idx === -1) return [normalized, ...prev];
      const next = [...prev];
      next[idx] = {
        ...next[idx],
        ...normalized,
        items: normalized.items.length > 0 ? normalized.items : next[idx].items,
        events: normalized.events.length > 0 ? normalized.events : next[idx].events,
      };
      return next;
    });
    return normalized;
  }, []);

  const watchOrderStream = useCallback(
    (orderId) => {
      if (!orderId || orderStreamCleanupRef.current.has(orderId)) return;
      const controller = new AbortController();
      const unsubscribe = subscribeOrderStream(getToken, orderId, {
        signal: controller.signal,
        onConnectionChange: (state) => {
          setOrderStreamStates((prev) => ({ ...prev, [orderId]: state }));
        },
        onStatus: (payload) => {
          const updated = upsertOrder(payload);
          if (updated && (updated.status === 'DELIVERED' || updated.status === 'CANCELLED')) {
            setOrderStreamStates((prev) => ({ ...prev, [orderId]: 'complete' }));
            const cleanup = orderStreamCleanupRef.current.get(orderId);
            orderStreamCleanupRef.current.delete(orderId);
            cleanup?.();
          }
        },
      });

      orderStreamCleanupRef.current.set(orderId, () => {
        controller.abort();
        unsubscribe();
      });
    },
    [getToken, upsertOrder],
  );

  const loadWorkspaceData = useCallback(async (attempt = 0) => {
    if (!isAuthenticated) return;
    const gen = sessionGenRef.current;
    const tokenOpts = attempt > 0 && authMode === 'clerk' ? { skipCache: true } : undefined;
    const scopedGetToken = tokenOpts ? (opts) => getToken(opts ?? tokenOpts) : getToken;

    try {
      const [profRes, cartRes, ordersRes, histRes, usualsRes, sugRes] =
        await Promise.allSettled([
          getProfile(scopedGetToken),
          getCart(scopedGetToken),
          listOrders(scopedGetToken),
          getChatHistory(scopedGetToken),
          getUsuals(scopedGetToken),
          getSuggestions(scopedGetToken),
        ]);

      if (gen !== sessionGenRef.current) return;

      if (profRes.status === 'rejected') {
        const status = profRes.reason?.status;
        if (status === 401 && authMode === 'eval') {
          signOutEval();
          resetLocalState();
          showToast('Session token expired or invalid. Please launch a new demo session.', 'error');
          return;
        }
        // Retry transient startup/network/401-refresh hiccups so recommendations & profile load cleanly.
        const isRetryable = !status || status >= 500 || status === 401;
        if (isRetryable && attempt < 3) {
          const delayMs = 1000 * Math.pow(2, attempt);
          if (workspaceRetryTimerRef.current) clearTimeout(workspaceRetryTimerRef.current);
          workspaceRetryTimerRef.current = setTimeout(() => {
            workspaceRetryTimerRef.current = null;
            if (gen === sessionGenRef.current) loadWorkspaceData(attempt + 1);
          }, delayMs);
          return;
        }
      }

      if (profRes.status === 'fulfilled') setProfile(normalizeProfile(profRes.value));
      if (cartRes.status === 'fulfilled') setCart(normalizeCart(cartRes.value));
      if (ordersRes.status === 'fulfilled') {
        const rawList = Array.isArray(ordersRes.value?.orders)
          ? ordersRes.value.orders
          : Array.isArray(ordersRes.value)
            ? ordersRes.value
            : [];
        const normalizedOrders = rawList.map(normalizeOrder).filter(Boolean);
        setOrders(normalizedOrders);
        if (normalizedOrders.length > 0) {
          setActiveOrderId((prev) => prev || normalizedOrders[0].id);
          const active = normalizedOrders.find(
            (o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED',
          );
          if (active) watchOrderStream(active.id);
        }
      }
      if (histRes.status === 'fulfilled' && !streamingRef.current) {
        const hydrated = hydrateChatHistory(histRes.value);
        setMessages((prev) => (prev.length === 0 ? hydrated.messages : prev));
        if (hydrated.traces.length > 0) {
          setTraces((prev) => (prev.length === 0 ? hydrated.traces : prev));
        }
      }
      if (usualsRes.status === 'fulfilled') {
        setUsuals(
          Array.isArray(usualsRes.value?.usuals)
            ? usualsRes.value.usuals
            : Array.isArray(usualsRes.value)
              ? usualsRes.value
              : [],
        );
      }
      if (sugRes.status === 'fulfilled') {
        setSuggestionsData(sugRes.value || null);
      }
      setServerStatus('online');
    } catch (err) {
      if (gen !== sessionGenRef.current) return;
      if (attempt < 3) {
        const delayMs = 1000 * Math.pow(2, attempt);
        if (workspaceRetryTimerRef.current) clearTimeout(workspaceRetryTimerRef.current);
        workspaceRetryTimerRef.current = setTimeout(() => {
          workspaceRetryTimerRef.current = null;
          if (gen === sessionGenRef.current) loadWorkspaceData(attempt + 1);
        }, delayMs);
        return;
      }
      showToast(err?.message || 'Could not load workspace data.', 'error');
    }
  }, [isAuthenticated, getToken, authMode, signOutEval, resetLocalState, showToast, watchOrderStream]);

  useEffect(() => {
    if (isAuthenticated) {
      const sessionKey = `${authMode}:authenticated`;
      if (loadedSessionKeyRef.current !== sessionKey) {
        loadedSessionKeyRef.current = sessionKey;
        loadWorkspaceData();
      }
    } else {
      loadedSessionKeyRef.current = null;
      resetLocalState();
    }
  }, [isAuthenticated, authMode, loadWorkspaceData, resetLocalState]);

  useEffect(() => {
    return () => {
      if (workspaceRetryTimerRef.current) clearTimeout(workspaceRetryTimerRef.current);
      chatAbortRef.current?.abort();
      stopAllOrderStreams();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, [stopAllOrderStreams]);

  // Keep selected active order subscribed when non-terminal.
  useEffect(() => {
    if (!activeOrderId) return;
    const target = orders.find((o) => o.id === activeOrderId);
    if (target && target.status !== 'DELIVERED' && target.status !== 'CANCELLED') {
      watchOrderStream(target.id);
    }
  }, [activeOrderId, orders, watchOrderStream]);

  const trackedOrdersById = useMemo(() => {
    const map = {};
    for (const o of orders) map[o.id] = o;
    return map;
  }, [orders]);

  const activeOrder = activeOrderId ? trackedOrdersById[activeOrderId] || null : orders[0] || null;

  const refreshCart = useCallback(async () => {
    try {
      const next = await getCart(getToken);
      setCart(normalizeCart(next));
    } catch {
      // Soft refresh failure.
    }
  }, [getToken]);

  const refreshSuggestionsAndUsuals = useCallback(async () => {
    const [uRes, sRes] = await Promise.allSettled([
      getUsuals(getToken),
      getSuggestions(getToken),
    ]);
    if (uRes.status === 'fulfilled') {
      setUsuals(Array.isArray(uRes.value?.usuals) ? uRes.value.usuals : []);
    }
    if (sRes.status === 'fulfilled') {
      setSuggestionsData(sRes.value || null);
    }
  }, [getToken]);

  const handleSaveProfile = async (patch) => {
    const updated = await updateProfile(getToken, patch);
    setProfile(normalizeProfile(updated));
    showToast('Profile & safety preferences saved.', 'success');
    await Promise.all([refreshCart(), refreshSuggestionsAndUsuals()]);
    setPreview(null);
    setMessages((prev) =>
      prev.map((m) => (m.preview ? { ...m, preview: null } : m)),
    );
  };

  const handleUpdateItemQty = async (dishId, nextQty) => {
    setCartBusy(true);
    try {
      const res = await mutateCartItem(getToken, {
        dish_id: dishId,
        quantity: Math.max(0, nextQty),
        mode: 'set',
      });
      setCart(normalizeCart(res));
      if (preview) {
        setPreview(null);
        setMessages((prev) =>
          prev.map((m) => (m.preview ? { ...m, preview: null } : m)),
        );
        showToast('Cart updated — previous order preview invalidated.', 'info');
      }
    } catch (err) {
      showToast(err?.message || 'Could not update cart item.', 'error');
    } finally {
      setCartBusy(false);
    }
  };

  const handleClearCart = async () => {
    setCartBusy(true);
    try {
      const res = await apiClearCart(getToken);
      setCart(normalizeCart(res));
      setPreview(null);
      setMessages((prev) =>
        prev.map((m) => (m.preview ? { ...m, preview: null } : m)),
      );
      showToast('Cart cleared.', 'info');
    } catch (err) {
      showToast(err?.message || 'Could not clear cart.', 'error');
    } finally {
      setCartBusy(false);
    }
  };

  const handlePreviewOrder = async () => {
    setPreviewBusy(true);
    try {
      const res = await apiPreviewOrder(getToken);
      const norm = normalizePreview(res);
      if (norm) {
        setPreview(norm);
        setRightTab('cart');
      }
    } catch (err) {
      showToast(err?.message || 'Could not generate order preview.', 'error');
    } finally {
      setPreviewBusy(false);
    }
  };

  const handlePlaceOrder = async (payload) => {
    setPlaceOrderBusy(true);
    try {
      const res = await apiPlaceOrder(getToken, payload);
      const placed = upsertOrder(res);
      setPreview(null);
      setCart(normalizeCart(null));
      await refreshCart();
      refreshSuggestionsAndUsuals();
      if (placed) {
        setActiveOrderId(placed.id);
        setRightTab('orders');
        watchOrderStream(placed.id);
        setMessages((prev) => [
          ...prev.map((m) => (m.preview ? { ...m, preview: null } : m)),
          {
            id: makeId('ord-msg'),
            role: 'assistant',
            content: `Order placed with **${placed.restaurantName}**! Tracking live updates below.`,
            order: placed,
            createdAt: placed.placedAt || new Date().toISOString(),
          },
        ]);
        showToast('Order placed! Tracking live updates.', 'success');
      }
    } catch (err) {
      showToast(err?.message || 'Order placement blocked.', 'error');
      throw err;
    } finally {
      setPlaceOrderBusy(false);
    }
  };

  const handleSelectOrder = async (orderId) => {
    setActiveOrderId(orderId);
    try {
      const detail = await getOrder(getToken, orderId);
      const norm = upsertOrder(detail);
      if (norm && norm.status !== 'DELIVERED' && norm.status !== 'CANCELLED') {
        watchOrderStream(norm.id);
      }
    } catch {
      // Keep cached summary if fetch fails.
    }
  };

  const handleCancelOrder = async (orderId) => {
    const res = await apiCancelOrder(getToken, orderId);
    const updated = upsertOrder(res);
    const stop = orderStreamCleanupRef.current.get(orderId);
    if (stop) {
      stop();
      orderStreamCleanupRef.current.delete(orderId);
    }
    setOrderStreamStates((prev) => ({ ...prev, [orderId]: 'complete' }));
    showToast(`Order cancelled.`, 'info');
    return updated;
  };

  const handleClearChatHistory = async () => {
    try {
      await apiClearChatHistory(getToken);
      setMessages([]);
      setTraces([]);
      showToast('Chat history cleared.', 'info');
    } catch (err) {
      showToast(err?.message || 'Could not clear chat history.', 'error');
    }
  };

  const handleStopStreaming = () => {
    chatAbortRef.current?.abort();
    chatAbortRef.current = null;
    setStreaming(false);
  };

  const handleSendMessage = async (text, { voiceInitiated = false } = {}) => {
    if (streaming || !text.trim()) return;
    const nowIso = new Date().toISOString();
    const userMsg = {
      id: makeId('usr'),
      role: 'user',
      content: text,
      voiceInitiated,
      createdAt: nowIso,
    };
    const assistantMsgId = makeId('ast');

    setMessages((prev) => [
      ...prev,
      userMsg,
      {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        streaming: true,
        createdAt: nowIso,
      },
    ]);
    setStreaming(true);

    const controller = new AbortController();
    chatAbortRef.current = controller;

    let assistantBuffer = '';
    const activeToolIdsByName = new Map();

    try {
      // Omit inline history so backend loads authoritative DB messages + toolTraces.
      await streamChat(
        getToken,
        { message: text, voiceInitiated },
        {
          signal: controller.signal,
          onEvent: ({ event, data }) => {
            if (event === 'token') {
              const delta =
                typeof data === 'string'
                  ? data
                  : data?.delta ?? data?.token ?? data?.text ?? data?.content ?? '';
              if (delta) {
                assistantBuffer += delta;
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantMsgId ? { ...m, content: assistantBuffer } : m,
                  ),
                );
              }
            } else if (event === 'tool_start') {
              const name = data?.name || data?.tool || 'tool';
              const id = data?.id || data?.callId || makeId('trace');
              activeToolIdsByName.set(name, id);
              setTraces((prev) => [
                {
                  id,
                  name,
                  args: data?.args ?? data?.arguments ?? {},
                  result: null,
                  status: 'running',
                  startedAt: Date.now(),
                },
                ...prev,
              ]);
            } else if (event === 'tool_result') {
              const name = data?.name || data?.tool || 'tool';
              const id = data?.id || data?.callId || activeToolIdsByName.get(name);
              const isErr = Boolean(
                data?.ok === false ||
                  data?.error ||
                  data?.isError ||
                  data?.status === 'error',
              );
              const payloadResult =
                data && Object.prototype.hasOwnProperty.call(data, 'data')
                  ? data.data
                  : data?.result ?? data?.error ?? data;
              const summaryText =
                typeof data?.summary === 'string' ? data.summary : null;
              setTraces((prev) => {
                const idx = prev.findIndex((t) => (id ? t.id === id : t.name === name && t.status === 'running'));
                if (idx === -1) {
                  return [
                    {
                      id: id || makeId('trace'),
                      name,
                      args: data?.args ?? data?.arguments ?? null,
                      result: payloadResult,
                      status: isErr ? 'error' : 'ok',
                      durationMs: data?.durationMs ?? data?.duration_ms ?? null,
                      summary: summaryText,
                      untrustedData: Boolean(data?.untrustedData),
                    },
                    ...prev,
                  ];
                }
                const next = [...prev];
                const existing = next[idx];
                next[idx] = {
                  ...existing,
                  result: payloadResult,
                  status: isErr ? 'error' : 'ok',
                  durationMs:
                    data?.durationMs ??
                    data?.duration_ms ??
                    (existing.startedAt ? Date.now() - existing.startedAt : null),
                  summary: summaryText ?? existing.summary,
                  untrustedData: Boolean(data?.untrustedData || existing.untrustedData),
                };
                return next;
              });
            } else if (event === 'cart_updated') {
              setMessages((prev) =>
                prev.map((m) => (m.preview ? { ...m, preview: null } : m)),
              );
              if (data && (data.items || data.cart)) {
                setCart(normalizeCart(data));
                setPreview(null);
              } else {
                refreshCart();
              }
            } else if (event === 'preview_ready') {
              const normPreview = normalizePreview(data);
              if (normPreview) {
                setPreview(normPreview);
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantMsgId ? { ...m, preview: normPreview } : m,
                  ),
                );
              }
            } else if (event === 'order_placed') {
              const normOrder = upsertOrder(data);
              if (normOrder) {
                setPreview(null);
                setCart(normalizeCart(null));
                refreshCart();
                refreshSuggestionsAndUsuals();
                setActiveOrderId(normOrder.id);
                watchOrderStream(normOrder.id);
                setMessages((prev) =>
                  prev.map((m) => {
                    const cleared = m.preview ? { ...m, preview: null } : m;
                    return cleared.id === assistantMsgId
                      ? { ...cleared, order: normOrder }
                      : cleared;
                  }),
                );
              }
            } else if (event === 'error') {
              const errMsg =
                typeof data === 'string'
                  ? data
                  : data?.message || data?.error || 'Something went wrong.';
              assistantBuffer = assistantBuffer || errMsg;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, content: assistantBuffer, streaming: false, error: true }
                    : m,
                ),
              );
            } else if (event === 'done') {
              const finalText =
                data?.message || data?.content || data?.reply || assistantBuffer;
              if (finalText) assistantBuffer = finalText;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, content: assistantBuffer, streaming: false }
                    : m,
                ),
              );
            }
          },
        },
      );

      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                content: assistantBuffer || m.content || 'Done.',
                streaming: false,
              }
            : m,
        ),
      );

      if (assistantBuffer) {
        setLatestAssistantReply({
          id: assistantMsgId,
          content: assistantBuffer,
          voiceInitiated,
        });
      }
    } catch (err) {
      if (err?.name === 'AbortError') {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? { ...m, content: assistantBuffer || 'Stopped.', streaming: false }
              : m,
          ),
        );
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? {
                  ...m,
                  content: err?.message || 'Failed to reach Twiggy Genie chat stream.',
                  streaming: false,
                  error: true,
                }
              : m,
          ),
        );
        showToast(err?.message || 'Chat stream failed.', 'error');
      }
    } finally {
      chatAbortRef.current = null;
      setStreaming(false);
    }
  };

  if (!isLoaded) {
    return (
      <div className="error-boundary">
        <div className="error-boundary-card">
          <Loader2 size={28} className="spin" color="var(--accent-saffron)" aria-hidden="true" />
          <p style={{ margin: 0, color: 'var(--ink-secondary)' }}>Loading Twiggy Genie…</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <AuthGate onAuthenticated={() => showToast('Session connected.', 'success')} />;
  }

  return (
    <div className="app-shell">
      <a href="#main-chat" className="skip-link">
        Skip to chat
      </a>

      <Header
        profile={profile}
        serverStatus={serverStatus}
        onOpenProfile={() => setProfileOpen(true)}
        onResetSession={resetLocalState}
      />

      <SuggestionsBar
        suggestionsData={suggestionsData}
        usuals={usuals}
        onSelectPrompt={(prompt) => {
          setMobileTab('chat');
          handleSendMessage(prompt, { voiceInitiated: false });
        }}
      />

      <div className={`workspace ${traceCollapsed ? 'trace-collapsed' : ''}`}>
        <ToolTracePanel
          traces={traces}
          collapsed={traceCollapsed}
          mobileActive={mobileTab === 'trace'}
          onToggleCollapse={() => setTraceCollapsed((prev) => !prev)}
          onClear={() => setTraces([])}
        />

        <ChatPanel
          messages={messages}
          streaming={streaming}
          mobileActive={mobileTab === 'chat'}
          onSendMessage={handleSendMessage}
          onStopStreaming={handleStopStreaming}
          onClearHistory={handleClearChatHistory}
          onConfirmPreview={handlePlaceOrder}
          onRefreshPreview={handlePreviewOrder}
          placeOrderBusy={placeOrderBusy}
          onCancelOrder={handleCancelOrder}
          trackedOrdersById={trackedOrdersById}
          orderStreamStates={orderStreamStates}
          latestAssistantReply={latestAssistantReply}
          onAutoSpeakConsumed={() => setLatestAssistantReply(null)}
        />

        <CartPanel
          activeTab={rightTab}
          onTabChange={setRightTab}
          cart={cart}
          preview={preview}
          orders={orders}
          activeOrder={activeOrder}
          orderStreamState={activeOrder ? orderStreamStates[activeOrder.id] || 'idle' : 'idle'}
          profile={profile}
          mobileActive={mobileTab === 'cart'}
          cartBusy={cartBusy}
          previewBusy={previewBusy}
          placeOrderBusy={placeOrderBusy}
          onUpdateItemQty={handleUpdateItemQty}
          onClearCart={handleClearCart}
          onPreviewOrder={handlePreviewOrder}
          onPlaceOrder={handlePlaceOrder}
          onDismissPreview={() => setPreview(null)}
          onSelectOrder={handleSelectOrder}
          onCancelOrder={handleCancelOrder}
        />
      </div>

      <nav className="mobile-nav" aria-label="Workspace sections">
        <button
          type="button"
          className={`mobile-nav-btn ${mobileTab === 'chat' ? 'active' : ''}`}
          aria-current={mobileTab === 'chat' ? 'page' : undefined}
          onClick={() => setMobileTab('chat')}
        >
          <MessageSquare size={18} aria-hidden="true" />
          <span>Chat</span>
        </button>
        <button
          type="button"
          className={`mobile-nav-btn ${mobileTab === 'trace' ? 'active' : ''}`}
          aria-current={mobileTab === 'trace' ? 'page' : undefined}
          onClick={() => setMobileTab('trace')}
        >
          <Wrench size={18} aria-hidden="true" />
          <span>Trace</span>
          {traces.length > 0 && <span className="mobile-badge tabular">{traces.length}</span>}
        </button>
        <button
          type="button"
          className={`mobile-nav-btn ${mobileTab === 'cart' ? 'active' : ''}`}
          aria-current={mobileTab === 'cart' ? 'page' : undefined}
          onClick={() => setMobileTab('cart')}
        >
          <ShoppingBag size={18} aria-hidden="true" />
          <span>Cart &amp; Orders</span>
          {cart.itemCount > 0 && <span className="mobile-badge tabular">{cart.itemCount}</span>}
        </button>
      </nav>

      <ProfileModal
        open={profileOpen}
        profile={profile}
        onClose={() => setProfileOpen(false)}
        onSave={handleSaveProfile}
      />

      {toast && (
        <div className="toast-container" aria-live="polite">
          <div className={`toast ${toast.tone}`}>{toast.message}</div>
        </div>
      )}
    </div>
  );
}
