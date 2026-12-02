// Progression levels: how hard a workout is within its training zone (1–10),
// and how far the rider has progressed in each zone.
//
// Athlete levels aren't stored. They are replayed from ride history every time,
// so they're always consistent with the rides (and sync for free):
//   - finishing a workout at or above your level raises the level to it (+0.2),
//   - failing one at or below your level lowers it a little,
//   - a zone you haven't trained in for 4+ weeks slowly decays,
//   - an FTP change resets each zone as if its last ride had been judged at the
//     new FTP: the same watts are a smaller share of a higher FTP, so a raise
//     lowers the levels (and a drop raises them). Past rides keep the rating
//     they had at the FTP they were ridden at.

import type { RideRecord } from '../app/recorder';
import { flatten, intervalFtpFraction, intervalPowerAt, plannedStats, toWatts, type Workout } from '../workout/model';
import { settleSkip } from './actual';
import type { FtpChange } from '../storage/types';
import { dayKey, dayStart, stravaCopyChecker } from './load';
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
 * How much a zone's level moves per unit of intensity (fraction of FTP): the
 * intensity term of each zone's formula in rateWorkout. An FTP change rescales
 * a ride's intensity, and this turns that into a level change.
 */
export const LEVEL_PER_INTENSITY: Record<LevelZone, number> = { endurance: 10, tempo: 15, sweetspot: 20, threshold: 25, vo2max: 20, anaerobic: 10 };

/** Which zone a workout trains (by NP-weighted time in zone) and how hard it is within it. */
export function rateWorkout(w: Workout, ftp: number): WorkoutRating {
  const { zone, level } = rateDetail(w, ftp);
  return { zone, level };
}

/** rateWorkout plus the average intensity (fraction of FTP) of the work it rated. */
function rateDetail(w: Workout, ftp: number): WorkoutRating & { intensity?: number } {
  if (isTest(w)) return { zone: 'test', level: 1 };
  const blocks = workBlocks(w, ftp);
  const weight = new Map<LevelZone, number>();
  for (const b of blocks) {
    if (b.zone === 'recovery') continue;
    // short hard efforts matter more than their minutes suggest
    const boost = b.zone === 'anaerobic' ? 4 : b.zone === 'vo2max' ? 2.5 : b.zone === 'threshold' ? 1.5 : b.zone === 'sweetspot' ? 1.3 : 1;
    weight.set(b.zone, (weight.get(b.zone) ?? 0) + b.duration * Math.pow(b.frac, 4) * boost);
  }
  let zone: LevelZone | undefined;
  let best = 0;
  for (const [z, v] of weight) {
    if (v > best) {
      best = v;
      zone = z;
    }
  }
  if (!zone) return { zone: 'recovery', level: 1 };
  const inZone = blocks.filter((b) => b.zone === zone);
  // for endurance, everything at or above endurance pace counts (tempo bits make it harder, not different)
  const counted = zone === 'endurance' ? blocks.filter((b) => b.frac >= 0.56) : inZone;
  const secs = counted.reduce((a, b) => a + b.duration, 0);
  const tiz = secs / 60;
  const longest = Math.max(...inZone.map((b) => b.duration)) / 60;
  const avg = counted.reduce((a, b) => a + b.frac * b.duration, 0) / Math.max(1, secs);
  const total = plannedStats(flatten(w), ftp).duration / 60;
  const k = LEVEL_PER_INTENSITY[zone];
  let level: number;
  switch (zone) {
    case 'endurance':
      level = 1 + (total - 45) / 22 + (avg - 0.65) * k;
      break;
    case 'tempo':
      level = tiz / 12 + longest / 30 + (avg - 0.82) * k;
      break;
    case 'sweetspot':
      level = tiz / 9 + longest / 30 + (avg - 0.91) * k;
      break;
    case 'threshold':
      level = tiz / 7 + longest / 25 + (avg - 1.0) * k;
      break;
    case 'vo2max':
      level = tiz / 4 + longest / 3 + (avg - 1.15) * k;
      break;
    case 'anaerobic':
      level = tiz / 1.2 + longest * 2 + (avg - 1.4) * k;
      break;
  }
  return { zone, level: clamp(level), intensity: avg };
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
    const all = ride.samples.slice(lap.startIndex, lap.endIndex);
    // ignore the settle window at the start of each lap, like comparePlan
    const s = all.slice(settleSkip(all.length));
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
  /** 'ride': a ride moved the level; 'ftp': an FTP change reset it */
  kind: 'ride' | 'ftp';
  date: string;
  name: string;
  zone: LevelZone;
  /** the ride (RideBox ride or Strava activity id) */
  id?: string;
  /** the workout's level, at the FTP it was ridden at (rides only) */
  workoutLevel?: number;
  outcome?: Outcome;
  /** FTP before and after (FTP changes only) */
  fromFtp?: number;
  toFtp?: number;
  before: number | null;
  after: number;
}

/** FTP changes from the settings' history, oldest first, with the FTP before each (the placeholder first entry is only a "before"). */
export function ftpChanges(history: FtpChange[] | undefined): { from: string; fromFtp: number; toFtp: number }[] {
  const h = [...(history ?? [])].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  const out: { from: string; fromFtp: number; toFtp: number }[] = [];
  for (let i = 1; i < h.length; i++) if (h[i].ftp !== h[i - 1].ftp) out.push({ from: h[i].from, fromFtp: h[i - 1].ftp, toFtp: h[i].ftp });
  return out;
}

/**
 * Replays every ride (oldest first) to get today's levels. A ride's workout is
 * the calendar workout it completed, or a library workout with the same name.
 * Strava rides whose name matches a workout (e.g. "Zwift - TrainerRoad: Warlow -1")
 * are rated as that workout, judged from their summary power and duration at the
 * FTP in effect that day (`ftpAt`). Other long, steady Strava rides count as endurance work.
 *
 * At each FTP change in `ftpHistory` (up to `now`), every rated zone is reset as if
 * its last ride had been judged at the new FTP: that ride's intensity is rescaled
 * (ridden FTP / new FTP, the watts stay the same), the ride keeps its zone, and the
 * zone's level moves by however much that ride's rating moves. So a 10% FTP raise
 * after a 2x20 at 100% (threshold 6.5) re-rates it at about 91% (4.2), and the
 * threshold level drops by 2.3. Several changes with no ride between add up.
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
  /** the settings' FTP history: each change resets the levels */
  ftpHistory?: FtpChange[],
): { levels: Levels; history: LevelEvent[] } {
  const byRide = new Map(calendar.filter((p) => p.rideId).map((p) => [p.rideId!, p.workout]));
  const byName = new Map(library.map((w) => [w.name, w]));
  /** `ftp`: the FTP it was judged at; `intensity`: its work's average fraction of that FTP */
  type Ev = { t: number; id: string; name: string; rating: WorkoutRating; outcome: Outcome; feel?: number; ftp: number; intensity?: number };
  const evs: Ev[] = [];
  for (const r of rides) {
    const w = byRide.get(r.id) ?? (r.workoutName ? byName.get(r.workoutName) : undefined);
    if (!w) continue;
    const rideFtp = r.ftp || ftp;
    const { intensity, ...rating } = rateDetail(w, rideFtp);
    const { outcome } = rideOutcome(r, plannedStats(flatten(w), rideFtp).duration);
    evs.push({ t: r.startTime, id: r.id, name: r.name, rating, outcome, feel: r.feel, ftp: rideFtp, intensity });
  }
  const isCopy = stravaCopyChecker(rides);
  for (const a of acts) {
    if (!isRide(a.sportType) || isCopy(a)) continue;
    const actFtp = ftpAt(a.start);
    // a workout ridden in another app (TrainerRoad, Zwift…) and matched by name
    const w = stravaWorkout(a, calendar, library);
    if (w) {
      const { intensity, ...rating } = rateDetail(w, actFtp);
      const res = activityOutcome(a, w, actFtp);
      if (res) evs.push({ t: a.start, id: a.id, name: a.name, rating, outcome: res.outcome, ftp: actFtp, intensity });
      if (res || rating.zone === 'test' || rating.zone === 'recovery') continue;
    }
    if (a.movingTime < 75 * 60) continue;
    const np = a.weightedWatts && a.deviceWatts ? a.weightedWatts : undefined;
    if (!np || np / actFtp >= 0.78) continue;
    const minutes = a.movingTime / 60;
    const rating: WorkoutRating = { zone: 'endurance', level: clamp(1 + (minutes - 45) / 22) };
    evs.push({ t: a.start, id: a.id, name: a.name, rating, outcome: 'pass', ftp: actFtp, intensity: np / actFtp });
  }
  // FTP changes take effect at the start of their day, before that day's rides
  const changes = ftpChanges(ftpHistory)
    .map((c) => ({ ...c, t: dayStart(c.from).getTime() }))
    .filter((c) => c.t <= now);
  type Step = { t: number; ride?: Ev; change?: (typeof changes)[number] };
  const steps: Step[] = [...evs.map((ride) => ({ t: ride.t, ride })), ...changes.map((change) => ({ t: change.t, change }))];
  steps.sort((x, y) => x.t - y.t || (x.change ? -1 : 0) - (y.change ? -1 : 0));
  // each zone's level as of its last workout (undecayed)
  let trained = startLevels();
  const last: Partial<Record<LevelZone, number>> = {};
  // each zone's last ride, and the FTP its level is currently judged against
  const lastRide: Partial<Record<LevelZone, { ftp: number; intensity: number; judgedAt: number }>> = {};
  const history: LevelEvent[] = [];
  for (const { t, ride: e, change } of steps) {
    if (change) {
      for (const z of LEVEL_ZONES) {
        const lr = lastRide[z];
        if (trained[z] == null || !lr) continue;
        // the last ride's intensity at the FTP the level was judged at, and at the new FTP
        const was = (lr.intensity * lr.ftp) / lr.judgedAt;
        const atNew = (lr.intensity * lr.ftp) / change.toFtp;
        lr.judgedAt = change.toFtp;
        const before = decay(trained, last, t)[z];
        trained = { ...trained, [z]: clamp(trained[z]! - (was - atNew) * LEVEL_PER_INTENSITY[z]) };
        const after = decay(trained, last, t)[z]!;
        history.push({ kind: 'ftp', date: change.from, name: `FTP ${change.fromFtp} → ${change.toFtp} W`, zone: z, fromFtp: change.fromFtp, toFtp: change.toFtp, before, after });
      }
      continue;
    }
    if (!e || e.rating.zone === 'recovery' || e.rating.zone === 'test') continue;
    const z = e.rating.zone;
    const current = decay(trained, last, e.t);
    const before = current[z];
    const after = applyOutcome(current, e.rating, e.outcome, e.feel)[z]!;
    trained = { ...trained, [z]: after };
    last[z] = e.t;
    if (e.intensity != null) lastRide[z] = { ftp: e.ftp, intensity: e.intensity, judgedAt: e.ftp };
    else delete lastRide[z];
    history.push({ kind: 'ride', date: dayKey(e.t), id: e.id, name: e.name, zone: z, workoutLevel: e.rating.level, outcome: e.outcome, before, after });
  }
  return { levels: decay(trained, last, now), history };
}

export interface RatingWhenRidden {
  rating: WorkoutRating;
  /** the rider's level in that zone just before the ride */
  levels: Levels;
}

/**
 * How each ridden workout rated on the day: its level at the FTP it was ridden
 * at, against the rider's level just before it. Keyed by ride / activity id, so
 * past workouts keep their difficulty after the FTP (and the levels) change.
 */
export function ratingsWhenRidden(history: LevelEvent[]): Map<string, RatingWhenRidden> {
  const m = new Map<string, RatingWhenRidden>();
  for (const h of history) {
    if (h.kind !== 'ride' || !h.id || h.workoutLevel == null) continue;
    m.set(h.id, { rating: { zone: h.zone, level: h.workoutLevel }, levels: { ...startLevels(), [h.zone]: h.before } });
  }
  return m;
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
