import { useCallback, useEffect, useState } from 'react';
import { authClient, signOut, type Me } from '../auth/session';
import { sync } from '../storage/sync';

/** The signed-in account: who, change password, link Google, sign out. */
export function AccountSettings({ me }: { me: Me }) {
  const [providers, setProviders] = useState<string[] | null>(null);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    void authClient.listAccounts().then(({ data }) => setProviders((data ?? []).map((a) => a.providerId)));
  }, []);

  async function changePassword() {
    setMsg('');
    const { error } = await authClient.changePassword({ currentPassword: current, newPassword: next, revokeOtherSessions: true });
    setMsg(error ? (error.message ?? 'Couldn’t change the password.') : 'Password changed. Other devices were signed out.');
    if (!error) {
      setCurrent('');
      setNext('');
    }
  }

  const hasPassword = providers?.includes('credential');
  const hasGoogle = providers?.includes('google');
  return (
    <>
      <h2>Account</h2>
      <div className="card account">
        <p>
          Signed in as <b>{me.name}</b> ({me.email}
          {me.username ? `, username ${me.username}` : ''})
        </p>
        <div className="row-wrap">
          {providers && !hasGoogle && (
            <button onClick={() => void authClient.linkSocial({ provider: 'google', callbackURL: '/' })}>Link Google sign-in</button>
          )}
          <button onClick={() => void signOut(() => sync.syncNow())}>Sign out</button>
        </div>
        {hasPassword && (
          <div className="fields two account-password">
            <label className="field">
              <span>Current password</span>
              <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
            </label>
            <label className="field">
              <span>New password (10+ characters)</span>
              <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
            </label>
            <div>
              <button disabled={!current || next.length < 10} onClick={() => void changePassword()}>
                Change password
              </button>
            </div>
          </div>
        )}
        {providers && !hasPassword && <p className="muted small">You sign in with Google. To add a password too, ask the owner for a reset link.</p>}
        {msg && <p className="muted">{msg}</p>}
      </div>
    </>
  );
}

interface Invite {
  code: string;
  email: string;
  created_at: number;
  expires_at: number;
  used_by: string | null;
  link: string;
}
interface UserRow {
  id: string;
  name: string;
  email: string;
  username: string | null;
  providers: string | null;
  strava: string | null;
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/admin/${path}`, { ...init, headers: init?.body ? { 'Content-Type': 'application/json' } : undefined });
  const j = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(j.error ?? `Request failed (${res.status})`);
  return j;
}

/** Owner only: invite riders, hand out reset links, remove accounts. */
export function AdminSettings() {
  const [invites, setInvites] = useState<Invite[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [email, setEmail] = useState('');
  const [msg, setMsg] = useState('');
  const [link, setLink] = useState('');

  const load = useCallback(async () => {
    try {
      const [i, u] = await Promise.all([api<{ invites: Invite[] }>('invites'), api<{ users: UserRow[] }>('users')]);
      setInvites(i.invites);
      setUsers(u.users);
    } catch (e) {
      setMsg((e as Error).message);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const act = async (fn: () => Promise<void>) => {
    setMsg('');
    try {
      await fn();
    } catch (e) {
      setMsg((e as Error).message);
    }
    await load();
  };
  const copy = async (text: string, what: string) => {
    setLink(text);
    try {
      await navigator.clipboard.writeText(text);
      setMsg(`${what} copied. Send it to the rider.`);
    } catch {
      setMsg(`Copy the ${what.toLowerCase()} below and send it to the rider.`);
    }
  };

  const open = invites.filter((i) => !i.used_by && i.expires_at > Date.now());
  return (
    <>
      <h2>Riders</h2>
      <div className="card admin">
        <form
          className="row-wrap"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              const r = await api<{ link: string }>('invites', { method: 'POST', body: JSON.stringify({ email }) });
              setEmail('');
              await copy(r.link, 'Invite link');
            });
          }}
        >
          <input type="email" placeholder="rider@example.com" value={email} onChange={(e) => setEmail(e.target.value)} required aria-label="Email to invite" />
          <button className="primary" type="submit">
            Invite rider
          </button>
        </form>
        <p className="muted small">The link lets that email create an account (with Google or a password) for 14 days.</p>
        {msg && <p className="muted">{msg}</p>}
        {link && <input className="admin-link" readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Link to send" />}

        {open.length > 0 && (
          <>
            <h3>Open invites</h3>
            <ul className="admin-list">
              {open.map((i) => (
                <li key={i.code}>
                  <span>
                    {i.email} <small className="muted">expires {new Date(i.expires_at).toLocaleDateString()}</small>
                  </span>
                  <span className="row-wrap">
                    <button onClick={() => void copy(i.link, 'Invite link')}>Copy link</button>
                    <button className="ghost" onClick={() => void act(() => api(`invites/${i.code}`, { method: 'DELETE' }).then(() => undefined))}>
                      Revoke
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}

        <h3>Accounts</h3>
        <ul className="admin-list">
          {users.map((u) => (
            <li key={u.id}>
              <span>
                <b>{u.name}</b> {u.email}
                <small className="muted">
                  {' '}
                  · {(u.providers ?? '').split(',').filter(Boolean).map((p) => (p === 'credential' ? 'password' : p)).join(' + ') || 'no sign-in'}
                  {u.strava ? ` · Strava: ${u.strava}` : ''}
                  {u.id === 'owner' ? ' · owner' : ''}
                </small>
              </span>
              <span className="row-wrap">
                <button onClick={() => void act(async () => copy((await api<{ link: string }>(`users/${u.id}/reset-link`, { method: 'POST' })).link, 'Password link'))}>
                  Password link
                </button>
                {u.id !== 'owner' && (
                  <button
                    className="danger"
                    onClick={() => {
                      if (confirm(`Remove ${u.name}'s account and all of their rides, workouts and plans? This can't be undone.`)) {
                        void act(() => api(`users/${u.id}`, { method: 'DELETE' }).then(() => undefined));
                      }
                    }}
                  >
                    Remove
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
