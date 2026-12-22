import { useCallback, useEffect, useRef, useState } from 'react';
import { VOICE_TTS_STORAGE_KEY } from '../lib/constants.js';
import { stripTextForSpeech } from '../lib/format.js';

function isSpeechSynthesisSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
}

function hasDevanagari(text) {
  return /[\u0900-\u097F]/.test(text);
}

function pickBestVoice(voices, targetLang) {
  if (!Array.isArray(voices) || voices.length === 0) return null;
  const lower = targetLang.toLowerCase();
  const prefix = lower.split('-')[0];
  return (
    voices.find((v) => v.lang?.toLowerCase() === lower) ||
    voices.find((v) => v.lang?.toLowerCase().startsWith(`${prefix}-in`)) ||
    voices.find((v) => v.lang?.toLowerCase().startsWith(prefix)) ||
    null
  );
}

function readStoredTtsPref() {
  try {
    return window.localStorage.getItem(VOICE_TTS_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

/**
 * Browser Web Speech Synthesis (read-aloud) hook.
 * Default OFF for typed turns; supports explicit read-aloud toggle and optional
 * auto-speak for voice-initiated turns. Prevents echo loops via onSpeakStart callback.
 */
export function useVoiceOutput({ onSpeakStart } = {}) {
  const [supported] = useState(() => isSpeechSynthesisSupported());
  const [enabled, setEnabled] = useState(() => readStoredTtsPref());
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [voices, setVoices] = useState([]);
  const onSpeakStartRef = useRef(onSpeakStart);
  onSpeakStartRef.current = onSpeakStart;

  useEffect(() => {
    if (!supported) return undefined;
    const loadVoices = () => {
      try {
        setVoices(window.speechSynthesis.getVoices() || []);
      } catch {
        setVoices([]);
      }
    };
    loadVoices();
    window.speechSynthesis.addEventListener?.('voiceschanged', loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', loadVoices);
    };
  }, [supported]);

  const cancel = useCallback(() => {
    if (!supported) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore synthesis cancel failure.
    }
    setIsSpeaking(false);
  }, [supported]);

  const toggleEnabled = useCallback(() => {
    setEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(VOICE_TTS_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage failure.
      }
      if (!next) {
        try {
          window.speechSynthesis?.cancel();
        } catch {
          // Ignore cancel error.
        }
        setIsSpeaking(false);
      }
      return next;
    });
  }, []);

  const speak = useCallback(
    (rawText, { force = false, voiceInitiated = false } = {}) => {
      if (!supported) return false;
      if (!force && !enabled && !voiceInitiated) return false;

      const cleaned = stripTextForSpeech(rawText);
      if (!cleaned) return false;

      try {
        onSpeakStartRef.current?.();
        window.speechSynthesis.cancel();

        const utterance = new SpeechSynthesisUtterance(cleaned);
        const preferredLang = hasDevanagari(cleaned) ? 'hi-IN' : 'en-IN';
        utterance.lang = preferredLang;
        utterance.rate = 1.02;
        const voice = pickBestVoice(voices, preferredLang);
        if (voice) utterance.voice = voice;

        utterance.onstart = () => setIsSpeaking(true);
        utterance.onend = () => setIsSpeaking(false);
        utterance.onerror = () => setIsSpeaking(false);

        window.speechSynthesis.speak(utterance);
        return true;
      } catch {
        setIsSpeaking(false);
        return false;
      }
    },
    [supported, enabled, voices],
  );

  useEffect(() => {
    return () => {
      cancel();
    };
  }, [cancel]);

  return {
    supported,
    enabled,
    isSpeaking,
    toggleEnabled,
    speak,
    cancel,
  };
}
