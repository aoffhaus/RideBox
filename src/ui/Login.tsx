import { useEffect, useState, type FormEvent } from 'react';
import { authClient } from '../auth/session';

type Mode = 'sign-in' | 'sign-up' | 'reset';

/** Where to go after signing in: only same-site paths (the connector's /authorize, or the app). */
function nextPath(params: URLSearchParams): string {
  const n = params.get('next') ?? '';
  return n.startsWith('/') && !n.startsWith('//') ? n : '/';
}

const GOOGLE_ERRORS: Record<string, string> = {
  access_denied: 'Google sign-in was cancelled.',
};

function errorText(e: { message?: string; code?: string } | null | undefined, fallback: string) {
  return e?.message || fallback;
}

/** Sign in, invite sign-up and password reset. Shown when the Worker says nobody is signed in. */
export function Login() {
  const params = new URLSearchParams(location.search);
  const invite = params.get('invite');
  const token = params.get('token');
  const next = nextPath(params);
  const [mode, setMode] = useState<Mode>(token ? 'reset' : invite ? 'sign-up' : 'sign-in');
  const [ident, setIdent] = useState('');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(() => {
    const e = params.get('error');
    if (!e) return '';
    return GOOGLE_ERRORS[e] ?? 'Couldn’t sign in with Google. RideBox is invite-only: you need an invite link for that email first.';
  });
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!invite) return;
    void fetch(`/api/invite/${encodeURIComponent(invite)}`)
      .then(async (r) => {
        const j = (await r.json()) as { email?: string; error?: string };
        if (j.email) setEmail(j.email);
        else setError(j.error ?? 'This invite link doesn’t work.');
      })
      .catch(() => setError('Couldn’t check the invite link.'));
  }, [invite]);

  const done = () => location.assign(next);

  async function run(fn: () => Promise<{ error: { message?: string } | null }>, fallback: string) {
    setBusy(true);
    setError('');
    try {
      const { error: e } = await fn();
      if (e) setError(errorText(e, fallback));
      return !e;
    } catch {
      setError(fallback);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    if (mode === 'sign-in') {
      const id = ident.trim();
      const ok = await run(
        () => (id.includes('@') ? authClient.signIn.email({ email: id, password }) : authClient.signIn.username({ username: id, password })),
        'Couldn’t sign in.',
      );
      if (ok) done();
    } else if (mode === 'sign-up') {
      const ok = await run(
        () => authClient.signUp.email({ email, password, name: name.trim() || username.trim() || email.split('@')[0], ...(username.trim() ? { username: username.trim() } : {}) }),
        'Couldn’t create the account.',
      );
      if (ok) done();
    } else {
      const ok = await run(() => authClient.resetPassword({ newPassword: password, token: token ?? '' }), 'Couldn’t set the password. The link may have expired.');
      if (ok) {
        setNotice('Password set. Sign in with it now.');
        setPassword('');
        setMode('sign-in');
        history.replaceState(null, '', '/');
      }
    }
  }

  const google = () =>
    void run(
      () => authClient.signIn.social({ provider: 'google', callbackURL: next, errorCallbackURL: `/?login=1&next=${encodeURIComponent(next)}` }),
      'Couldn’t start Google sign-in.',
    );

  return (
    <div className="login">
      <div className="login-card">
        <h1>🚴 RideBox</h1>
        {mode === 'sign-up' && <p className="muted">You’ve been invited. Create your account to start riding.</p>}
        {mode === 'reset' && <p className="muted">Choose a new password.</p>}
        {notice && <p className="login-notice">{notice}</p>}
        {error && <p className="login-error" role="alert">{error}</p>}

        {mode !== 'reset' && (
          <>
            <button className="login-google" onClick={google} disabled={busy}>
              <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
                <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
                <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
                <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
                <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
              </svg>
              {mode === 'sign-up' ? 'Sign up with Google' : 'Continue with Google'}
            </button>
            <div className="login-or"><span>or</span></div>
          </>
        )}

        <form onSubmit={(e) => void submit(e)}>
          {mode === 'sign-in' && (
            <label className="field">
              <span>Username or email</span>
              <input autoComplete="username" value={ident} onChange={(e) => setIdent(e.target.value)} required autoFocus />
            </label>
          )}
          {mode === 'sign-up' && (
            <>
              <label className="field">
                <span>Email</span>
                <input type="email" value={email} readOnly={!!email} onChange={(e) => setEmail(e.target.value)} required />
              </label>
              <label className="field">
                <span>Name</span>
                <input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required />
              </label>
              <label className="field">
                <span>Username (optional, to sign in without your email)</span>
                <input autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} minLength={3} maxLength={30} pattern="[A-Za-z0-9_.]+" />
              </label>
            </>
          )}
          <label className="field">
            <span>{mode === 'sign-in' ? 'Password' : 'New password (10+ characters)'}</span>
            <input
              type="password"
              autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={mode === 'sign-in' ? undefined : 10}
              required
            />
          </label>
          <button className="primary login-submit" type="submit" disabled={busy}>
            {mode === 'sign-in' ? 'Sign in' : mode === 'sign-up' ? 'Create account' : 'Set password'}
          </button>
        </form>

        {mode === 'sign-in' && <p className="muted small">Forgot your password? Ask the person who invited you for a reset link.</p>}
        {mode === 'sign-up' && (
          <p className="muted small">
            Already have an account? <a href="/" onClick={(e) => (e.preventDefault(), setMode('sign-in'))}>Sign in</a>
          </p>
        )}
        {mode === 'sign-in' && !invite && <p className="muted small">RideBox is invite-only. New riders need an invite link.</p>}
      </div>
    </div>
  );
}
