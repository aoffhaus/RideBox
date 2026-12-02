import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { claimLocalData, fetchSession, setCurrentMe, type SessionState } from './auth/session';
import { Login } from './ui/Login';
import './styles.css';

/** Signs the rider in (when served by the Worker) before the app touches local data. */
function AuthGate() {
  const [state, setState] = useState<SessionState | null>(null);
  useEffect(() => {
    void (async () => {
      const s = await fetchSession();
      if (s.kind === 'user') {
        // came here to sign in for the Claude connector, and already are: go straight back
        const next = new URLSearchParams(location.search).get('next');
        if (next?.startsWith('/') && !next.startsWith('//')) return location.replace(next);
        await claimLocalData(s.me);
        setCurrentMe(s.me);
      }
      setState(s);
    })();
  }, []);
  if (!state) return null;
  if (state.kind === 'signed-out') return <Login />;
  return <App />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthGate />
  </StrictMode>,
);
