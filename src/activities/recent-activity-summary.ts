import type { Activity } from 'src/activities/entities/activity.entity';
import { RUN_SPORTS } from 'src/activities/run-sports';
import {
  buildRecentEvidence,
  type RecentBestEffort,
} from 'src/training-plans/recent-evidence';

export const RECENT_ACTIVITY_WINDOW_DAYS = 90;
export const RECENT_ACTIVITY_LIMIT = 10;
export const RECENT_ACTIVITY_ABSENT = 'ausente';

export type RecentActivityAbsent = typeof RECENT_ACTIVITY_ABSENT;

export type RecentBestEffortOrigin = 'laps' | 'corrida_inteira' | 'benchmark';

export interface RecentActivitySummaryLap {
  distanciaKm: number;
  tempoSegundos: number;
  paceSegKm: number;
}

export interface RecentActivitySummaryLaps {
  quantidade: number;
  itens: RecentActivitySummaryLap[];
}

export interface RecentActivitySummaryRun {
  data: string;
  nome: string;
  distanciaKm: number | RecentActivityAbsent;
  tempoSegundos: number | RecentActivityAbsent;
  paceSegKm: number | RecentActivityAbsent;
  fcMedia: number | RecentActivityAbsent;
  fcMaxima: number | RecentActivityAbsent;
  elevacaoM: number | RecentActivityAbsent;
  cadencia: number | RecentActivityAbsent;
  esforcoRelativo: number | RecentActivityAbsent;
  voltas: RecentActivitySummaryLaps | RecentActivityAbsent;
}

export interface RecentActivitySummaryBestEffort {
  origem: RecentBestEffortOrigin;
  distanciaKm: number;
  tempoSegundos: number;
  paceSegKm: number;
  data: string;
}

export interface RecentActivitySummary {
  corridas: RecentActivitySummaryRun[];
  melhoresTemposRecentes: RecentActivitySummaryBestEffort[];
}

export const EMPTY_RECENT_ACTIVITY_SUMMARY: RecentActivitySummary = {
  corridas: [],
  melhoresTemposRecentes: [],
};

export interface RecentActivitySummaryInput {
  activities: Activity[];
  now?: Date;
  profile?: { recentBestEfforts?: RecentBestEffort[] | null } | null;
}

function round(value: number, decimals = 1): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function localDateString(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function activityDate(activity: Activity): Date | undefined {
  return activity.start_date_local ?? activity.start_date ?? undefined;
}

function isRun(activity: Activity): boolean {
  return RUN_SPORTS.includes(activity.sport_type ?? activity.type);
}

function valueOrAbsent(
  value: number | null | undefined,
): number | RecentActivityAbsent {
  return value != null ? value : RECENT_ACTIVITY_ABSENT;
}

function summarizeLaps(
  laps: Activity['laps'],
): RecentActivitySummaryLaps | RecentActivityAbsent {
  const valid = (laps ?? []).filter(
    (lap) =>
      !!lap &&
      Number.isFinite(lap.distance) &&
      Number.isFinite(lap.moving_time) &&
      lap.distance > 0 &&
      lap.moving_time > 0,
  );

  if (valid.length === 0) return RECENT_ACTIVITY_ABSENT;

  return {
    quantidade: valid.length,
    itens: valid.map((lap) => {
      const distanciaKm = lap.distance / 1000;
      return {
        distanciaKm: round(distanciaKm, 2),
        tempoSegundos: Math.round(lap.moving_time),
        paceSegKm: round(lap.moving_time / distanciaKm, 1),
      };
    }),
  };
}

function summarizeRun(activity: Activity): RecentActivitySummaryRun {
  const date = activityDate(activity);
  const distanciaKm =
    activity.distance > 0
      ? round(activity.distance / 1000, 2)
      : RECENT_ACTIVITY_ABSENT;
  const tempoSegundos =
    activity.moving_time > 0
      ? Math.round(activity.moving_time)
      : RECENT_ACTIVITY_ABSENT;
  const paceSegKm =
    activity.distance > 0 && activity.moving_time > 0
      ? round(activity.moving_time / (activity.distance / 1000), 1)
      : RECENT_ACTIVITY_ABSENT;

  return {
    data: date ? localDateString(date) : RECENT_ACTIVITY_ABSENT,
    nome: activity.name?.trim() || RECENT_ACTIVITY_ABSENT,
    distanciaKm,
    tempoSegundos,
    paceSegKm,
    fcMedia: valueOrAbsent(activity.average_heartrate),
    fcMaxima: valueOrAbsent(activity.max_heartrate),
    elevacaoM: valueOrAbsent(activity.total_elevation_gain),
    cadencia: valueOrAbsent(activity.average_cadence),
    esforcoRelativo: valueOrAbsent(activity.suffer_score),
    voltas: summarizeLaps(activity.laps),
  };
}

function mapOrigin(source: RecentBestEffort['source']): RecentBestEffortOrigin {
  return source === 'activity' ? 'corrida_inteira' : source;
}

function summarizeBestEffort(
  effort: RecentBestEffort,
): RecentActivitySummaryBestEffort {
  const achievedAt = effort.achievedAt ? new Date(effort.achievedAt) : null;
  const data =
    achievedAt && !Number.isNaN(achievedAt.getTime())
      ? localDateString(achievedAt)
      : RECENT_ACTIVITY_ABSENT;

  return {
    origem: mapOrigin(effort.source),
    distanciaKm: effort.distanceKm,
    tempoSegundos: effort.timeSeconds,
    paceSegKm: effort.paceSecondsPerKm,
    data,
  };
}

export function buildRecentActivitySummary(
  input: RecentActivitySummaryInput,
): RecentActivitySummary {
  const now = input.now ?? new Date();
  const since = new Date(now.getTime());
  since.setDate(since.getDate() - RECENT_ACTIVITY_WINDOW_DAYS);

  const recentRuns = (input.activities ?? [])
    .filter((activity) => {
      if (!activity || !isRun(activity)) return false;
      const date = activityDate(activity);
      if (!date || Number.isNaN(date.getTime())) return false;
      return date >= since && date <= now;
    })
    .sort(
      (a, b) =>
        (activityDate(b)?.getTime() ?? 0) - (activityDate(a)?.getTime() ?? 0),
    )
    .slice(0, RECENT_ACTIVITY_LIMIT);

  const providedEfforts = input.profile?.recentBestEfforts;
  const efforts =
    providedEfforts != null
      ? providedEfforts
      : buildRecentEvidence(recentRuns, now).bestEfforts;

  return {
    corridas: recentRuns.map(summarizeRun),
    melhoresTemposRecentes: efforts.map(summarizeBestEffort),
  };
}
