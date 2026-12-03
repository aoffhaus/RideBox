import { describe, expect, it } from 'vitest';
import type { RideRecord } from '../src/app/recorder';
import { computeLevels, ftpChanges, levelAtFtp, rateWorkout, ratingsWhenRidden } from '../src/training/levels';
import type { FtpChange } from '../src/storage/types';
import { parseText } from '../src/workout/parsers';

// FTP changes reset each zone as if its last ride had been judged at the new FTP.

const at = (m: number, d: number) => new Date(2026, m, d, 18).getTime();
const day = (m: number, d: number) => `2026-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

const thr = parseText('# Thr\n10m 55%\n2x(20m 100%, 5m 50%)\n5m 50%');
/** How far a zone's level falls when FTP goes from `from` to `to` after a ride of `w` judged at `from`. */
const drop = (w: typeof thr, zone: 'threshold' | 'vo2max', from: number, to: number) => levelAtFtp(w, from, from, zone) - levelAtFtp(w, from, to, zone);
const vo2 = parseText('# VO2\n10m 55%\n5x(3m 120%, 3m 50%)\n5m 50%');

/** A ride of a %FTP workout that held every target, at `ftp`. */
function ride(id: string, name: 'Thr' | 'VO2', t: number, ftp = 250): RideRecord {
  const samples: RideRecord['samples'] = [];
  const laps: RideRecord['laps'] = [];
  const steps = name === 'Thr'
    ? [[0.55, 600], [1, 1200], [0.5, 300], [1, 1200], [0.5, 300], [0.5, 300]]
    : [[0.55, 600], ...Array.from({ length: 5 }, () => [[1.2, 180], [0.5, 180]]).flat(), [0.5, 300]];
  for (const [f, secs] of steps) {
    const start = samples.length;
    const target = Math.round(f * ftp);
    for (let i = 0; i < secs; i++) samples.push({ t: 0, elapsed: samples.length, power: target, speed: 0, distance: 0, altitude: 0, target });
    laps.push({ startIndex: start, endIndex: samples.length, target });
  }
  return { id, name, workoutName: name, routeName: '', startTime: t, ftp, samples, laps, summary: {} as RideRecord['summary'] };
}

const history = (...h: [string, number][]): FtpChange[] => [{ from: '0000-01-01', ftp: 250 }, ...h.map(([from, ftp]) => ({ from, ftp }))];
const now = at(0, 25);
const levelsWith = (rides: RideRecord[], h?: FtpChange[], ftp = 250) => computeLevels(rides, [], [], [thr, vo2], ftp, now, () => ftp, h);

describe('FTP change resets progression levels', () => {
  const r1 = ride('r1', 'Thr', at(0, 5));
  const start = rateWorkout(thr, 250).level;

  it('rates the 2x20 at 100% as a solid threshold workout', () => {
    expect(start).toBeGreaterThan(6);
    expect(start).toBeLessThan(7.5);
  });

  it('an FTP raise lowers the level by how much the last ride re-rates at the new FTP', () => {
    const { levels } = levelsWith([r1], history([day(0, 10), 275]), 275);
    // 250 W is 91% of 275: the same ride is less stress, in the same zone
    expect(levels.threshold).toBeCloseTo(start - drop(thr, 'threshold', 250, 275), 1);
    expect(levels.threshold!).toBeLessThan(start - 1);
  });

  it('an FTP drop raises it', () => {
    const { levels } = levelsWith([r1], history([day(0, 10), 230]), 230);
    expect(levels.threshold).toBeCloseTo(Math.min(10, start - drop(thr, 'threshold', 250, 230)), 1);
    expect(levels.threshold!).toBeGreaterThan(start);
  });

  it('shifts the level, keeping progress above the last workout', () => {
    const r0 = ride('r0', 'Thr', at(0, 2));
    const before = levelsWith([r0, r1]).levels.threshold!;
    expect(before).toBeGreaterThan(start); // second pass at or above the level: +0.2
    const after = levelsWith([r0, r1], history([day(0, 10), 275]), 275).levels.threshold!;
    expect(after).toBeCloseTo(before - drop(thr, 'threshold', 250, 275), 1);
  });

  it('several changes with no ride between add up to one change to the last FTP', () => {
    const once = levelsWith([r1], history([day(0, 12), 275]), 275).levels.threshold!;
    const twice = levelsWith([r1], history([day(0, 10), 260], [day(0, 12), 275]), 275).levels.threshold!;
    expect(twice).toBeCloseTo(once, 1);
  });

  it('a ride after the change is judged at its own FTP, and the next change re-rates that ride', () => {
    const r2 = ride('r2', 'Thr', at(0, 15), 275);
    const h = history([day(0, 10), 275], [day(0, 20), 300]);
    const { levels, history: ev } = levelsWith([r1, r2], h, 300);
    const afterFirst = ev.find((e) => e.kind === 'ftp' && e.toFtp === 275)!.after;
    const afterRide = ev.find((e) => e.id === 'r2')!.after;
    expect(afterRide).toBeCloseTo(start + 0.2, 1); // a workout passed well above the reset level
    expect(afterRide).toBeGreaterThan(afterFirst);
    // the second change re-rates r2 (ridden at 275), not r1
    expect(levels.threshold).toBeCloseTo(afterRide - drop(thr, 'threshold', 275, 300), 1);
  });

  it('resets every rated zone from its own last ride and leaves unrated zones alone', () => {
    const v = ride('v1', 'VO2', at(0, 6));
    const base = levelsWith([r1, v]).levels;
    const { levels } = levelsWith([r1, v], history([day(0, 10), 275]), 275);
    expect(levels.threshold!).toBeLessThan(base.threshold!);
    expect(levels.vo2max!).toBeLessThan(base.vo2max!);
    expect(levels.vo2max).toBeCloseTo(base.vo2max! - drop(vo2, 'vo2max', 250, 275), 1);
    expect(levels.sweetspot).toBeNull();
    expect(levels.anaerobic).toBeNull();
  });

  it('ignores changes before any ride in a zone and changes dated after today', () => {
    expect(levelsWith([r1], history([day(0, 1), 275]), 275).levels.threshold).toBeCloseTo(start, 5);
    expect(levelsWith([r1], history([day(1, 1), 275]), 250).levels.threshold).toBeCloseTo(start, 5);
  });

  it('keeps past rides rated at the FTP they were ridden at, against the level before them', () => {
    const { history: ev } = levelsWith([r1], history([day(0, 10), 275]), 275);
    const ftpEv = ev.filter((e) => e.kind === 'ftp');
    expect(ftpEv).toHaveLength(1);
    expect(ftpEv[0]).toMatchObject({ date: day(0, 10), zone: 'threshold', fromFtp: 250, toFtp: 275, name: 'FTP 250 → 275 W' });
    const then = ratingsWhenRidden(ev).get('r1')!;
    expect(then.rating).toEqual({ zone: 'threshold', level: start });
    expect(then.levels.threshold).toBeNull(); // first ride in the zone
  });

  it('lists FTP changes with the FTP before each', () => {
    expect(ftpChanges(history([day(0, 10), 275], [day(0, 12), 275], [day(0, 20), 260]))).toEqual([
      { from: day(0, 10), fromFtp: 250, toFtp: 275 },
      { from: day(0, 20), fromFtp: 275, toFtp: 260 },
    ]);
  });
});
