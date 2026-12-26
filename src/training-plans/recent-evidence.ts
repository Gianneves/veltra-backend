import type { Activity } from 'src/activities/entities/activity.entity';
import type { AthleteLevel } from './athlete-profile.service';
import { assessRaceTarget, type RaceTargetAssessment } from './race-target';

export const MIN_PACE_SEC_PER_KM = 150;
export const MAX_PACE_SEC_PER_KM = 600;
export const EVIDENCE_WINDOW_DAYS = 90;
export const EVIDENCE_DISTANCES_KM = [3, 5, 10, 15, 21.0975, 42.195] as const;
export const BENCHMARK_INCONSISTENCY_RATIO = 0.95;

export type RecentBestEffortSource = 'laps' | 'activity' | 'benchmark';

export interface RecentBestEffort {
  distanceKm: number;
  timeSeconds: number;
  paceSecondsPerKm: number;
  source: RecentBestEffortSource;
  achievedAt: string | null;
}

export interface VerifiedBenchmarkInput {
  timeSeconds: number;
  verifiedAt?: string | Date | null;
}

export interface ReferencePerformance {
  vdot: number;
  effort: RecentBestEffort;
}

export interface DerivedPaces {
  easy: number;
  recovery: number;
  threshold: number;
  interval: number;
  rep: number;
  goal: number;
}

export interface BenchmarkConsistency {
  declaredSeconds: number;
  equivalentSeconds: number;
  thresholdSeconds: number;
  inconsistent: boolean;
}

export interface ResolvedPlanPaces {
  paces: DerivedPaces;
  assessment?: RaceTargetAssessment;
  source: 'evidence' | 'fallback';
  reference?: ReferencePerformance;
  threeKmEquivalentSeconds?: number;
}

export interface PlanPacesInput {
  level: AthleteLevel;
  targetDistanceMeters: number;
  targetTime?: number | null;
  totalWeeks: number;
  recentFormHasData: boolean;
  runBestEfforts: RecentBestEffort[];
  verifiedBenchmark?: VerifiedBenchmarkInput | null;
  benchmarkInconsistentMaintained?: boolean;
  easyPaceDemonstrated?: number;
}

const VDOT_VO2_CONSTANT = 4.6;
const VDOT_VO2_LINEAR = 0.182258;
const VDOT_VO2_QUADRATIC = 0.000104;
const MIN_GUARDED_SECONDS = 0;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round(value: number, decimals = 0): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function isRun(activity: Activity): boolean {
  if (!activity.type && !activity.sport_type) return true;
  return activity.type === 'Run' || activity.sport_type === 'Run';
}

function activityDate(activity: Activity): Date | undefined {
  return activity.start_date_local ?? activity.start_date ?? undefined;
}

function isValidPace(pace: number): boolean {
  return (
    Number.isFinite(pace) &&
    pace >= MIN_PACE_SEC_PER_KM &&
    pace <= MAX_PACE_SEC_PER_KM
  );
}

function paceOfActivity(activity: Activity): number | undefined {
  if (!activity.distance || !activity.moving_time) return undefined;
  const pace = activity.moving_time / (activity.distance / 1000);
  if (!isValidPace(pace)) return undefined;
  return pace;
}

function toIsoDate(value: Date | undefined): string | null {
  return value ? value.toISOString() : null;
}

interface ValidLap {
  distance: number;
  movingTime: number;
}

function validLaps(activity: Activity): ValidLap[] {
  const laps: ValidLap[] = [];

  for (const lap of activity.laps ?? []) {
    if (!lap || !(lap.distance > 0) || !(lap.moving_time > 0)) continue;
    const pace = lap.moving_time / (lap.distance / 1000);
    if (!isValidPace(pace)) continue;
    laps.push({ distance: lap.distance, movingTime: lap.moving_time });
  }

  return laps;
}

function bestLapSegmentSeconds(
  laps: ValidLap[],
  targetMeters: number,
): number | undefined {
  let best: number | undefined;

  for (let start = 0; start < laps.length; start++) {
    let distance = 0;
    let time = 0;
    let reached = false;

    for (let index = start; index < laps.length; index++) {
      const lap = laps[index];
      const remaining = targetMeters - distance;

      if (lap.distance >= remaining) {
        time += lap.movingTime * (remaining / lap.distance);
        distance = targetMeters;
        reached = true;
        break;
      }

      distance += lap.distance;
      time += lap.movingTime;
    }

    if (!reached) continue;
    const pace = time / (targetMeters / 1000);
    if (!isValidPace(pace)) continue;
    if (best === undefined || time < best) best = time;
  }

  return best;
}

export function extractBestEffortForRun(
  activity: Activity,
  distanceKm: number,
): RecentBestEffort | null {
  if (!activity || !(activity.distance >= distanceKm * 1000)) return null;
  const averagePace = paceOfActivity(activity);
  if (averagePace === undefined) return null;

  const laps = validLaps(activity);
  const lapsTime = bestLapSegmentSeconds(laps, distanceKm * 1000);

  let rawTime: number;
  let source: RecentBestEffortSource;

  if (lapsTime !== undefined) {
    rawTime = lapsTime;
    source = 'laps';
  } else {
    rawTime = averagePace * distanceKm;
    source = 'activity';
  }

  const rawPace = rawTime / distanceKm;
  if (!isValidPace(rawPace)) return null;

  const timeSeconds = Math.max(MIN_GUARDED_SECONDS, Math.round(rawTime));
  const paceSecondsPerKm = round(timeSeconds / distanceKm, 2);

  return {
    distanceKm,
    timeSeconds,
    paceSecondsPerKm,
    source,
    achievedAt: toIsoDate(activityDate(activity)),
  };
}

export function buildRecentBestEfforts(
  activities: Activity[],
  now: Date = new Date(),
): RecentBestEffort[] {
  const since = new Date(now);
  since.setDate(since.getDate() - EVIDENCE_WINDOW_DAYS);

  const eligible = activities.filter((activity) => {
    if (!activity || !isRun(activity)) return false;
    const date = activityDate(activity);
    if (!date) return false;
    return date >= since && date <= now;
  });

  const efforts: RecentBestEffort[] = [];

  for (const distanceKm of EVIDENCE_DISTANCES_KM) {
    let best: RecentBestEffort | null = null;

    for (const activity of eligible) {
      const effort = extractBestEffortForRun(activity, distanceKm);
      if (!effort) continue;
      if (!best || effort.timeSeconds < best.timeSeconds) {
        best = effort;
      }
    }

    if (best) efforts.push(best);
  }

  return efforts;
}

export function buildVerifiedBenchmarkEffort(
  benchmark?: VerifiedBenchmarkInput | null,
): RecentBestEffort | null {
  if (!benchmark || !(benchmark.timeSeconds > 0)) return null;
  const pace = benchmark.timeSeconds / 3;
  if (!isValidPace(pace)) return null;

  const timeSeconds = Math.round(benchmark.timeSeconds);
  return {
    distanceKm: 3,
    timeSeconds,
    paceSecondsPerKm: round(timeSeconds / 3, 2),
    source: 'benchmark',
    achievedAt: benchmark.verifiedAt
      ? new Date(benchmark.verifiedAt).toISOString()
      : null,
  };
}

export function buildRecentEvidence(
  activities: Activity[],
  now: Date = new Date(),
  verifiedBenchmark?: VerifiedBenchmarkInput | null,
): { bestEfforts: RecentBestEffort[] } {
  const efforts = buildRecentBestEfforts(activities, now);
  const benchmarkEffort = buildVerifiedBenchmarkEffort(verifiedBenchmark);

  if (benchmarkEffort) {
    efforts.push(benchmarkEffort);
  }

  efforts.sort((a, b) =>
    a.distanceKm !== b.distanceKm
      ? a.distanceKm - b.distanceKm
      : a.timeSeconds - b.timeSeconds,
  );

  return { bestEfforts: efforts };
}

export function calculateVdot(distanceKm: number, timeSeconds: number): number {
  if (!(distanceKm > 0) || !(timeSeconds > 0)) return 0;

  const minutes = timeSeconds / 60;
  const velocity = (distanceKm * 1000) / minutes;
  const vo2 =
    -VDOT_VO2_CONSTANT +
    VDOT_VO2_LINEAR * velocity +
    VDOT_VO2_QUADRATIC * velocity * velocity;
  const percentVo2Max =
    0.8 +
    0.1894393 * Math.exp(-0.012778 * minutes) +
    0.2989558 * Math.exp(-0.1932605 * minutes);

  if (!(percentVo2Max > 0)) return 0;
  return vo2 / percentVo2Max;
}

export function paceAtVdotFraction(vdot: number, fraction: number): number {
  const target = fraction * vdot;
  const discriminant =
    VDOT_VO2_LINEAR * VDOT_VO2_LINEAR +
    4 * VDOT_VO2_QUADRATIC * (VDOT_VO2_CONSTANT + target);
  if (!(discriminant >= 0)) return MAX_PACE_SEC_PER_KM;

  const velocity =
    (-VDOT_VO2_LINEAR + Math.sqrt(discriminant)) / (2 * VDOT_VO2_QUADRATIC);
  if (!(velocity > 0)) return MAX_PACE_SEC_PER_KM;

  return 60000 / velocity;
}

export function solveTimeForVdot(
  distanceKm: number,
  vdot: number,
): number | undefined {
  if (!(distanceKm > 0) || !(vdot > 0)) return undefined;

  let low = distanceKm * 90;
  let high = distanceKm * 1200;

  if (calculateVdot(distanceKm, low) <= vdot) return low;
  if (calculateVdot(distanceKm, high) >= vdot) return high;

  for (let iteration = 0; iteration < 80; iteration++) {
    const mid = (low + high) / 2;
    if (calculateVdot(distanceKm, mid) > vdot) {
      low = mid;
    } else {
      high = mid;
    }
  }

  return (low + high) / 2;
}

export function resolveThreeKmEquivalent(vdot: number): number | undefined {
  return solveTimeForVdot(3, vdot);
}

export function assessBenchmarkConsistency(
  declaredSeconds: number,
  equivalentSeconds: number,
): BenchmarkConsistency {
  const thresholdSeconds = equivalentSeconds * BENCHMARK_INCONSISTENCY_RATIO;
  return {
    declaredSeconds,
    equivalentSeconds,
    thresholdSeconds,
    inconsistent:
      declaredSeconds > 0 &&
      equivalentSeconds > 0 &&
      declaredSeconds < thresholdSeconds,
  };
}

export function isBenchmarkInconsistent(
  declaredSeconds: number,
  equivalentSeconds: number,
): boolean {
  return assessBenchmarkConsistency(declaredSeconds, equivalentSeconds)
    .inconsistent;
}

export function selectReferencePerformance(
  efforts: RecentBestEffort[],
): ReferencePerformance | undefined {
  let best: ReferencePerformance | undefined;

  for (const effort of efforts) {
    if (!effort || !(effort.timeSeconds > 0) || !(effort.distanceKm > 0)) {
      continue;
    }
    const vdot = calculateVdot(effort.distanceKm, effort.timeSeconds);
    if (!(vdot > 0)) continue;
    if (!best || vdot > best.vdot) {
      best = { vdot, effort };
    }
  }

  return best;
}

function paceFloorForRace(raceKm: number, threshold: number): number {
  if (raceKm <= 11) return threshold - 10;
  if (raceKm <= 22) return threshold + 5;
  return threshold + 25;
}

function resolveGoalPace(opts: {
  vdot: number;
  raceKm: number;
  level: AthleteLevel;
  totalWeeks: number;
  targetTime?: number | null;
  interval: number;
  threshold: number;
}): {
  goal: number;
  predictedPace: number;
  assessment?: RaceTargetAssessment;
} {
  const predictedTime = solveTimeForVdot(opts.raceKm, opts.vdot);
  const predictedPace =
    predictedTime !== undefined ? predictedTime / opts.raceKm : opts.interval;

  if (opts.targetTime && opts.targetTime > 0) {
    const assessment = assessRaceTarget({
      targetTime: opts.targetTime,
      raceKm: opts.raceKm,
      predictedPace,
      level: opts.level,
      totalWeeks: opts.totalWeeks,
    });
    return {
      goal: clamp(
        assessment.realisticPace,
        opts.interval + 5,
        Math.min(opts.threshold + 120, MAX_PACE_SEC_PER_KM),
      ),
      predictedPace,
      assessment,
    };
  }

  const floor = paceFloorForRace(opts.raceKm, opts.threshold);
  return {
    goal: clamp(
      Math.max(predictedPace, floor),
      Math.max(opts.interval + 5, MIN_PACE_SEC_PER_KM),
      Math.min(opts.threshold + 120, MAX_PACE_SEC_PER_KM),
    ),
    predictedPace,
  };
}

export function derivePacesFromEvidence(opts: {
  efforts: RecentBestEffort[];
  level: AthleteLevel;
  targetDistanceMeters: number;
  targetTime?: number | null;
  totalWeeks: number;
  easyPaceDemonstrated?: number;
}): {
  paces: DerivedPaces;
  assessment?: RaceTargetAssessment;
  reference: ReferencePerformance;
  threeKmEquivalentSeconds: number;
} | null {
  const reference = selectReferencePerformance(opts.efforts);
  if (!reference) return null;

  const { vdot } = reference;
  const raceKm = Math.max(opts.targetDistanceMeters / 1000, 1);

  const rawInterval = paceAtVdotFraction(vdot, 0.98);
  const rawThreshold = paceAtVdotFraction(vdot, 0.88);
  const rawEasy = paceAtVdotFraction(vdot, 0.65);
  const rawRep = paceAtVdotFraction(vdot, 1.08);

  const interval = round(clamp(rawInterval, MIN_PACE_SEC_PER_KM, 430));
  const threshold = round(clamp(rawThreshold, 160, 470));
  const easy = round(
    clamp(Math.max(rawEasy, opts.easyPaceDemonstrated ?? 0), 300, 520),
  );
  const recovery = round(clamp(easy + 20, 320, 540));
  const rep = round(clamp(rawRep, MIN_PACE_SEC_PER_KM, 400));

  const goalResult = resolveGoalPace({
    vdot,
    raceKm,
    level: opts.level,
    totalWeeks: opts.totalWeeks,
    targetTime: opts.targetTime,
    interval,
    threshold,
  });

  const threeKmEquivalentSeconds =
    resolveThreeKmEquivalent(vdot) ?? raceKm * 300;

  return {
    paces: {
      easy,
      recovery,
      threshold,
      interval,
      rep,
      goal: round(goalResult.goal),
    },
    assessment: goalResult.assessment,
    reference,
    threeKmEquivalentSeconds,
  };
}

export function fallbackPacesForLevel(
  level: AthleteLevel,
  opts: {
    targetDistanceMeters: number;
    targetTime?: number | null;
    totalWeeks: number;
  },
): { paces: DerivedPaces; assessment?: RaceTargetAssessment } {
  const intervalDefault: Record<AthleteLevel, number> = {
    beginner: 340,
    novice: 320,
    intermediate: 295,
    advanced: 275,
  };

  const interval = intervalDefault[level];
  const threshold = round(clamp(interval * 1.06, 160, 470));
  const easy = round(clamp(Math.max(threshold + 65, threshold + 35), 300, 520));
  const recovery = round(clamp(easy + 20, 320, 540));
  const rep = round(clamp(interval - 15, MIN_PACE_SEC_PER_KM, 400));
  const raceKm = Math.max(opts.targetDistanceMeters / 1000, 1);
  const floor = paceFloorForRace(raceKm, threshold);
  const predictedGoal = clamp(
    Math.max(interval * 1.08, floor),
    MIN_PACE_SEC_PER_KM,
    MAX_PACE_SEC_PER_KM,
  );

  if (opts.targetTime && opts.targetTime > 0) {
    const assessment = assessRaceTarget({
      targetTime: opts.targetTime,
      raceKm,
      predictedPace: predictedGoal,
      level,
      totalWeeks: opts.totalWeeks,
    });
    return {
      paces: {
        easy,
        recovery,
        threshold,
        interval,
        rep,
        goal: round(
          clamp(
            assessment.realisticPace,
            interval + 5,
            Math.min(threshold + 120, MAX_PACE_SEC_PER_KM),
          ),
        ),
      },
      assessment,
    };
  }

  return {
    paces: {
      easy,
      recovery,
      threshold,
      interval,
      rep,
      goal: round(predictedGoal),
    },
  };
}

export function resolvePlanPaces(input: PlanPacesInput): ResolvedPlanPaces {
  const verifiedEffort = buildVerifiedBenchmarkEffort(
    input.verifiedBenchmark ?? null,
  );
  const runEfforts = (input.runBestEfforts ?? []).filter(
    (effort) => effort.source !== 'benchmark',
  );

  const fallbackSuppressed = !!input.benchmarkInconsistentMaintained;

  let evidenceEfforts: RecentBestEffort[] = [];
  if (!fallbackSuppressed) {
    if (input.recentFormHasData) {
      evidenceEfforts = verifiedEffort
        ? [...runEfforts, verifiedEffort]
        : runEfforts;
    } else if (verifiedEffort) {
      evidenceEfforts = [verifiedEffort];
    }
  }

  const evidenced = derivePacesFromEvidence({
    efforts: evidenceEfforts,
    level: input.level,
    targetDistanceMeters: input.targetDistanceMeters,
    targetTime: input.targetTime,
    totalWeeks: input.totalWeeks,
    easyPaceDemonstrated: input.easyPaceDemonstrated,
  });

  if (evidenced) {
    return {
      paces: evidenced.paces,
      assessment: evidenced.assessment,
      source: 'evidence',
      reference: evidenced.reference,
      threeKmEquivalentSeconds: evidenced.threeKmEquivalentSeconds,
    };
  }

  const fallback = fallbackPacesForLevel(input.level, {
    targetDistanceMeters: input.targetDistanceMeters,
    targetTime: input.targetTime,
    totalWeeks: input.totalWeeks,
  });

  return {
    paces: fallback.paces,
    assessment: fallback.assessment,
    source: 'fallback',
  };
}

export const BENCHMARK_RETRY_NOTE =
  'Não encontrei o trecho de 3 km forte na sua atividade. Registre a volta de 3 km no relógio e repita a Sessão de benchmark para eu atualizar seu Benchmark de 3 km.';

export interface BenchmarkExtractionResult {
  timeSeconds: number;
  source: 'laps' | 'activity';
}

const BENCHMARK_MIN_METERS = 2850;
const BENCHMARK_MAX_METERS = 3150;
const BENCHMARK_TARGET_METERS = 3000;

function exactTimeToTarget(
  laps: { distance: number; movingTime: number }[],
  start: number,
  end: number,
): number {
  let remaining = BENCHMARK_TARGET_METERS;
  let time = 0;

  for (let index = start; index <= end; index++) {
    const lap = laps[index];
    if (lap.distance >= remaining) {
      time += lap.movingTime * (remaining / lap.distance);
      return time;
    }
    time += lap.movingTime;
    remaining -= lap.distance;
  }

  return time;
}

export function extractBenchmarkThreeKm(
  activity: Activity,
): BenchmarkExtractionResult | null {
  if (!activity) return null;

  const laps = (activity.laps ?? [])
    .filter((lap) => !!lap && lap.distance > 0 && lap.moving_time > 0)
    .map((lap) => ({
      distance: lap.distance,
      movingTime: lap.moving_time,
    }));

  let bestTime: number | undefined;

  if (laps.length > 0) {
    for (let start = 0; start < laps.length; start++) {
      let distance = 0;
      for (let end = start; end < laps.length; end++) {
        distance += laps[end].distance;
        if (distance > BENCHMARK_MAX_METERS) break;
        if (distance < BENCHMARK_MIN_METERS) continue;

        let candidateTime: number;
        if (distance >= BENCHMARK_TARGET_METERS) {
          candidateTime = exactTimeToTarget(laps, start, end);
        } else {
          const segmentTime = laps
            .slice(start, end + 1)
            .reduce((sum, lap) => sum + lap.movingTime, 0);
          const pace = segmentTime / (distance / 1000);
          candidateTime = pace * 3;
        }

        const pace = candidateTime / 3;
        if (!isValidPace(pace)) continue;
        if (bestTime === undefined || candidateTime < bestTime) {
          bestTime = candidateTime;
        }
      }
    }
  } else if (
    activity.distance >= BENCHMARK_MIN_METERS &&
    activity.distance <= BENCHMARK_MAX_METERS &&
    activity.moving_time > 0
  ) {
    const pace = activity.moving_time / (activity.distance / 1000);
    if (isValidPace(pace)) bestTime = pace * 3;
  }

  if (bestTime === undefined) return null;
  const timeSeconds = Math.round(bestTime);
  if (!isValidPace(timeSeconds / 3)) return null;

  return {
    timeSeconds,
    source: laps.length > 0 ? 'laps' : 'activity',
  };
}
