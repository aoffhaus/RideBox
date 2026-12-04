import { useEffect, useState } from 'react';
import { connectGarmin, disconnectGarmin, garminStatus, type GarminStatus } from '../garmin/api';

const DEFAULT_COMMAND = 'uvx --python 3.12 --from git+https://github.com/Taxuspt/garmin_mcp garmin-mcp-auth --token-path ~/.garminconnect-ridebox';
const COPY_COMMAND = 'pbcopy < ~/.garminconnect-ridebox/garmin_tokens.json';

/** Settings → Garmin: connect with a token file made on the rider's computer, see status, disconnect. */
export function GarminSettings() {
  const [st, setSt] = useState<GarminStatus | null>(null);
  const [tokens, setTokens] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [copied, setCopied] = useState('');

  useEffect(() => {
    garminStatus().then(setSt);
  }, []);

  if (!st) return null;
  if (!st.available) {
    return (
      <>
        <h2>Garmin</h2>
        <p className="muted">Garmin recovery data (sleep, HRV, resting heart rate, training readiness) needs your private Cloudflare site: the server keeps the Garmin sign-in.</p>
      </>
    );
  }

  const command = st.setupCommand ?? DEFAULT_COMMAND;
  const copy = async (text: string, what: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(what);
    setTimeout(() => setCopied(''), 2000);
  };

  async function connect() {
    setBusy(true);
    setMsg('');
    try {
      const name = await connectGarmin(tokens);
      setTokens('');
      setSt(await garminStatus());
      setMsg(name ? `Connected as ${name}.` : 'Connected.');
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    await disconnectGarmin();
    setSt(await garminStatus());
    setMsg('');
    setBusy(false);
  }

  return (
    <>
      <h2>Garmin</h2>
      {st.connected ? (
        <div className="card">
          <div className="row space">
            <div>
              Connected{st.name ? <> as <b>{st.name}</b></> : null}.
            </div>
            <button className="ghost" onClick={disconnect} disabled={busy}>Disconnect</button>
          </div>
          {st.lastError && <p className="small">⚠️ Last refresh: {st.lastError}</p>}
          <p className="muted small">
            Sleep, HRV, resting heart rate, Body Battery, stress and training readiness show on <b>Fitness</b>, and the coach and the Claude connector take
            them into account. Rides still come in through Strava (turn on Garmin Connect → Strava sync if you haven&apos;t). The sign-in stays on your server.
          </p>
          {msg && <p className="muted small">{msg}</p>}
        </div>
      ) : (
        <>
          <p className="muted">
            Bring your Garmin watch&apos;s recovery data into RideBox: sleep, HRV, resting heart rate, Body Battery and training readiness, so the coach and
            Claude can tell a good day for intervals from a day to back off.
          </p>
          <p className="muted small">
            Garmin has no sign-in for personal apps, so you sign in once on your Mac and paste the token it saves. Your Garmin password never reaches RideBox.
          </p>
          <ol className="steps">
            <li>
              Install <a href="https://docs.astral.sh/uv/getting-started/installation/" target="_blank" rel="noreferrer">uv</a> if you don&apos;t have it:{' '}
              <code>brew install uv</code>
            </li>
            <li>
              In Terminal, run this and sign in with your Garmin email, password and MFA code if asked:
              <pre className="code-block">{command}</pre>
              <button className="ghost small-btn" onClick={() => copy(command, 'cmd')}>{copied === 'cmd' ? 'Copied' : 'Copy command'}</button>
            </li>
            <li>
              Copy the token file to the clipboard:
              <pre className="code-block">{COPY_COMMAND}</pre>
              <button className="ghost small-btn" onClick={() => copy(COPY_COMMAND, 'copy')}>{copied === 'copy' ? 'Copied' : 'Copy command'}</button>
            </li>
            <li>Paste it here and click <b>Connect Garmin</b>.</li>
          </ol>
          <textarea rows={4} value={tokens} onChange={(e) => setTokens(e.target.value)} placeholder='{"di_token": "…", "di_refresh_token": "…", "di_client_id": "…"}' spellCheck={false} autoComplete="off" />
          <div className="row">
            <button className="primary" disabled={!tokens.trim() || busy} onClick={connect}>{busy ? 'Connecting…' : 'Connect Garmin'}</button>
            {msg && <span className="small">{msg}</span>}
          </div>
          <p className="muted small">
            Use the separate folder in the command (<code>~/.garminconnect-ridebox</code>) just for RideBox: Garmin replaces the token each time it&apos;s
            refreshed, so a copy also used by another tool would stop working. If Garmin stops accepting it (garmin_mcp expects a fresh sign-in about every six
            months), run the command again with <code>--force-reauth</code> and paste the new file.
          </p>
        </>
      )}
    </>
  );
}
