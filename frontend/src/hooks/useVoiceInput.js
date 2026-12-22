import { useCallback, useEffect, useRef, useState } from 'react';

function getRecognitionCtor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function friendlyRecognitionError(code) {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission denied. Allow mic access in browser settings (or type below).';
    case 'no-speech':
      return 'No speech detected. Click the mic and try again.';
    case 'audio-capture':
      return 'No microphone found. Check your audio input device.';
    case 'network':
      return 'Voice recognition network error. Incognito or offline browsers may block speech services — you can still type.';
    case 'aborted':
      return null;
    default:
      return 'Voice input stopped unexpectedly. You can keep typing or retry.';
  }
}

/**
 * Browser Web Speech API input hook.
 * Strictly explicit click-to-talk; fills an editable transcript via callbacks
 * and never auto-places orders.
 */
export function useVoiceInput({ lang = 'en-IN', onTranscript, onBeforeStart } = {}) {
  const [supported] = useState(() => Boolean(getRecognitionCtor()));
  const [isListening, setIsListening] = useState(false);
  const [interimText, setInterimText] = useState('');
  const [error, setError] = useState(null);

  const recognitionRef = useRef(null);
  const onTranscriptRef = useRef(onTranscript);
  const onBeforeStartRef = useRef(onBeforeStart);

  onTranscriptRef.current = onTranscript;
  onBeforeStartRef.current = onBeforeStart;

  const stop = useCallback(() => {
    const rec = recognitionRef.current;
    if (rec) {
      try {
        rec.stop();
      } catch {
        // Ignore stop when already ended.
      }
    }
    setIsListening(false);
    setInterimText('');
  }, []);

  const abort = useCallback(() => {
    const rec = recognitionRef.current;
    if (rec) {
      try {
        rec.abort();
      } catch {
        // Ignore abort when already ended.
      }
      recognitionRef.current = null;
    }
    setIsListening(false);
    setInterimText('');
  }, []);

  const start = useCallback(() => {
    const Ctor = getRecognitionCtor();
    if (!Ctor) {
      setError('Voice input is not supported in this browser. Try Chrome/Edge or type below.');
      return;
    }

    setError(null);
    setInterimText('');
    onBeforeStartRef.current?.();
    abort();

    try {
      const recognition = new Ctor();
      recognition.lang = lang;
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      recognition.onstart = () => {
        setIsListening(true);
        setError(null);
      };

      recognition.onresult = (event) => {
        let finalChunk = '';
        let interimChunk = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const text = result?.[0]?.transcript || '';
          if (result.isFinal) {
            finalChunk += text;
          } else {
            interimChunk += text;
          }
        }
        setInterimText(interimChunk.trim());
        if (finalChunk.trim()) {
          onTranscriptRef.current?.(finalChunk.trim(), true);
          setInterimText('');
        }
      };

      recognition.onerror = (event) => {
        const msg = friendlyRecognitionError(event?.error);
        if (msg) setError(msg);
        setIsListening(false);
        setInterimText('');
      };

      recognition.onend = () => {
        setIsListening(false);
        setInterimText('');
        recognitionRef.current = null;
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch {
      setIsListening(false);
      setError('Could not start voice recognition in this browser mode. Please type instead.');
    }
  }, [lang, abort]);

  const toggle = useCallback(() => {
    if (isListening) {
      stop();
    } else {
      start();
    }
  }, [isListening, start, stop]);

  const clearError = useCallback(() => setError(null), []);

  useEffect(() => {
    return () => {
      abort();
    };
  }, [abort]);

  return {
    supported,
    isListening,
    interimText,
    error,
    start,
    stop,
    abort,
    toggle,
    clearError,
  };
}
