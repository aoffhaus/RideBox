// Recovery data from Garmin Connect (sleep, HRV, resting heart rate, Body
// Battery, stress, training readiness), one record per calendar day. The
// Worker fetches and boils it down (worker/garmin.ts); the app's Fitness page,
// the Claude connector and the in-app coach all read this same shape.

export interface GarminDay {
  /** the rider's calendar day, YYYY-MM-DD. Sleep is the night that ended this morning. */
  date: string;
  sleep?: {
    /** Garmin sleep score, 0-100 */
    score?: number;
    /** EXCELLENT / GOOD / FAIR / POOR */
    quality?: string;
    /** seconds asleep */
    seconds?: number;
    deepSeconds?: number;
    lightSeconds?: number;
    remSeconds?: number;
    awakeSeconds?: number;
    awakeCount?: number;
    avgStress?: number;
  };
  hrv?: {
    /** last night's average, ms */
    lastNight?: number;
    weeklyAvg?: number;
    /** the rider's balanced range (from their baseline), ms */
    baselineLow?: number;
    baselineHigh?: number;
    /** BALANCED / UNBALANCED / LOW / POOR */
    status?: string;
    feedback?: string;
  };
  restingHr?: number;
  bodyBattery?: { high?: number; low?: number; charged?: number; drained?: number; atWake?: number };
  /** average all-day stress, 0-100 */
  stressAvg?: number;
  readiness?: {
    /** Garmin training readiness, 0-100 */
    score?: number;
    /** e.g. HIGH, MODERATE, LOW, POOR */
    level?: string;
    feedback?: string;
    /** hours until recovered from recent training, per Garmin */
    recoveryHours?: number;
  };
  steps?: number;
}

export interface RecoveryResponse {
  days: GarminDay[];
  /** set when some days couldn't be refreshed (the cached ones are still returned) */
  error?: string;
}

/** True when a day has any of the numbers RideBox uses. */
export const hasData = (d: GarminDay) => !!(d.sleep || d.hrv || d.restingHr || d.bodyBattery || d.stressAvg || d.readiness);

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const txt = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {});
/** Drops undefined fields, and returns undefined when nothing is left. */
function compact<T extends Record<string, unknown>>(o: T): T | undefined {
  const out = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
  return Object.keys(out).length ? out : undefined;
}
const humanize = (s: string | undefined) => s?.toLowerCase().replace(/_/g, ' ');

/** Garmin's raw responses for one day (any can be missing). */
export interface RawGarminDay {
  sleep?: unknown;
  hrv?: unknown;
  summary?: unknown;
  readiness?: unknown;
}

/** Boils Garmin's responses down to a GarminDay. */
export function summarizeDay(date: string, raw: RawGarminDay): GarminDay {
  const sleepRoot = obj(raw.sleep);
  const s = obj(sleepRoot.dailySleepDTO);
  const scores = obj(obj(s.sleepScores).overall);
  const hrvRoot = obj(raw.hrv);
  const h = obj(hrvRoot.hrvSummary);
  const base = obj(h.baseline);
  const u = obj(raw.summary);
  // training readiness comes as a list of snapshots: prefer the morning one, else the latest
  const snaps = (Array.isArray(raw.readiness) ? raw.readiness : raw.readiness ? [raw.readiness] : []).map(obj).filter((r) => num(r.score) !== undefined);
  const morning = snaps.find((r) => r.inputContext === 'AFTER_WAKEUP_RESET');
  const latest = [...snaps].sort((a, b) => String(b.timestampLocal ?? b.timestamp ?? '').localeCompare(String(a.timestampLocal ?? a.timestamp ?? '')))[0];
  const r = morning ?? latest ?? {};
  const recoveryMin = r.recoveryTimeChangePhrase === 'REACHED_ZERO' ? 0 : num(r.recoveryTime);

  return {
    date,
    sleep: compact({
      score: num(scores.value),
      quality: txt(scores.qualifierKey),
      seconds: num(s.sleepTimeSeconds),
      deepSeconds: num(s.deepSleepSeconds),
      lightSeconds: num(s.lightSleepSeconds),
      remSeconds: num(s.remSleepSeconds),
      awakeSeconds: num(s.awakeSleepSeconds),
      awakeCount: num(s.awakeCount),
      avgStress: num(s.avgSleepStress),
    }),
    hrv: compact({
      lastNight: num(h.lastNightAvg) ?? num(sleepRoot.avgOvernightHrv),
      weeklyAvg: num(h.weeklyAvg),
      baselineLow: num(base.balancedLow),
      baselineHigh: num(base.balancedUpper),
      status: txt(h.status),
      feedback: humanize(txt(h.feedbackPhrase)),
    }),
    restingHr: num(u.restingHeartRate) ?? num(sleepRoot.restingHeartRate),
    bodyBattery: compact({
      high: num(u.bodyBatteryHighestValue),
      low: num(u.bodyBatteryLowestValue),
      charged: num(u.bodyBatteryChargedValue),
      drained: num(u.bodyBatteryDrainedValue),
      atWake: num(u.bodyBatteryAtWakeTime),
    }),
    // Garmin reports -1/-2 when there wasn't enough data
    stressAvg: (num(u.averageStressLevel) ?? -1) >= 0 ? num(u.averageStressLevel) : undefined,
    readiness: compact({
      score: num(r.score),
      level: txt(r.level),
      feedback: humanize(txt(r.feedbackShort)),
      recoveryHours: recoveryMin === undefined ? undefined : Math.round((recoveryMin / 60) * 10) / 10,
    }),
    steps: num(u.totalSteps),
  };
}

/** Plain-language read of HRV against the rider's own baseline. */
export function hrvVsBaseline(h: GarminDay['hrv']): 'below' | 'within' | 'above' | undefined {
  if (!h?.lastNight || h.baselineLow == null || h.baselineHigh == null) return undefined;
  return h.lastNight < h.baselineLow ? 'below' : h.lastNight > h.baselineHigh ? 'above' : 'within';
}

/** Compact rows for Claude (the connector and the coach): short keys, no empty fields. */
export function forClaude(days: GarminDay[]) {
  return days.filter(hasData).map((d) =>
    compact({
      date: d.date,
      sleep_score: d.sleep?.score,
      sleep_hours: d.sleep?.seconds != null ? Math.round((d.sleep.seconds / 3600) * 10) / 10 : undefined,
      hrv_ms: d.hrv?.lastNight,
      hrv_7d_avg_ms: d.hrv?.weeklyAvg,
      hrv_baseline_ms: d.hrv?.baselineLow != null && d.hrv?.baselineHigh != null ? `${d.hrv.baselineLow}-${d.hrv.baselineHigh}` : undefined,
      hrv_status: humanize(d.hrv?.status),
      resting_hr: d.restingHr,
      body_battery_at_wake: d.bodyBattery?.atWake,
      body_battery_high: d.bodyBattery?.high,
      stress_avg: d.stressAvg,
      training_readiness: d.readiness?.score,
      readiness_level: humanize(d.readiness?.level),
      readiness_feedback: d.readiness?.feedback,
      garmin_recovery_hours: d.readiness?.recoveryHours,
    }),
  );
}
