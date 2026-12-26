import { assessDistanceForAge, planAgeAdjustment } from 'src/health/age-policy';
import type { AthleteLevel } from './athlete-profile.service';

export { resolvePhase } from './workout-library';

export const WEEKLY_GROWTH_MAX = 1.1;
export const DELOAD_REENTRY_GROWTH = 1.05;
export const DELOAD_FACTOR = 0.72;
export const TAPER_PENULTIMATE_FACTOR = 0.75;
export const TAPER_LAST_FACTOR = 0.55;
export const TAPER_LONG_PENULTIMATE_FACTOR = 0.7;
export const TAPER_LONG_LAST_FACTOR = 0.5;
export const TAPER_MIN_START_RATIO = 0.4;
export const SINGLE_SESSION_GUARD_RATIO = 1.1;
export const MIN_LONG_RUN_KM = 4;
export const MIN_QUALITY_MAIN_RATIO = 0.2;

export const PEAK_WEEKLY_KM_TABLE: Record<
  AthleteLevel,
  Record<string, number>
> = {
  beginner: { '5': 18, '10': 25, '21.1': 35, '42.2': 45 },
  novice: { '5': 22, '10': 30, '21.1': 40, '42.2': 55 },
  intermediate: { '5': 25, '10': 35, '21.1': 50, '42.2': 65 },
  advanced: { '5': 28, '10': 40, '21.1': 60, '42.2': 80 },
};

export const LONG_RUN_CAP_KM_TABLE: Record<
  AthleteLevel,
  Record<string, number>
> = {
  beginner: { '5': 8, '10': 12, '21.1': 15, '42.2': 25 },
  novice: { '5': 10, '10': 14, '21.1': 18, '42.2': 28 },
  intermediate: { '5': 12, '10': 16, '21.1': 21, '42.2': 32 },
  advanced: { '5': 14, '10': 18, '21.1': 24, '42.2': 35 },
};

export const DISTANCE_TARGETS: { minKm: number; key: string }[] = [
  { minKm: 42, key: '42.2' },
  { minKm: 21, key: '21.1' },
  { minKm: 10, key: '10' },
  { minKm: 5, key: '5' },
];

function distanceKeyFor(raceKm: number): string {
  for (const { minKm, key } of DISTANCE_TARGETS) {
    if (raceKm >= minKm) return key;
  }
  return '5';
}

export function peakWeeklyVolumeFor(
  raceKm: number,
  level: AthleteLevel,
  age?: number,
): number {
  const key = distanceKeyFor(raceKm);
  let volume =
    raceKm >= 5 ? PEAK_WEEKLY_KM_TABLE[level][key] : Math.max(15, raceKm * 1.5);
  const adjustment = planAgeAdjustment(age);

  if (adjustment?.maxWeeklyKm !== undefined) {
    volume = Math.min(volume, adjustment.maxWeeklyKm);
  } else if (adjustment?.volumeFactor !== undefined) {
    volume = Math.round(volume * adjustment.volumeFactor * 10) / 10;
  }

  return volume;
}

export function longRunCapFor(
  raceKm: number,
  level: AthleteLevel,
  age?: number,
): number {
  const key = distanceKeyFor(raceKm);
  let cap = LONG_RUN_CAP_KM_TABLE[level][key];
  const adjustment = planAgeAdjustment(age);

  if (adjustment?.maxLongRunKm !== undefined) {
    cap = Math.min(cap, adjustment.maxLongRunKm);
  } else if (adjustment?.volumeFactor !== undefined) {
    cap = Math.round(cap * adjustment.volumeFactor * 10) / 10;
  }

  return cap;
}

export function isDeloadWeek(weekIndex: number, totalWeeks: number): boolean {
  return weekIndex % 4 === 3 && weekIndex > 0 && weekIndex < totalWeeks - 2;
}

export interface VolumePlanInput {
  raceKm: number;
  level: AthleteLevel;
  age?: number;
  totalWeeks: number;
  hasRecentForm: boolean;
  recentWeeklyKm: number;
  demonstratedPeakWeeklyKm: number;
  patternLongKm?: number;
  recentLongest90dKm?: number;
}

export interface VolumePlanModel {
  weeklyKm: number[];
  longKm: number[];
  tablePeakKm: number;
  longRunCapKm: number;
  longStartKm: number;
  weeklyCeilingKm: number;
  fallbackWeeklyKm: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function buildVolumePlanModel(input: VolumePlanInput): VolumePlanModel {
  const tablePeak = peakWeeklyVolumeFor(input.raceKm, input.level, input.age);
  const longCap = longRunCapFor(input.raceKm, input.level, input.age);
  const weeklyForLong = (longKm: number) => (longKm <= 0 ? 0 : longKm / 0.62);

  const recentLongest = input.recentLongest90dKm ?? 0;
  const patternLong = input.patternLongKm ?? 0;

  let longStart: number;
  if (patternLong > 0 && patternLong <= longCap) {
    longStart = patternLong;
  } else if (recentLongest > 0) {
    longStart = Math.min(recentLongest, longCap);
  } else {
    longStart = tablePeak * 0.2;
  }
  longStart = clamp(longStart, MIN_LONG_RUN_KM, longCap);

  const fallbackWeekly = Math.max(10, tablePeak * 0.5);
  const recentWeekly = input.hasRecentForm
    ? input.recentWeeklyKm > 0
      ? input.recentWeeklyKm
      : fallbackWeekly
    : fallbackWeekly;
  const demonstratedPeak =
    input.hasRecentForm && input.demonstratedPeakWeeklyKm > 0
      ? input.demonstratedPeakWeeklyKm
      : 0;

  const weeklyCeiling =
    demonstratedPeak > 0
      ? Math.min(tablePeak, Math.max(recentWeekly, demonstratedPeak * 1.1))
      : tablePeak;

  const startRecent = input.hasRecentForm ? recentWeekly : fallbackWeekly * 0.7;
  const startWeekly = Math.min(
    Math.max(startRecent, fallbackWeekly * 0.7, weeklyForLong(longStart)),
    weeklyCeiling,
  );

  const weeklyKm: number[] = [];
  const longKm: number[] = [];
  let weekly = startWeekly;
  let long = longStart;
  let afterDeload = false;

  for (let index = 0; index < input.totalWeeks; index++) {
    const isTaper = index >= input.totalWeeks - 2;
    const isLast = index === input.totalWeeks - 1;
    const isDeload = isDeloadWeek(index, input.totalWeeks);

    if (isTaper) {
      const factor = isLast ? TAPER_LAST_FACTOR : TAPER_PENULTIMATE_FACTOR;
      const longFactor = isLast
        ? TAPER_LONG_LAST_FACTOR
        : TAPER_LONG_PENULTIMATE_FACTOR;
      const taperLong = Math.max(0, Math.min(long * longFactor, longCap));
      const taperWeekly = Math.max(
        startWeekly * TAPER_MIN_START_RATIO,
        weekly * factor,
      );
      weeklyKm.push(Math.max(taperWeekly, weeklyForLong(taperLong)));
      longKm.push(taperLong);
      afterDeload = false;
      continue;
    }

    if (isDeload) {
      const deloadLong = Math.min(
        Math.max(long * DELOAD_FACTOR, Math.min(MIN_LONG_RUN_KM, longCap)),
        longCap,
      );
      weeklyKm.push(
        Math.min(
          weeklyCeiling,
          Math.max(weekly * DELOAD_FACTOR, weeklyForLong(deloadLong)),
        ),
      );
      longKm.push(deloadLong);
      afterDeload = true;
      continue;
    }

    if (index === 0) {
      const firstWeekly = Math.min(weekly, weeklyCeiling);
      weeklyKm.push(firstWeekly);
      longKm.push(Math.min(longStart, longCap));
      weekly = firstWeekly;
      long = longStart;
      afterDeload = false;
      continue;
    }

    const growth = afterDeload ? DELOAD_REENTRY_GROWTH : WEEKLY_GROWTH_MAX;
    const nextLong = Math.min(Math.max(long * growth, longStart), longCap);
    const nextWeekly = Math.min(
      Math.max(weekly * growth, weeklyForLong(nextLong)),
      weeklyCeiling,
    );

    weeklyKm.push(nextWeekly);
    longKm.push(nextLong);
    weekly = nextWeekly;
    long = nextLong;
    afterDeload = false;
  }

  return {
    weeklyKm,
    longKm,
    tablePeakKm: tablePeak,
    longRunCapKm: longCap,
    longStartKm: longStart,
    weeklyCeilingKm: weeklyCeiling,
    fallbackWeeklyKm: fallbackWeekly,
  };
}

export function singleSessionReferenceLongestKm(opts: {
  longest30dKm?: number;
  longest90dKm?: number;
  longStartKm: number;
}): number {
  if ((opts.longest30dKm ?? 0) > 0) return opts.longest30dKm!;
  if ((opts.longest90dKm ?? 0) > 0) return opts.longest90dKm!;
  return opts.longStartKm;
}

export function singleSessionGuardCapKm(
  referenceLongestKm: number,
  ageMaxLongRunKm?: number,
): number {
  const guardCap = Math.max(0, referenceLongestKm) * SINGLE_SESSION_GUARD_RATIO;
  return ageMaxLongRunKm !== undefined
    ? Math.min(guardCap, ageMaxLongRunKm)
    : guardCap;
}

export function capSessionDistanceMeters(
  plannedDistance: number,
  opts: {
    type: string;
    referenceLongestKm: number;
    ageMaxLongRunKm?: number;
  },
): number {
  if (
    opts.type === 'rest' ||
    opts.type === 'race' ||
    opts.type === 'benchmark'
  ) {
    return plannedDistance;
  }

  const capMeters =
    singleSessionGuardCapKm(opts.referenceLongestKm, opts.ageMaxLongRunKm) *
    1000;
  if (!(capMeters > 0) || plannedDistance <= capMeters) {
    return plannedDistance;
  }

  return Math.max(0, Math.floor(capMeters / 100) * 100);
}

function weeklyCapFloorMeters(type: string, plannedDistance: number): number {
  switch (type) {
    case 'long_run':
      return Math.max(3000, Math.round((plannedDistance * 0.6) / 100) * 100);
    case 'interval':
    case 'tempo':
    case 'fartlek':
      return Math.round((plannedDistance * 0.9) / 100) * 100;
    case 'easy':
    case 'recovery':
      return 2000;
    default:
      return plannedDistance;
  }
}

export function fitSessionsToWeeklyCap<
  T extends { type: string; plannedDistance: number },
>(sessions: T[], maxWeeklyKm?: number): void {
  if (maxWeeklyKm === undefined) return;
  const maxMeters = maxWeeklyKm * 1000;
  let total = sessions
    .filter((session) => session.type !== 'rest')
    .reduce((sum, session) => sum + session.plannedDistance, 0);
  if (total <= maxMeters) return;

  const order = [
    'easy',
    'recovery',
    'long_run',
    'fartlek',
    'tempo',
    'interval',
  ];

  for (const type of order) {
    for (const session of sessions) {
      if (session.type !== type) continue;
      if (total <= maxMeters) return;
      const floor = weeklyCapFloorMeters(type, session.plannedDistance);
      const excess = total - maxMeters;
      const reducible = Math.min(
        Math.max(0, session.plannedDistance - floor),
        excess,
      );
      if (reducible <= 0) continue;
      const rounded = Math.floor(reducible / 100) * 100 || reducible;
      const cut = Math.min(
        Math.max(0, session.plannedDistance - floor),
        rounded,
      );
      session.plannedDistance -= cut;
      total -= cut;
    }
  }
}

export interface BenchmarkComposition {
  warmupKm: number;
  strongKm: number;
  cooldownKm: number;
  totalKm: number;
}

export const BENCHMARK_FULL_COMPOSITION: BenchmarkComposition = {
  warmupKm: 2,
  strongKm: 3,
  cooldownKm: 1.5,
  totalKm: 6.5,
};

export const BENCHMARK_SHORT_COMPOSITION: BenchmarkComposition = {
  warmupKm: 1,
  strongKm: 3,
  cooldownKm: 0.5,
  totalKm: 4.5,
};

function benchmarkDistanceAllowed(km: number, age?: number): boolean {
  if (age === undefined) return true;
  const assessment = assessDistanceForAge(km, age);
  if (!assessment.allowed) return false;
  const adjustment = planAgeAdjustment(age);
  if (adjustment?.maxLongRunKm !== undefined && km > adjustment.maxLongRunKm) {
    return false;
  }
  return true;
}

export function benchmarkCompositionForAge(
  age?: number,
): BenchmarkComposition | null {
  if (benchmarkDistanceAllowed(BENCHMARK_FULL_COMPOSITION.totalKm, age)) {
    return { ...BENCHMARK_FULL_COMPOSITION };
  }
  if (benchmarkDistanceAllowed(BENCHMARK_SHORT_COMPOSITION.totalKm, age)) {
    return { ...BENCHMARK_SHORT_COMPOSITION };
  }
  return null;
}
