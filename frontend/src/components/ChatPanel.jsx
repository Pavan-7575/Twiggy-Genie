import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Loader2,
  Mic,
  MicOff,
  Send,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { QUICK_PROMPTS } from '../lib/constants.js';
import { SafeMarkdown } from '../lib/markdown.jsx';
import { formatTimeShort } from '../lib/format.js';
import { useVoiceInput } from '../hooks/useVoiceInput.js';
import { useVoiceOutput } from '../hooks/useVoiceOutput.js';
import { OrderPreviewCard } from './CartPanel.jsx';
import { OrderTrackingCard } from './OrderTrackingCard.jsx';

export function ChatPanel({
  messages,
  streaming,
  mobileActive,
  onSendMessage,
  onStopStreaming,
  onClearHistory,
  onConfirmPreview,
  onRefreshPreview,
  placeOrderBusy,
  onCancelOrder,
  trackedOrdersById,
  orderStreamStates,
  latestAssistantReply,
  onAutoSpeakConsumed,
}) {
  const [input, setInput] = useState('');
  const [voiceLang, setVoiceLang] = useState('en-IN');
  const [voiceInitiatedDraft, setVoiceInitiatedDraft] = useState(false);
  const [autoSpeakVoiceTurns, setAutoSpeakVoiceTurns] = useState(true);

  const endRef = useRef(null);
  const textareaRef = useRef(null);
  const abortVoiceRef = useRef(() => {});

  const voiceOut = useVoiceOutput({
    onSpeakStart: () => abortVoiceRef.current?.(),
  });

  const voiceIn = useVoiceInput({
    lang: voiceLang,
    onBeforeStart: () => {
      voiceOut.cancel();
    },
    onTranscript: (text) => {
      setInput((prev) => {
        const joined = prev.trim() ? `${prev.trim()} ${text}` : text;
        return joined;
      });
      setVoiceInitiatedDraft(true);
      textareaRef.current?.focus();
    },
  });

  abortVoiceRef.current = voiceIn.abort;

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: streaming ? 'auto' : 'smooth' });
  }, [messages, streaming]);

  const voiceOutSpeak = voiceOut.speak;
  const voiceOutEnabled = voiceOut.enabled;

  // Speak completed assistant replies when TTS toggle is enabled OR for voice-initiated turns.
  useEffect(() => {
    if (!latestAssistantReply?.id || !latestAssistantReply?.content) return;
    const shouldSpeak =
      voiceOutEnabled || (latestAssistantReply.voiceInitiated && autoSpeakVoiceTurns);
    if (shouldSpeak) {
      voiceOutSpeak(latestAssistantReply.content, {
        voiceInitiated: Boolean(latestAssistantReply.voiceInitiated && autoSpeakVoiceTurns),
      });
    }
    onAutoSpeakConsumed?.(latestAssistantReply.id);
  }, [latestAssistantReply, voiceOutEnabled, voiceOutSpeak, autoSpeakVoiceTurns, onAutoSpeakConsumed]);

  // Auto-resize composer textarea.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(120, el.scrollHeight)}px`;
  }, [input]);

  const submitMessage = (text, voiceInitiated = false) => {
    const trimmed = String(text || '').trim();
    if (!trimmed || streaming) return;
    if (voiceIn.isListening) voiceIn.stop();
    setInput('');
    setVoiceInitiatedDraft(false);
    onSendMessage?.(trimmed, { voiceInitiated });
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    submitMessage(input, voiceInitiatedDraft);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitMessage(input, voiceInitiatedDraft);
    }
  };

  return (
    <main
      id="main-chat"
      className={`panel-card ${mobileActive ? 'mobile-active' : ''}`}
      aria-label="Conversation with Twiggy Genie"
    >
      <div className="panel-header">
        <div className="panel-title-wrap">
          <Bot size={16} strokeWidth={1.5} color="var(--ink-secondary)" aria-hidden="true" />
          <h1 className="panel-title">Twiggy Genie</h1>
          <span className="tag-quiet">EN · Hinglish · हिं</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {voiceOut.isSpeaking && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={voiceOut.cancel}
              aria-label="Stop speaking response"
            >
              <Square size={12} aria-hidden="true" />
              <span>Stop audio</span>
            </button>
          )}
          {messages.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onClearHistory}
              disabled={streaming}
              aria-label="Clear chat history"
            >
              <Trash2 size={13} aria-hidden="true" />
              <span>Clear</span>
            </button>
          )}
        </div>
      </div>

      <div className="chat-messages" aria-live="polite" aria-relevant="additions text">
        {messages.length === 0 ? (
          <div className="chat-empty">
            <div className="chat-empty-icon" aria-hidden="true">
              <Bot size={26} />
            </div>
            <h2>What are you craving today?</h2>
            <p>
              Ask in English, Hinglish, or Hindi. Every restaurant search, menu filter, cart
              update, preview, and order placement is executed through authenticated MCP tools.
            </p>
            <div className="prompt-chips-grid">
              {QUICK_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="prompt-chip"
                  onClick={() => submitMessage(prompt, false)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            const isUser = msg.role === 'user';
            const trackedOrder =
              msg.order?.id && trackedOrdersById?.[msg.order.id]
                ? trackedOrdersById[msg.order.id]
                : msg.order;
            const orderStream = trackedOrder?.id
              ? orderStreamStates?.[trackedOrder.id] || 'idle'
              : 'idle';

            return (
              <div key={msg.id} className={`msg-row ${isUser ? 'user' : 'assistant'}`}>
                <div className="msg-meta">
                  <span>{isUser ? (msg.voiceInitiated ? 'You · Voice' : 'You') : 'Twiggy Genie'}</span>
                  {msg.createdAt && <span className="mono">{formatTimeShort(msg.createdAt)}</span>}
                </div>

                {(msg.content || msg.streaming) && (
                  <div className={`msg-bubble ${msg.error ? 'error' : ''}`}>
                    {isUser ? (
                      <span style={{ whiteSpace: 'pre-wrap' }}>{msg.content}</span>
                    ) : (
                      <>
                        {msg.content ? (
                          <SafeMarkdown text={msg.content} />
                        ) : (
                          msg.streaming && (
                            <span style={{ color: 'var(--ink-muted)', fontSize: 13 }}>
                              Thinking…
                            </span>
                          )
                        )}
                        {msg.streaming && <span className="streaming-cursor" aria-label="Streaming response" />}
                      </>
                    )}
                  </div>
                )}

                {!isUser && !msg.streaming && msg.content && !msg.error && voiceOut.supported && (
                  <div className="msg-actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ padding: '3px 7px', fontSize: 11 }}
                      onClick={() => voiceOut.speak(msg.content, { force: true })}
                      aria-label="Read this message aloud"
                    >
                      <Volume2 size={12} aria-hidden="true" />
                      <span>Listen</span>
                    </button>
                  </div>
                )}

                {msg.preview && (
                  <div className="inline-card-wrap">
                    <OrderPreviewCard
                      preview={msg.preview}
                      busy={placeOrderBusy}
                      onConfirm={onConfirmPreview}
                      onRefreshPreview={onRefreshPreview}
                    />
                  </div>
                )}

                {trackedOrder && (
                  <div className="inline-card-wrap">
                    <OrderTrackingCard
                      order={trackedOrder}
                      streamState={orderStream}
                      onCancel={onCancelOrder}
                      compact={true}
                    />
                  </div>
                )}
              </div>
            );
          })
        )}
        <div ref={endRef} />
      </div>

      <form className="chat-composer-wrap" onSubmit={handleSubmit}>
        {(voiceIn.isListening || voiceIn.error || !voiceIn.supported) && (
          <div
            className={`voice-status-banner ${
              voiceIn.isListening ? 'listening' : voiceIn.error ? 'error' : ''
            }`}
            role="status"
            aria-live="polite"
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
              {voiceIn.isListening ? (
                <Mic size={14} aria-hidden="true" />
              ) : (
                <AlertTriangle size={14} aria-hidden="true" />
              )}
              <span>
                {voiceIn.isListening
                  ? voiceIn.interimText
                    ? `Listening (${voiceLang}): “${voiceIn.interimText}”`
                    : `Listening in ${voiceLang === 'hi-IN' ? 'Hindi (hi-IN)' : 'Indian English (en-IN)'}… speak now, then edit or send.`
                  : voiceIn.error ||
                    'Speech recognition is unavailable in this browser. Type your request below.'}
              </span>
            </div>
            {voiceIn.error && (
              <button
                type="button"
                className="btn btn-ghost btn-icon-sm"
                onClick={voiceIn.clearError}
                aria-label="Dismiss voice notice"
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        <div className="composer-toolbar">
          <div className="composer-controls">
            <div className="lang-toggle" role="group" aria-label="Voice recognition language">
              <button
                type="button"
                className={voiceLang === 'en-IN' ? 'active' : ''}
                aria-pressed={voiceLang === 'en-IN'}
                onClick={() => setVoiceLang('en-IN')}
                title="Indian English & Romanized Hinglish"
              >
                en-IN
              </button>
              <button
                type="button"
                className={voiceLang === 'hi-IN' ? 'active' : ''}
                aria-pressed={voiceLang === 'hi-IN'}
                onClick={() => setVoiceLang('hi-IN')}
                title="Hindi (Devanagari)"
              >
                hi-IN
              </button>
            </div>

            {voiceOut.supported && (
              <>
                <button
                  type="button"
                  className={`btn btn-sm ${voiceOut.enabled ? 'btn-secondary' : 'btn-ghost'}`}
                  onClick={voiceOut.toggleEnabled}
                  aria-pressed={voiceOut.enabled}
                  title="Read assistant replies aloud for typed messages (default OFF)"
                >
                  {voiceOut.enabled ? (
                    <Volume2 size={13} color="var(--accent-saffron)" aria-hidden="true" />
                  ) : (
                    <VolumeX size={13} aria-hidden="true" />
                  )}
                  <span>Read aloud: {voiceOut.enabled ? 'ON' : 'OFF'}</span>
                </button>
                {!voiceOut.enabled && (
                  <button
                    type="button"
                    className={`voice-hint-chip ${autoSpeakVoiceTurns ? 'active' : ''}`}
                    onClick={() => setAutoSpeakVoiceTurns((p) => !p)}
                    aria-pressed={autoSpeakVoiceTurns}
                    title="Toggle automatic read-aloud when you dictate a message via mic"
                  >
                    {autoSpeakVoiceTurns
                      ? 'Auto-speaks voice turns'
                      : 'Voice turns silent'}
                  </button>
                )}
              </>
            )}
          </div>

          <span className="composer-hint">
            Voice fills the box only — orders never auto-place.
          </span>
        </div>

        <div className="composer-box">
          <label htmlFor="chat-input" className="sr-only">
            Message Twiggy Genie
          </label>
          <textarea
            id="chat-input"
            ref={textareaRef}
            className="composer-input"
            rows={1}
            placeholder="Ask for restaurants, dishes, spice level, cart edits, or tracking…"
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              if (!e.target.value.trim()) setVoiceInitiatedDraft(false);
            }}
            onKeyDown={handleKeyDown}
            disabled={streaming}
          />

          <button
            type="button"
            className={`btn btn-secondary btn-icon mic-btn ${voiceIn.isListening ? 'listening' : ''}`}
            onClick={voiceIn.toggle}
            disabled={!voiceIn.supported || streaming}
            aria-label={voiceIn.isListening ? 'Stop voice dictation' : 'Start voice dictation'}
            aria-pressed={voiceIn.isListening}
            title={
              voiceIn.supported
                ? `Click to speak (${voiceLang})`
                : 'Speech recognition not supported in this browser'
            }
          >
            {voiceIn.supported ? (
              voiceIn.isListening ? <MicOff size={16} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />
            ) : (
              <MicOff size={16} aria-hidden="true" />
            )}
          </button>

          {streaming ? (
            <button
              type="button"
              className="btn btn-danger btn-icon"
              onClick={onStopStreaming}
              aria-label="Stop generating response"
              title="Stop streaming"
            >
              <Square size={15} aria-hidden="true" />
            </button>
          ) : (
            <button
              type="submit"
              className="btn btn-primary btn-icon"
              disabled={!input.trim()}
              aria-label="Send message"
              title="Send message"
            >
              {streaming ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <Send size={16} aria-hidden="true" />}
            </button>
          )}
        </div>
      </form>
    </main>
  );
}
