import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { Show, UserButton, useAuth } from '@clerk/react';
import { EVAL_TOKEN_STORAGE_KEY } from './constants.js';
import { createEvalToken } from './api.js';

const SessionContext = createContext(null);

function readStoredEvalToken() {
  try {
    const val = window.sessionStorage.getItem(EVAL_TOKEN_STORAGE_KEY);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

function writeStoredEvalToken(token) {
  try {
    if (token) {
      window.sessionStorage.setItem(EVAL_TOKEN_STORAGE_KEY, token);
    } else {
      window.sessionStorage.removeItem(EVAL_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

function BaseSessionProvider({ clerkEnabled, clerkState, children }) {
  const [evalToken, setEvalToken] = useState(() => readStoredEvalToken());
  const [evalBusy, setEvalBusy] = useState(false);
  const [evalError, setEvalError] = useState(null);

  const clerkGetTokenRef = useRef(null);
  clerkGetTokenRef.current = clerkState?.getToken ?? null;

  const isSignedInViaClerk = Boolean(clerkEnabled && clerkState?.isSignedIn);
  const isSignedInViaEval = Boolean(evalToken);
  const isAuthenticated = isSignedInViaEval || isSignedInViaClerk;
  const authMode = isSignedInViaEval ? 'eval' : isSignedInViaClerk ? 'clerk' : 'none';
  const isLoaded = isSignedInViaEval ? true : clerkEnabled ? Boolean(clerkState?.isLoaded) : true;

  const getToken = useCallback(async (options) => {
    if (evalToken) return evalToken;
    const fn = clerkGetTokenRef.current;
    if (clerkEnabled && typeof fn === 'function' && isSignedInViaClerk) {
      return options ? fn(options) : fn();
    }
    return null;
  }, [evalToken, clerkEnabled, isSignedInViaClerk]);

  const startEvalSession = useCallback(async ({ city, diet, allergens = [], budget }) => {
    setEvalBusy(true);
    setEvalError(null);
    try {
      const data = await createEvalToken({ city, diet, allergens, budget });
      const token = data?.token;
      if (!token || typeof token !== 'string') {
        throw new Error('Server did not return an eval token.');
      }
      writeStoredEvalToken(token);
      setEvalToken(token);
      return token;
    } catch (err) {
      setEvalError(err?.message || 'Failed to launch demo session.');
      throw err;
    } finally {
      setEvalBusy(false);
    }
  }, []);

  const adoptEvalToken = useCallback((rawToken) => {
    const cleaned = String(rawToken || '').trim();
    if (!cleaned) {
      setEvalError('Paste a valid Bearer eval token.');
      return false;
    }
    setEvalError(null);
    writeStoredEvalToken(cleaned);
    setEvalToken(cleaned);
    return true;
  }, []);

  const signOutEval = useCallback(() => {
    writeStoredEvalToken(null);
    setEvalToken(null);
    setEvalError(null);
  }, []);

  const clearEvalError = useCallback(() => setEvalError(null), []);

  const value = useMemo(
    () => ({
      clerkEnabled,
      isLoaded,
      isAuthenticated,
      authMode,
      isEvalMode: authMode === 'eval',
      isClerkMode: authMode === 'clerk',
      evalBusy,
      evalError,
      getToken,
      startEvalSession,
      adoptEvalToken,
      signOutEval,
      clearEvalError,
    }),
    [
      clerkEnabled,
      isLoaded,
      isAuthenticated,
      authMode,
      evalBusy,
      evalError,
      getToken,
      startEvalSession,
      adoptEvalToken,
      signOutEval,
      clearEvalError,
    ],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

function ClerkSessionBridge({ children }) {
  const clerkState = useAuth();
  return (
    <BaseSessionProvider clerkEnabled={true} clerkState={clerkState}>
      {children}
    </BaseSessionProvider>
  );
}

export function SessionProvider({ clerkEnabled, children }) {
  if (clerkEnabled) {
    return <ClerkSessionBridge>{children}</ClerkSessionBridge>;
  }
  return (
    <BaseSessionProvider clerkEnabled={false} clerkState={null}>
      {children}
    </BaseSessionProvider>
  );
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    throw new Error('useSession must be used inside SessionProvider');
  }
  return ctx;
}

/**
 * Renders Clerk Core 3 <UserButton /> strictly inside <Show when="signed-in">
 * when Clerk is configured. Never imported/mounted without ClerkProvider.
 */
export function ClerkSignedInAvatar() {
  return (
    <Show when="signed-in">
      <UserButton />
    </Show>
  );
}
