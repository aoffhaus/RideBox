import { useEffect, useState } from 'react';
import { fetchRecovery } from '../garmin/api';
import { hasData, hrvVsBaseline, type GarminDay, type RecoveryResponse } from '../garmin/recovery';
import { addDays } from '../training/load';
import type { DayKey } from '../training/model';

const hours = (s?: number) => (s == null ? '–' : `${Math.floor(s / 3600)}h ${String(Math.round((s % 3600) / 60)).padStart(2, '0')}m`);
const titleCase = (s?: string) => (s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ') : '');
const tone = (v: number | undefined, good: number, ok: number) => (v == null ? '' : v >= good ? 'recovery-good' : v >= ok ? 'recovery-warn' : 'recovery-bad');
const HRV_TONE = { below: 'recovery-bad', within: 'recovery-good', above: 'recovery-warn' } as const;
const HRV_LABEL = { below: 'below your baseline', within: 'within your baseline', above: 'above your baseline' } as const;

/** Fitness → Recovery: the last two weeks from the rider's Garmin watch. Renders nothing when Garmin isn't connected. */
export function Recovery({ today }: { today: DayKey }) {
  const [r, setR] = useState<RecoveryResponse | null | undefined>(undefined);
  const [showTable, setShowTable] = useState(false);

  useEffect(() => {
    let live = true;
    fetchRecovery(addDays(today, -13), today).then((x) => live && setR(x));
    return () => {
      live = false;
    };
  }, [today]);

  if (r === null) return null;
  if (r === undefined) {
    return (
      <div className="card">
        <div className="card-title">Recovery</div>
        <p className="muted small">Loading from Garmin…</p>
      </div>
    );
  }

  const days = r.days.filter(hasData);
  // the most recent day with overnight data: today once the watch has synced this morning
  const last: GarminDay | undefined = [...days].reverse().find((d) => d.sleep || d.hrv || d.readiness) ?? days[days.length - 1];
  const vs = hrvVsBaseline(last?.hrv);

  return (
    <div className="card">
      <div className="row space">
        <div className="card-title">Recovery {last && last.date !== today ? <span className="muted small">({last.date})</span> : null}</div>
        {days.length > 1 && <button className="link" onClick={() => setShowTable(!showTable)}>{showTable ? 'Hide table' : 'Last two weeks'}</button>}
      </div>
      {r.error && <p className="small">⚠️ {r.error}</p>}
      {!last ? (
        <p className="muted small">No recovery data from Garmin in the last two weeks. Sync your watch with Garmin Connect, then reload.</p>
      ) : (
        <div className="tiles">
          <div className="tile">
            <div className="tile-label">Training readiness</div>
            <div className={`tile-value ${tone(last.readiness?.score, 60, 40)}`}>{last.readiness?.score ?? '–'}</div>
            <div className="muted small">{last.readiness ? titleCase(last.readiness.level) : 'Not on this watch'}{last.readiness?.recoveryHours ? ` · ${Math.round(last.readiness.recoveryHours)} h to recover` : ''}</div>
          </div>
          <div className="tile">
            <div className="tile-label">Sleep</div>
            <div className={`tile-value ${tone(last.sleep?.score, 75, 60)}`}>
              {last.sleep?.score ?? '–'} <span className="tile-value-side">{hours(last.sleep?.seconds)}</span>
            </div>
            <div className="muted small">{titleCase(last.sleep?.quality) || 'Sleep score'}</div>
          </div>
          <div className="tile">
            <div className="tile-label">Overnight HRV</div>
            <div className={`tile-value ${vs ? HRV_TONE[vs] : ''}`}>
              {last.hrv?.lastNight ?? '–'} <span className="tile-value-side">ms</span>
            </div>
            <div className="muted small">
              {vs ? HRV_LABEL[vs] : 'No baseline yet'}
              {last.hrv?.baselineLow != null && last.hrv.baselineHigh != null ? ` (${last.hrv.baselineLow}–${last.hrv.baselineHigh})` : ''}
            </div>
          </div>
          <div className="tile">
            <div className="tile-label">Resting HR · Body Battery</div>
            <div className="tile-value">
              {last.restingHr ?? '–'} <span className="tile-value-side">bpm · {last.bodyBattery?.atWake ?? last.bodyBattery?.high ?? '–'}</span>
            </div>
            <div className="muted small">{last.stressAvg != null ? `Stress ${last.stressAvg} avg` : 'Body Battery at wake'}</div>
          </div>
        </div>
      )}
      {showTable && (
        <div className="table-scroll">
          <table className="laps">
            <thead>
              <tr><th>Date</th><th>Readiness</th><th>Sleep</th><th>Hours</th><th>HRV</th><th>Resting HR</th><th>Body Battery</th><th>Stress</th></tr>
            </thead>
            <tbody>
              {[...days].reverse().map((d) => (
                <tr key={d.date}>
                  <td>{d.date}</td>
                  <td className={tone(d.readiness?.score, 60, 40)}>{d.readiness?.score ?? ''}</td>
                  <td className={tone(d.sleep?.score, 75, 60)}>{d.sleep?.score ?? ''}</td>
                  <td>{d.sleep?.seconds ? hours(d.sleep.seconds) : ''}</td>
                  <td className={(() => { const v = hrvVsBaseline(d.hrv); return v ? HRV_TONE[v] : ''; })()}>{d.hrv?.lastNight ?? ''}</td>
                  <td>{d.restingHr ?? ''}</td>
                  <td>{d.bodyBattery?.atWake ?? d.bodyBattery?.high ?? ''}</td>
                  <td>{d.stressAvg ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">From Garmin Connect. Sleep and HRV are for the night that ended that morning; the coach and the Claude connector see these too.</p>
    </div>
  );
}
