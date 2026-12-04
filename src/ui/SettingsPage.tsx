import { useEffect, useState, type ReactNode } from 'react';
import { exportAll, importAll, reactLabel, type Backup, type Settings } from '../storage/db';
import { BOOKMARKLET } from './bookmarklet';
import { CLAUDE_PROMPT } from './claudePrompt';
import { StravaSettings } from './StravaSettings';
import { GarminSettings } from './GarminSettings';
import { AccountSettings, AdminSettings } from './Account';
import { currentMe } from '../auth/session';
import type { StravaConfig } from '../strava/strava';

export function SettingsPage({ settings, onSave, strava, onStravaChange, onImported, riderOnly, children }: {
  settings: Settings;
  /** guest profile: only the rider and display settings */
  riderOnly?: boolean;
  /** shown above the rider settings */
  children?: ReactNode;
  onSave: (s: Settings) => void;
  strava: StravaConfig;
  onStravaChange: (c: StravaConfig) => void;
  /** after a manual Strava import */
  onImported?: () => void;
}) {
  const [s, setS] = useState(settings);
  // settings can change underneath us (saved in another browser and synced here)
  useEffect(() => setS(settings), [settings]);
  const [copied, setCopied] = useState('');
  const num = (k: keyof Settings, label: string, step = 1, hint?: string) => (
    <label className="field">
      <span>{label}</span>
      <input type="number" step={step} value={s[k] as number} onChange={(e) => setS({ ...s, [k]: Number(e.target.value) })} />
      {hint && <small className="muted">{hint}</small>}
    </label>
  );
  const imperial = s.units === 'imperial';
  const copy = async (text: string, what: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(what);
    setTimeout(() => setCopied(''), 2000);
  };
  return (
    <div className="page narrow">
      {children}
      {!riderOnly && currentMe && <AccountSettings me={currentMe} />}
      {!riderOnly && currentMe?.isAdmin && <AdminSettings />}
      <h2>Rider</h2>
      <div className="fields">
        {num('ftp', 'FTP (W)')}
        <label className="field">
          <span>Weight ({imperial ? 'lb' : 'kg'})</span>
          <input
            type="number"
            value={imperial ? Math.round(s.riderKg * 2.20462) : s.riderKg}
            onChange={(e) => setS({ ...s, riderKg: imperial ? Number(e.target.value) / 2.20462 : Number(e.target.value) })}
          />
        </label>
        <label className="field">
          <span>Bike weight ({imperial ? 'lb' : 'kg'})</span>
          <input
            type="number"
            value={imperial ? Math.round(s.bikeKg * 2.20462) : s.bikeKg}
            onChange={(e) => setS({ ...s, bikeKg: imperial ? Number(e.target.value) / 2.20462 : Number(e.target.value) })}
          />
        </label>
        {num('maxHr', 'Max heart rate (bpm)')}
        <label className="field">
          <span>Units</span>
          <select value={s.units} onChange={(e) => setS({ ...s, units: e.target.value as Settings['units'] })}>
            <option value="imperial">Imperial (mi, mph, ft)</option>
            <option value="metric">Metric (km, km/h, m)</option>
          </select>
        </label>
        <label className="field">
          <span>Trainer difficulty: {s.simDifficulty}%</span>
          <input type="range" min={0} max={100} value={s.simDifficulty} onChange={(e) => setS({ ...s, simDifficulty: Number(e.target.value) })} />
          <small className="muted">How much of the road grade the KICKR applies in free rides / SIM mode (like Zwift&apos;s trainer difficulty). Shift your real gears as usual.</small>
        </label>
        {num('cda', 'CdA (m²)', 0.01, 'Aero drag for virtual speed: 0.32 hoods, 0.28 drops')}
        <label className="field">
          <span>Grade exaggeration: {s.gradeExaggeration.toFixed(1)}×</span>
          <input type="range" min={1} max={3} step={0.1} value={s.gradeExaggeration} onChange={(e) => setS({ ...s, gradeExaggeration: Number(e.target.value) })} />
          <small className="muted">Makes hills look steeper on screen, like Zwift. Visual only: resistance, speed and the grade readout stay true.</small>
        </label>
        <label className="field">
          <span>Effort reactions: {reactLabel(s.effortReactions)}</span>
          <input type="range" min={0} max={1.5} step={0.05} value={s.effortReactions} onChange={(e) => setS({ ...s, effortReactions: Number(e.target.value) })} />
          <small className="muted">The world responds to how hard you ride: a long tempo or threshold block slowly builds wind, cloud and a richer, warmer picture. Easy riding leaves it calm.</small>
        </label>
        <label className="field">
          <span>Sprint effect: {reactLabel(s.sprintEffect)}</span>
          <input type="range" min={0} max={1.5} step={0.05} value={s.sprintEffect} onChange={(e) => setS({ ...s, sprintEffect: Number(e.target.value) })} />
          <small className="muted">A sprint hits almost instantly with a rush of speed: motion blur, a wider view and a flare of glow.</small>
        </label>
        <label className="field">
          <span>Graphics</span>
          <select value={s.graphics} onChange={(e) => setS({ ...s, graphics: e.target.value as Settings['graphics'] })}>
            <option value="high">High (shadows, full scenery)</option>
            <option value="low">Low (older or slower computers)</option>
          </select>
          <small className="muted">Resolution drops automatically if the frame rate dips. Use Low if the ride still looks choppy on this computer.</small>
        </label>
      </div>
      <button className="primary" onClick={() => onSave(s)}>Save settings</button>
      {!riderOnly && (
      <>
      <StravaSettings config={strava} onChange={onStravaChange} onImported={onImported} />
      <GarminSettings />

      <h2>After each ride</h2>
      <p className="muted small">Uploads start as soon as you end a ride and show on its summary. Saved right away.</p>
      <label className="row">
        <input type="checkbox" checked={settings.autoUploadGarmin !== false} onChange={(e) => onSave({ ...settings, autoUploadGarmin: e.target.checked })} />
        Upload to Garmin Connect (when Garmin is connected)
      </label>
      <label className="row">
        <input type="checkbox" checked={!!settings.autoUploadStrava} onChange={(e) => onSave({ ...settings, autoUploadStrava: e.target.checked })} />
        Upload to Strava (when Strava is connected)
      </label>
      <p className="muted small">
        If Garmin Connect also syncs to your Strava, uploading to both can put the ride on Strava twice. Strava usually spots the second copy as a duplicate;
        if it doesn&apos;t, turn one of these off.
      </p>

      <h2>TrainerRoad workouts</h2>
      <ol className="steps">
        <li>
          Drag this button to your bookmarks bar: <a className="bookmarklet" ref={(el) => el?.setAttribute('href', BOOKMARKLET)} onClick={(e) => e.preventDefault()}>📋 TR → RideBox</a>
        </li>
        <li>On trainerroad.com, while logged in, open a workout page (Workouts → pick one).</li>
        <li>Click the bookmark. It copies the workout to your clipboard.</li>
        <li>Paste it into the box on the <b>Workouts</b> tab and click <b>Add pasted workout</b>. (If your browser blocks clipboard access, it downloads <code>TR - Name.json</code> instead; drop that file on the Workouts tab.)</li>
      </ol>
      <p className="muted small">
        It uses the same (undocumented) data TrainerRoad&apos;s own page loads, so it may break if TrainerRoad changes their site. If it does, you can still import <code>.zwo</code>/<code>.mrc</code> files or type the workout in the builder.
      </p>

      <h2>Workouts from Claude</h2>
      <p className="muted">Copy this prompt into Claude, describe the session you want, then paste Claude&apos;s answer on the Workouts tab.</p>
      <pre className="prompt">{CLAUDE_PROMPT}</pre>
      <button onClick={() => copy(CLAUDE_PROMPT, 'prompt')}>{copied === 'prompt' ? 'Copied ✓' : 'Copy prompt'}</button>

      <h2>Backup &amp; moving</h2>
      <p className="muted">
        Download everything (rides, workouts, calendar, settings) as one file, or load a backup. Use this to move your data from an old RideBox address
        (e.g. the GitHub Pages copy) to your private site: browsers keep data per address, so it doesn&apos;t carry over on its own.
      </p>
      <div className="row">
        <button
          onClick={async () => {
            const b = await exportAll();
            const url = URL.createObjectURL(new Blob([JSON.stringify(b)], { type: 'application/json' }));
            const a = document.createElement('a');
            a.href = url;
            a.download = `ridebox-backup-${new Date().toISOString().slice(0, 10)}.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}
        >
          Download backup
        </button>
        <label className="button-like">
          Load backup…
          <input
            type="file"
            accept=".json,application/json"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              try {
                const n = await importAll(JSON.parse(await f.text()) as Backup);
                alert(`Loaded ${n} records. Reloading…`);
                location.reload();
              } catch (err) {
                alert(`Couldn't load that file: ${(err as Error).message}`);
              }
            }}
          />
        </label>
      </div>
      </>
      )}

      <h2>Tips</h2>
      <ul className="muted small">
        <li>Use Chrome. The first time you connect, macOS will ask to let Chrome use Bluetooth (System Settings → Privacy &amp; Security → Bluetooth).</li>
        <li>Close Zwift, the Wahoo app, and TrainerRoad on other devices: the KICKR accepts only one controller at a time.</li>
        <li>If ERG doesn&apos;t respond, update the KICKR Core firmware in the Wahoo app (newer firmware adds FTMS).</li>
        <li>On your private Cloudflare site your data syncs across browsers. Anywhere else (e.g. <code>npm run dev</code>) it stays in this browser only, so clearing site data deletes it: download a backup first.</li>
      </ul>
    </div>
  );
}
