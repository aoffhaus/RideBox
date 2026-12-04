import { useEffect, useState } from 'react';
import type { ConnState, HeartRateMonitor, Trainer } from '../ble/types';
import { bluetoothAvailable } from '../ble/bluetooth';
import { notificationPermission, requestNotifications } from './connectionAlert';

export const STATE_LABEL: Record<ConnState, string> = {
  connected: 'Connected',
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  disconnected: 'Disconnected',
};

const KIND_LABEL: Record<Trainer['kind'], string> = {
  ftms: 'Smart trainer (FTMS): ERG and SIM control',
  wahoo: 'Wahoo trainer: ERG and SIM control',
  'power-only': 'Power only: RideBox can read power but not set resistance',
  simulated: 'Simulator',
};

/** How long ago a sensor last sent something, or null if it never has. */
function ageSec(lastDataAt: number): number | null {
  return lastDataAt ? (performance.now() - lastDataAt) / 1000 : null;
}

type Check = { ok: boolean; text: string };

/** "Check connection": is it connected, and is data actually arriving? */
export function checkDevice(dev: { state: ConnState; lastDataAt: number } | null, what: string, wake: string): Check {
  if (!dev) return { ok: false, text: `No ${what} paired.` };
  if (dev.state !== 'connected') return { ok: false, text: `${STATE_LABEL[dev.state]}. Click Reconnect.` };
  const age = ageSec(dev.lastDataAt);
  if (age == null) return { ok: false, text: `Connected, but nothing received yet. ${wake}` };
  if (age > 5) return { ok: false, text: `Connected, but no data for ${Math.round(age)} s. ${wake} If it stays quiet, click Reconnect.` };
  return { ok: true, text: `Connected and receiving data (last reading ${age < 1 ? 'under a second' : `${Math.round(age)} s`} ago).` };
}

function DeviceCard({
  title,
  dev,
  state,
  detail,
  live,
  wake,
  what,
  onReconnect,
  onPair,
  onDisconnect,
}: {
  title: string;
  dev: Trainer | HeartRateMonitor | null;
  state: ConnState;
  detail?: string;
  live?: string;
  wake: string;
  what: string;
  onReconnect: () => Promise<void>;
  onPair: () => void;
  onDisconnect: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<Check | null>(null);
  const [, setNow] = useState(0);
  // keep "last data" fresh
  useEffect(() => {
    const id = window.setInterval(() => setNow((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, []);
  // a new device or state invalidates the last check result
  useEffect(() => setCheck(null), [dev, state]);
  const age = dev ? ageSec(dev.lastDataAt) : null;

  const reconnect = async () => {
    setBusy(true);
    setCheck(null);
    try {
      await onReconnect();
      setCheck({ ok: true, text: 'Reconnected.' });
    } catch (e) {
      setCheck({ ok: false, text: `Couldn't reconnect: ${(e as Error).message}. Try “Pair a different ${what}”.` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card device-card">
      <div className="row space">
        <span>
          <span className={`dot dot-${dev ? state : 'disconnected'}`} /> <b>{title}</b>{' '}
          <span className="muted">{dev ? dev.name : `No ${what}`}</span>
        </span>
        <span className={`conn-pill conn-${dev ? state : 'disconnected'}`}>{dev ? STATE_LABEL[state] : 'Not paired'}</span>
      </div>
      {dev && (
        <div className="muted small device-meta">
          {detail && <div>{detail}</div>}
          <div>
            {live && state === 'connected' ? <>{live} · </> : null}
            Last data: {age == null ? 'none yet' : age < 1.5 ? 'just now' : `${Math.round(age)} s ago`}
          </div>
        </div>
      )}
      {check && <div className={`device-check ${check.ok ? 'ok' : 'bad'}`}>{check.ok ? '✓' : '⚠'} {check.text}</div>}
      <div className="row">
        {dev ? (
          <>
            <button onClick={() => setCheck(checkDevice(dev, what, wake))}>Check connection</button>
            <button className="primary" onClick={() => void reconnect()} disabled={busy || state === 'connecting'}>
              {busy ? 'Reconnecting…' : 'Reconnect'}
            </button>
            <button onClick={onPair} disabled={!bluetoothAvailable()}>Pair a different {what}</button>
            <button className="ghost" onClick={onDisconnect}>Disconnect</button>
          </>
        ) : (
          <button className="primary" onClick={onPair} disabled={!bluetoothAvailable()}>Connect {what}</button>
        )}
      </div>
    </div>
  );
}

export function DeviceSettings(props: {
  trainer: Trainer | null;
  trainerState: ConnState;
  hrm: HeartRateMonitor | null;
  hrmState: ConnState;
  livePower: number | null;
  liveHr: number | null;
  onReconnectTrainer: () => Promise<void>;
  onPairTrainer: () => void;
  onDisconnectTrainer: () => void;
  onReconnectHrm: () => Promise<void>;
  onPairHrm: () => void;
  onDisconnectHrm: () => void;
}) {
  const { trainer, hrm } = props;
  const [perm, setPerm] = useState(notificationPermission);
  return (
    <>
      <h2>Devices</h2>
      <DeviceCard
        title="Trainer"
        what="trainer"
        dev={trainer}
        state={props.trainerState}
        detail={trainer ? KIND_LABEL[trainer.kind] : undefined}
        live={props.livePower != null ? `${props.livePower} W` : undefined}
        wake="Pedal for a few seconds to wake it."
        onReconnect={props.onReconnectTrainer}
        onPair={props.onPairTrainer}
        onDisconnect={props.onDisconnectTrainer}
      />
      <DeviceCard
        title="Heart rate"
        what="heart-rate monitor"
        dev={hrm}
        state={props.hrmState}
        live={props.liveHr != null ? `${props.liveHr} bpm` : undefined}
        wake="Put the strap on (or wet the pads) so it starts sending."
        onReconnect={props.onReconnectHrm}
        onPair={props.onPairHrm}
        onDisconnect={props.onDisconnectHrm}
      />
      <div className="card">
        <b>If the trainer drops mid-ride</b>
        <p className="muted small">
          RideBox pauses the workout, beeps, and keeps trying to reconnect on its own. A banner lets you reconnect right away or pair again, and the
          workout picks up where it left off once the trainer is back. You can also reconnect any time from the <b>🔌 Trainer</b> button in the ride controls.
        </p>
        {perm === 'unsupported' ? (
          <p className="muted small">This browser can&apos;t show desktop notifications.</p>
        ) : perm === 'granted' ? (
          <p className="muted small">✓ Desktop notifications are on: you&apos;ll get one if the trainer drops while RideBox is in the background.</p>
        ) : perm === 'denied' ? (
          <p className="muted small">Desktop notifications are blocked for this site. Allow them in Chrome&apos;s site settings (the icon left of the address) to be alerted while RideBox is in the background.</p>
        ) : (
          <button onClick={async () => setPerm(await requestNotifications())}>Turn on desktop notifications</button>
        )}
      </div>
    </>
  );
}
