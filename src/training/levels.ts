// Progression levels: how hard a workout is within its training zone (1–10),
// and how far the rider has progressed in each zone.
//
// Athlete levels aren't stored. They are replayed from ride history every time,
// so they're always consistent with the rides (and sync for free):
//   - finishing a workout at or above your level raises the level to it (+0.2),
//   - failing one at or below your level lowers it a little,
//   - a zone you haven't trained in for 4+ weeks slowly decays.

import type { RideRecord } from '../app/recorder';
import { flatten, intervalFtpFraction, intervalPowerAt, plannedStats, toWatts, type Step, type Workout } from '../workout/model';
import { dayKey, stravaCopyChecker } from './load';
import type { PlannedWorkout, StravaActivity } from './model';
import { isRide } from './model';

export const LEVEL_ZONES = ['endurance', 'tempo', 'sweetspot', 'threshold', 'vo2max', 'anaerobic'] as const;
export type LevelZone = (typeof LEVEL_ZONES)[number];
/** null = no workout in that zone yet, so the level is unknown */
export type Levels = Record<LevelZone, number | null>;

export const ZONE_NAMES: Record<LevelZone | 'recovery' | 'test', string> = {
  recovery: 'Recovery',
  test: 'Test',
  endurance: 'Endurance',
  tempo: 'Tempo',
  sweetspot: 'Sweet Spot',
  threshold: 'Threshold',
  vo2max: 'VO2max',
  anaerobic: 'Anaerobic',
};

/** Upper bound (fraction of FTP) of each zone. */
const BOUNDS: [LevelZone | 'recovery', number][] = [
  ['recovery', 0.56],
  ['endurance', 0.76],
  ['tempo', 0.88],
  ['sweetspot', 0.95],
  ['threshold', 1.06],
  ['vo2max', 1.21],
  ['anaerobic', Infinity],
];
export const zoneOfFraction = (f: number) => BOUNDS.find(([, max]) => f < max)![0];

export const startLevels = (): Levels => ({ endurance: null, tempo: null, sweetspot: null, threshold: null, vo2max: null, anaerobic: null });

export interface WorkoutRating {
  zone: LevelZone | 'recovery' | 'test';
  level: number; // 1.0 – 10.0
}

const clamp = (v: number) => Math.round(Math.min(10, Math.max(1, v)) * 10) / 10;

interface Block {
  duration: number; // s
  frac: number; // time-weighted average intensity
  zone: LevelZone | 'recovery';
}

/**
 * Back-to-back work intervals (≥ 76% FTP, no recovery between) merge into one
 * block, so over-unders read as one threshold effort. Many short blocks above
 * threshold but below 150% (30/30s, 40/20s) are VO2max work, and so are efforts
 * of 90 s or more up to 150% (anaerobic work is shorter).
 */
export function workBlocks(w: Workout, ftp: number): Block[] {
  const blocks: Block[] = [];
  let cur: { d: number; fw: number } | null = null;
  const flush = () => {
    if (cur) blocks.push({ duration: cur.d, frac: cur.fw / cur.d, zone: zoneOfFraction(cur.fw / cur.d) });
    cur = null;
  };
  for (const iv of flatten(w)) {
    if (iv.free || iv.duration <= 0) continue;
    const f = intervalFtpFraction(iv, ftp);
    if (f >= 0.76) {
      cur ??= { d: 0, fw: 0 };
      cur.d += iv.duration;
      cur.fw += f * iv.duration;
    } else {
      flush();
      blocks.push({ duration: iv.duration, frac: f, zone: zoneOfFraction(f) });
    }
  }
  flush();
  const micro = blocks.filter((b) => b.duration < 60 && b.frac >= 1.06 && b.frac < 1.5);
  if (micro.length >= 6) for (const b of micro) b.zone = 'vo2max';
  // efforts of 90 s or more just above VO2max pace (2 min at 124%) are still VO2max work
  for (const b of blocks) if (b.zone === 'anaerobic' && b.duration >= 90 && b.frac < 1.5) b.zone = 'vo2max';
  return blocks;
}

const isTest = (w: Workout) => /\b(ramp test|ftp test|assessment|time trial test)\b/i.test(w.name);

/**
 * Zone credit is cumulative: time at a given power also counts toward every
 * lower zone, starting from these floors (fraction of FTP). Higher zones are
 * worth more per minute.
 */
const ZONE_FLOORS = [0, 0.7576, 0.8815, 0.9519, 1.0573, 1.2521];
const ZONE_WEIGHTS = [1, 1.49, 1.83, 1.97, 6.27, 9.46];
/** Small per-zone corrections so the same level feels alike across zones. */
const ZONE_SCALE = [0.92, 0.95, 1, 1.3, 1.07, 1.28];

/** Per-second power as a fraction of FTP (free steps count as 0). */
function powerSeries(w: Workout, ftp: number): number[] {
  const out: number[] = [];
  for (const iv of flatten(w)) {
    const n = Math.round(iv.duration);
    for (let i = 0; i < n; i++) out.push(iv.free ? 0 : toWatts(intervalPowerAt(iv, i + 0.5), iv.unit, ftp) / ftp);
  }
  return out;
}

/** Each zone's share (sums to 1) of the workout's stress. */
function zoneShares(series: number[]): number[] {
  const t = ZONE_FLOORS.map(() => 0);
  for (const f of series) {
    t[0] += 1;
    for (let z = 1; z < ZONE_FLOORS.length; z++) t[z] += 1 / (1 + Math.exp(-(f - ZONE_FLOORS[z]) / 0.005));
  }
  const weighted = t.map((v, z) => v * ZONE_WEIGHTS[z]);
  const sum = weighted.reduce((a, b) => a + b, 0) || 1;
  return weighted.map((v) => v / sum);
}

/** Longest-weighted length (min) of work runs ≥ 76% FTP, bridging gaps of 30 s or less. */
function workRunMinutes(series: number[]): number {
  const runs: number[] = [];
  let cur = 0;
  let gap = 0;
  for (const f of series) {
    if (f >= 0.76) {
      cur += cur > 0 ? gap + 1 : 1;
      gap = 0;
    } else if (cur > 0 && gap < 30) gap++;
    else {
      if (cur > 0) runs.push(cur);
      cur = 0;
      gap = 0;
    }
  }
  if (cur > 0) runs.push(cur);
  const total = runs.reduce((a, b) => a + b, 0);
  return total ? runs.reduce((a, b) => a + b * b, 0) / total / 60 : 0.1;
}

/**
 * Total stress of a workout on the level scale: grows with duration^0.6 and
 * (smoothed) intensity^4.4, plus a small bonus for longer unbroken work. A
 * zone's level is its share of this, so every zone sits on one scale and a 5 in
 * one zone is about as hard as a 5 in another.
 */
export function workoutStress(w: Workout, ftp: number): number {
  const series = powerSeries(w, ftp);
  const np = smoothedNp(w, ftp) / ftp;
  if (!np || series.length < 30) return 0;
  const minutes = series.length / 60;
  return Math.exp(0.634 + 4.36 * Math.log(np) + 0.613 * Math.log(minutes) + 0.066 * Math.log(Math.max(0.1, workRunMinutes(series))));
}

/** The level of a workout in a given zone. */
function zoneLevel(w: Workout, ftp: number, zone: LevelZone): number {
  const series = powerSeries(w, ftp);
  const i = LEVEL_ZONES.indexOf(zone);
  return zoneShares(series)[i] * ZONE_SCALE[i] * workoutStress(w, ftp);
}

/** Which zone a workout trains (by NP-weighted time in zone) and how hard it is within it. */
export function rateWorkout(w: Workout, ftp: number, opts: { minBlockSeconds?: Partial<Record<LevelZone, number>>; minLevel?: number } = {}): WorkoutRating {
  if (isTest(w)) return { zone: 'test', level: 1 };
  const blocks = workBlocks(w, ftp);
  const weight = new Map<LevelZone, number>();
  for (const b of blocks) {
    if (b.zone === 'recovery') continue;
    // unplanned rides: efforts shorter than this don't count toward the zone
    if (b.duration < (opts.minBlockSeconds?.[b.zone] ?? 0)) continue;
    // short hard efforts matter more than their minutes suggest
    const boost = b.zone === 'anaerobic' ? 4 : b.zone === 'vo2max' ? 2.5 : b.zone === 'threshold' ? 1.5 : b.zone === 'sweetspot' ? 1.3 : 1;
    weight.set(b.zone, (weight.get(b.zone) ?? 0) + b.duration * Math.pow(b.frac, 4) * boost);
  }
  // heaviest zone first; with a minimum level, a zone too slight to matter (a few sprints in a long easy ride) is passed over
  const ranked = [...weight].sort((a, b) => b[1] - a[1]).map(([z]) => z);
  const zone = opts.minLevel == null ? ranked[0] : ranked.find((z) => zoneLevel(w, ftp, z) >= opts.minLevel!);
  if (!zone) return { zone: 'recovery', level: 1 };
  return { zone, level: clamp(zoneLevel(w, ftp, zone)) };
}

/** Unplanned rides are only rated for this long after they were ridden. */
export const RIDE_RATING_DAYS = 30;

/**
 * Rate a ride that wasn't tied to a workout (outdoors, Zwift group rides…) from
 * its 1 Hz power. Power is averaged into one-minute steps, so coasting and
 * noise wash out, except hard efforts (5 s average above anaerobic pace, 8 s or
 * longer), which stay as steps of their own so sprints count. The result is
 * rated like a workout of those steps: climbs of 3 minutes or more, VO2max
 * efforts of 30 s or more and sprints decide the zone, but a zone must be
 * worth at least a level 1.5 to count (a few sprints don't make a long easy
 * ride an anaerobic one). Long easy rides are endurance; the rest are unrated.
 */
export function rateRide(power: number[], ftp: number): WorkoutRating | undefined {
  if (!ftp || power.length < 20 * 60) return undefined;
  const n = power.length;
  const hard = new Array<boolean>(n).fill(false);
  const sum5 = (i: number) => {
    let t = 0;
    for (let k = i - 2; k <= i + 2; k++) t += power[Math.min(n - 1, Math.max(0, k))];
    return t / 5;
  };
  for (let i = 0; i < n; i++) hard[i] = sum5(i) >= 1.21 * ftp;
  const steps: Step[] = [];
  let run: number[] = []; // seconds of the current easy-or-steady stretch
  const flushRun = () => {
    for (let i = 0; i < run.length; i += 60) {
      const chunk = run.slice(i, i + 60);
      if (chunk.length >= 20) steps.push({ type: 'steady', duration: chunk.length, power: chunk.reduce((a, b) => a + b, 0) / chunk.length / ftp });
    }
    run = [];
  };
  for (let i = 0; i < n; ) {
    if (!hard[i]) {
      run.push(power[i++]);
      continue;
    }
    let j = i;
    while (j < n && hard[j]) j++;
    if (j - i >= 8) {
      flushRun();
      const eff = power.slice(i, j);
      // sprint watts are unbounded; beyond 200% FTP they stop meaning more stress
      steps.push({ type: 'steady', duration: eff.length, power: Math.min(2, eff.reduce((a, b) => a + b, 0) / eff.length / ftp) });
    } else run.push(...power.slice(i, j));
    i = j;
  }
  flushRun();
  const r = rateWorkout({ name: 'Ride', steps }, ftp, { minBlockSeconds: { tempo: 180, sweetspot: 180, threshold: 180, vo2max: 30, anaerobic: 8 }, minLevel: 1.5 });
  if (r.zone === 'recovery' || r.zone === 'test') return undefined;
  // an easy hour or less isn't training in that zone
  if (r.zone === 'endurance' && n < 60 * 60) return undefined;
  return r;
}

/** Level of a steady endurance ride of the given length, for rides with no known workout. */
export function enduranceLevelForRide(minutes: number, avgFraction = 0.65): number {
  const series = Array.from({ length: Math.round(minutes * 60) }, () => avgFraction);
  return clamp(zoneShares(series)[0] * ZONE_SCALE[0] * Math.exp(0.634 + 4.36 * Math.log(avgFraction) + 0.613 * Math.log(minutes) + 0.066 * Math.log(minutes)));
}

export type Outcome = 'pass' | 'struggle' | 'fail';

/**
 * How a ride went against its workout: the share of target power held on the
 * work intervals (laps whose target is ≥ 75% FTP) and how much of the workout
 * was ridden.
 */
export function rideOutcome(ride: RideRecord, plannedSeconds: number): { outcome: Outcome; compliance: number; coverage: number } {
  let work = 0;
  let held = 0;
  for (const lap of ride.laps) {
    if (!lap.target || lap.target < 0.75 * ride.ftp) continue;
    const s = ride.samples.slice(lap.startIndex, lap.endIndex);
    if (!s.length) continue;
    const avg = s.reduce((a, x) => a + x.power, 0) / s.length;
    work += s.length;
    held += s.length * Math.min(1.05, avg / lap.target);
  }
  const compliance = work ? held / work : 1;
  const coverage = plannedSeconds ? Math.min(1, ride.samples.length / plannedSeconds) : 1;
  const score = Math.min(compliance, coverage + 0.02);
  // how it felt counts too: "all out" on a workout that only just passed is a struggle
  const feel = ride.feel ?? 3;
  const outcome: Outcome = score >= 0.95 ? (feel >= 5 && score < 0.98 ? 'struggle' : 'pass') : score >= 0.85 ? 'struggle' : 'fail';
  return { outcome, compliance, coverage };
}

/**
 * A workout name the way other apps put it on Strava, normalized for matching:
 * "Zwift - TrainerRoad: Warlow -1" and "Warlow -1" both become "warlow -1".
 */
export function normalizeWorkoutName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/^zwift\s*[-–:]\s*/, '')
    .replace(/^trainerroad\s*[-–:]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The workout a Strava ride was, by name: the calendar workout it completed if
 * the names match, else a library or calendar workout with the same name.
 */
export function stravaWorkout(a: StravaActivity, calendar: PlannedWorkout[], library: Workout[]): Workout | undefined {
  if (!isRide(a.sportType)) return undefined;
  const key = normalizeWorkoutName(a.name);
  if (!key) return undefined;
  const linked = calendar.find((p) => p.stravaId === a.id)?.workout;
  if (linked && normalizeWorkoutName(linked.name) === key) return linked;
  return library.find((w) => normalizeWorkoutName(w.name) === key) ?? calendar.find((p) => normalizeWorkoutName(p.workout.name) === key)?.workout;
}

/**
 * A workout's normalized power computed the standard way (and the way Strava
 * computes a ride's): the fourth-power mean of the 30-second rolling average.
 * Unlike plannedStats' NP, this smooths short on/off efforts the same way the
 * ride's NP was smoothed, so the two compare like for like. Free steps count as 0 W.
 */
export function smoothedNp(w: Workout, ftp: number): number {
  const secs: number[] = [];
  for (const iv of flatten(w)) {
    const n = Math.round(iv.duration);
    for (let i = 0; i < n; i++) secs.push(iv.free ? 0 : toWatts(intervalPowerAt(iv, i + 0.5), iv.unit, ftp));
  }
  if (secs.length < 30) return 0;
  let win = 0;
  let sum4 = 0;
  let count = 0;
  for (let i = 0; i < secs.length; i++) {
    win += secs[i];
    if (i >= 30) win -= secs[i - 30];
    if (i >= 29) {
      sum4 += Math.pow(win / 30, 4);
      count++;
    }
  }
  return Math.pow(sum4 / count, 0.25);
}

/**
 * How a Strava ride went against its workout, from the summary alone (no laps):
 * normalized power against the workout's planned NP (smoothed the same way), and moving time against its
 * length. Same thresholds as rideOutcome. Undefined without power-meter data.
 */
export function activityOutcome(a: StravaActivity, w: Workout, ftp: number): { outcome: Outcome; compliance: number; coverage: number } | undefined {
  if (!a.deviceWatts || !a.weightedWatts) return undefined;
  const planned = plannedStats(flatten(w), ftp);
  const np = smoothedNp(w, ftp);
  if (!np || !planned.duration) return undefined;
  const compliance = Math.min(1.05, a.weightedWatts / np);
  const coverage = Math.min(1, a.movingTime / planned.duration);
  const score = Math.min(compliance, coverage + 0.02);
  const outcome: Outcome = score >= 0.95 ? 'pass' : score >= 0.85 ? 'struggle' : 'fail';
  return { outcome, compliance, coverage };
}

export function applyOutcome(levels: Levels, r: WorkoutRating, outcome: Outcome, feel = 3): Levels {
  if (r.zone === 'recovery' || r.zone === 'test') return levels;
  const L = levels[r.zone];
  // first workout in a zone sets the starting point
  if (L == null) {
    const first = outcome === 'pass' ? r.level : outcome === 'struggle' ? r.level - 0.5 : r.level - 1;
    return { ...levels, [r.zone]: clamp(first) };
  }
  let next = L;
  if (outcome === 'pass') {
    if (r.level >= L - 0.5) next = Math.max(L, r.level) + 0.2 + (feel <= 2 ? 0.3 : 0);
  } else if (outcome === 'fail') {
    if (r.level <= L + 0.5) next = L - 0.3;
  }
  return { ...levels, [r.zone]: clamp(next) };
}

/**
 * Untrained zones lose 0.1 per week after 4 weeks. `trained` holds each zone's
 * level as of the last workout in it, so decay is always measured from that
 * level, never from an already-decayed one.
 */
function decay(trained: Levels, lastTrained: Partial<Record<LevelZone, number>>, now: number): Levels {
  const out = { ...trained };
  for (const z of LEVEL_ZONES) {
    const last = lastTrained[z];
    const L = trained[z];
    if (last == null || L == null) continue;
    const weeks = (now - last) / (7 * 86_400_000) - 4;
    if (weeks > 0) out[z] = clamp(L - 0.1 * Math.floor(weeks));
  }
  return out;
}

export interface LevelEvent {
  date: string;
  name: string;
  zone: LevelZone;
  workoutLevel: number;
  outcome: Outcome;
  before: number | null;
  after: number;
}

/**
 * Replays every ride (oldest first) to get today's levels. A ride's workout is
 * the calendar workout it completed, or a library workout with the same name.
 * Strava rides whose name matches a workout (e.g. "Zwift - TrainerRoad: Warlow -1")
 * are rated as that workout, judged from their summary power and duration at the
 * FTP in effect that day (`ftpAt`). Other long, steady Strava rides count as endurance work.
 */
export function computeLevels(
  rides: RideRecord[],
  acts: StravaActivity[],
  calendar: PlannedWorkout[],
  library: Workout[],
  ftp: number,
  now = Date.now(),
  /** FTP in effect at a time, for rides that didn't save theirs (Strava); defaults to `ftp` */
  ftpAt: (t: number) => number = () => ftp,
  /** 1 Hz power of Strava activities by id, to rate recent rides that weren't a known workout */
  powerById: ReadonlyMap<string, number[]> = new Map(),
): { levels: Levels; history: LevelEvent[] } {
  const byRide = new Map(calendar.filter((p) => p.rideId).map((p) => [p.rideId!, p.workout]));
  const byName = new Map(library.map((w) => [w.name, w]));
  type Ev = { t: number; name: string; rating: WorkoutRating; outcome: Outcome; feel?: number };
  const evs: Ev[] = [];
  for (const r of rides) {
    const w = byRide.get(r.id) ?? (r.workoutName ? byName.get(r.workoutName) : undefined);
    if (!w) continue;
    const rideFtp = r.ftp || ftp;
    const rating = rateWorkout(w, rideFtp);
    const { outcome } = rideOutcome(r, plannedStats(flatten(w), rideFtp).duration);
    evs.push({ t: r.startTime, name: r.name, rating, outcome, feel: r.feel });
  }
  const isCopy = stravaCopyChecker(rides);
  for (const a of acts) {
    if (!isRide(a.sportType) || isCopy(a)) continue;
    const actFtp = ftpAt(a.start);
    // a workout ridden in another app (TrainerRoad, Zwift…) and matched by name
    const w = stravaWorkout(a, calendar, library);
    if (w) {
      const rating = rateWorkout(w, actFtp);
      const res = activityOutcome(a, w, actFtp);
      if (res) evs.push({ t: a.start, name: a.name, rating, outcome: res.outcome });
      if (res || rating.zone === 'test' || rating.zone === 'recovery') continue;
    }
    // any other recent ride with power: rated from what was actually ridden
    const power = powerById.get(a.id);
    if (power && a.deviceWatts && now - a.start <= RIDE_RATING_DAYS * 86400000) {
      const rating = rateRide(power, actFtp);
      if (rating) evs.push({ t: a.start, name: a.name, rating, outcome: 'pass' });
      continue;
    }
    if (a.movingTime < 75 * 60) continue;
    const np = a.weightedWatts && a.deviceWatts ? a.weightedWatts : undefined;
    if (!np || np / actFtp >= 0.78) continue;
    const minutes = a.movingTime / 60;
    evs.push({ t: a.start, name: a.name, rating: { zone: 'endurance', level: enduranceLevelForRide(minutes) }, outcome: 'pass' });
  }
  evs.sort((x, y) => x.t - y.t);
  // each zone's level as of its last workout (undecayed)
  let trained = startLevels();
  const last: Partial<Record<LevelZone, number>> = {};
  const history: LevelEvent[] = [];
  for (const e of evs) {
    if (e.rating.zone === 'recovery' || e.rating.zone === 'test') continue;
    const z = e.rating.zone;
    const current = decay(trained, last, e.t);
    const before = current[z];
    const after = applyOutcome(current, e.rating, e.outcome, e.feel)[z]!;
    trained = { ...trained, [z]: after };
    last[z] = e.t;
    history.push({ date: dayKey(e.t), name: e.name, zone: z, workoutLevel: e.rating.level, outcome: e.outcome, before, after });
  }
  return { levels: decay(trained, last, now), history };
}

/** How a workout compares with the rider's current level in its zone. */
export function difficultyLabel(r: WorkoutRating, levels: Levels): { label: string; cls: string } {
  if (r.zone === 'recovery') return { label: 'Recovery', cls: 'diff-easy' };
  if (r.zone === 'test') return { label: 'Test', cls: 'diff-test' };
  const L = levels[r.zone];
  if (L == null) return { label: 'Not rated yet', cls: 'diff-unknown' };
  const d = r.level - L;
  if (d <= -1) return { label: 'Easy', cls: 'diff-easy' };
  if (d <= 0.5) return { label: 'Productive', cls: 'diff-productive' };
  if (d <= 1.5) return { label: 'Challenging', cls: 'diff-challenging' };
  return { label: 'Very hard', cls: 'diff-hard' };
}
