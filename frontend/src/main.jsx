import React from 'react';
import { createRoot } from 'react-dom/client';
import { ClerkProvider } from '@clerk/react';
import App from './App.jsx';
import { ErrorBoundary } from './components/ErrorBoundary.jsx';
import { SessionProvider } from './lib/session.jsx';
import { isValidClerkPublishableKey } from './lib/format.js';
import './styles/tokens.css';
import './styles/app.css';

const clerkPublishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
const clerkEnabled = isValidClerkPublishableKey(clerkPublishableKey);

const rootEl = document.getElementById('root');

createRoot(rootEl).render(
  <React.StrictMode>
    <ErrorBoundary>
      {clerkEnabled ? (
        <ClerkProvider publishableKey={clerkPublishableKey.trim()}>
          <SessionProvider clerkEnabled={true}>
            <App />
          </SessionProvider>
        </ClerkProvider>
      ) : (
        <SessionProvider clerkEnabled={false}>
          <App />
        </SessionProvider>
      )}
    </ErrorBoundary>
  </React.StrictMode>,
);
