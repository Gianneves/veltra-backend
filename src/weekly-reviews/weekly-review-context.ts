import { createHash } from 'crypto';
import type { Activity } from 'src/activities/entities/activity.entity';
import {
  EMPTY_RECENT_ACTIVITY_SUMMARY,
  type RecentActivitySummary,
} from 'src/activities/recent-activity-summary';
import { RUN_SPORTS } from 'src/activities/run-sports';
import type { BestEffort, Trophy } from 'src/achievements/achievement-rules';
import type { CoachProposal } from 'src/ai/ai.service';
import {
  BODY_MEASUREMENTS_SNAPSHOT_LIMIT,
  type BodyMeasurementsSnapshot,
} from 'src/body-measurements/body-measurements-context';
import type { ProposalSessionBefore } from 'src/coach/proposal-validation.service';
import type { Goal } from 'src/goals/entities/goal.entity';
import type { AgePlanAdjustment } from 'src/health/age-policy';
import type { HealthAlert } from 'src/health/health-alerts.service';
import { assessAdherence } from 'src/insights/adherence';
import type { StrengthWorkout } from 'src/strength-workouts/entities/strength-workout.entity';
import type { StrengthWorkoutExercise } from 'src/strength-workouts/entities/strength-workout-exercise.entity';
import type { AthleteProfile } from 'src/training-plans/athlete-profile.service';
import type { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import type { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import { QUALITY_SESSION_TYPES } from 'src/training-plans/training-session-state';

export type WeeklyReviewSessionStatus =
  | 'done'
  | 'missed'
  | 'swapped'
  | 'pending';

export interface WeeklyReviewAnchor {
  type: 'race' | 'long_run' | null;
  completed: boolean;
}

export interface WeeklyReviewLongRun {
  plannedKm: number;
  actualKm: number;
  status: WeeklyReviewSessionStatus;
}

export interface WeeklyReviewQuality {
  planned: number;
  completed: number;
  missed: number;
  swapped: number;
}

export interface WeeklyReviewPace {
  planned: number;
  actual: number;
}

export interface WeeklyReviewMetrics {
  plannedKm: number;
  actualKm: number;
  plannedSessions: number;
  completedSessions: number;
  longRun: WeeklyReviewLongRun | null;
  quality: WeeklyReviewQuality;
  pace: WeeklyReviewPace | null;
  extraActivities: number;
  noRuns: boolean;
  noRunSessions: boolean;
}

export interface WeeklyReviewAchievement {
  kind: 'trophy' | 'best_effort';
  name: string;
  detail: string;
  date: string;
}

export interface WeeklyReviewContent {
  overview: string;
  wentWell: string[];
  toImprove: string[];
  goalLink: string;
  achievements: WeeklyReviewAchievement[];
}

export interface WeeklyReviewWindow {
  weekStart: Date;
  weekEnd: Date;
}

export interface WeeklyReviewMetricsInput {
  sessions: TrainingSession[];
  activities: Activity[];
  weekStart: Date;
  weekEnd: Date;
  now: Date;
  strengthWorkouts?: StrengthWorkout[];
}

export interface WeeklyReviewAchievementsInput {
  trophies?: Trophy[];
  bestEfforts?: BestEffort[];
}

export interface WeeklyReviewContextInput {
  weekStart: Date;
  weekEnd: Date;
  now: Date;
  plan: Pick<TrainingPlan, 'weekStart' | 'focus' | 'coachNotes'>;
  sessions: TrainingSession[];
  activities: Activity[];
  metrics: WeeklyReviewMetrics;
  goal?: Goal | null;
  profile: AthleteProfile;
  age?: number | null;
  planAdjustment?: AgePlanAdjustment | null;
  healthAlerts?: HealthAlert[];
  achievements: WeeklyReviewAchievement[];
  recentActivitySummary?: RecentActivitySummary | null;
  bodyMeasurements?: BodyMeasurementsSnapshot | null;
  proposalTargets?: WeeklyReviewProposalTargets;
  strengthWorkouts?: StrengthWorkout[];
}

export interface WeeklyReviewHashWeek {
  weekStart: string;
  sessions: TrainingSession[];
}

export interface WeeklyReviewHashInput {
  weekStart: Date;
  weekEnd: Date;
  plan: Pick<TrainingPlan, 'id' | 'weekStart' | 'focus' | 'coachNotes'>;
  sessions: TrainingSession[];
  activities: Activity[];
  goal?: Goal | null;
  profile: AthleteProfile;
  achievements: WeeklyReviewAchievement[];
  recentActivitySummary?: RecentActivitySummary | null;
  bodyMeasurements?: BodyMeasurementsSnapshot | null;
  nextWeeks?: WeeklyReviewHashWeek[];
  strengthWorkouts?: StrengthWorkout[];
}

export interface WeeklyReviewProposal {
  key: string;
  sessionId: string;
  planId: string;
  weekStart: string;
  before: ProposalSessionBefore;
  changes: CoachProposal['changes'];
  reason: string;
}

export interface WeeklyReviewDecision {
  proposalKey: string;
  sessionId: string;
  planId: string;
  weekStart: string;
  changes: CoachProposal['changes'];
  decision: 'applied' | 'rejected';
  reason: {
    proposal: string;
    athlete?: string;
  };
  decidedAt: string;
}

export interface WeeklyReviewProposalTarget {
  number: number;
  sessionId: string;
  planId: string;
  weekStart: string;
  day: string;
  type: string;
  plannedDistance: number;
  plannedPace: number;
}

export interface WeeklyReviewProposalTargets {
  targets: WeeklyReviewProposalTarget[];
  byNumber: Map<number, string>;
  bySessionId: Map<string, WeeklyReviewProposalTarget>;
}

export interface WeeklyReviewLateActivities {
  count: number;
  note: string;
}

function isDateOnly(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function parseDateOnly(value: string): Date | null {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  date.setHours(0, 0, 0, 0);
  return date;
}

/**
 * Resolve a janela semanal (segunda 00:00 a segunda seguinte) no horário
 * local do servidor. Datas só de dia são lidas no calendário local, não em
 * UTC, para não deslocar a segunda-feira em fusos negativos.
 */
export function resolveWeeklyReviewWindow(
  weekStart: string | Date,
): WeeklyReviewWindow | null {
  let start: Date | null;

  if (weekStart instanceof Date) {
    start = new Date(weekStart.getTime());
  } else if (isDateOnly(weekStart)) {
    start = parseDateOnly(weekStart);
  } else {
    const parsed = new Date(weekStart);
    start = Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  if (!start) return null;

  start.setHours(0, 0, 0, 0);
  if (start.getDay() !== 1) return null;

  const weekEnd = new Date(start.getTime());
  weekEnd.setDate(weekEnd.getDate() + 7);

  return { weekStart: start, weekEnd };
}

/**
 * Data local `YYYY-MM-DD` (ano/mês/dia do servidor, não UTC) para comparar
 * datas de Treino de força com a janela da semana sem deslocar o dia.
 */
export function localDateOnly(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function sortedWorkoutExercises(
  workout: StrengthWorkout,
): StrengthWorkoutExercise[] {
  return [...(workout.exercises ?? [])].sort((a, b) => a.position - b.position);
}

function workoutsInWeek(
  workouts: StrengthWorkout[] | undefined,
  weekStart: Date,
  weekEnd: Date,
): StrengthWorkout[] {
  const start = localDateOnly(weekStart);
  const end = localDateOnly(weekEnd);
  return [...(workouts ?? [])]
    .filter((workout) => workout.date >= start && workout.date < end)
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function resolveWeeklyReviewAnchor(
  sessions: TrainingSession[] | undefined,
): WeeklyReviewAnchor {
  const list = sessions ?? [];
  const race = list.find((session) => session.type === 'race');
  if (race) return { type: 'race', completed: Boolean(race.completed) };

  const longRun = list.find((session) => session.type === 'long_run');
  if (longRun)
    return { type: 'long_run', completed: Boolean(longRun.completed) };

  return { type: null, completed: false };
}

function activityDate(activity: Activity): Date | undefined {
  return activity.start_date ?? undefined;
}

function isRunInsideWindow(
  activity: Activity,
  weekStart: Date,
  weekEnd: Date,
): boolean {
  if (!RUN_SPORTS.includes(activity.sport_type)) return false;
  const date = activityDate(activity);
  if (!date) return false;
  return date >= weekStart && date < weekEnd;
}

function sessionStatus(
  session: TrainingSession,
  now: Date,
  weekEnd: Date,
): WeeklyReviewSessionStatus {
  if (!session.completed) {
    return now >= weekEnd ? 'missed' : 'pending';
  }

  const adherence = assessAdherence({
    plannedDistance: session.plannedDistance,
    plannedPace: session.plannedPace,
    actualDistance: session.actualDistance,
    actualPace: session.actualPace,
  });

  return adherence?.verdict === 'diferente' ? 'swapped' : 'done';
}

function linkedActivityIds(sessions: TrainingSession[]): Set<string> {
  return new Set(
    sessions
      .map((session) => session.activityId)
      .filter((id): id is string => Boolean(id)),
  );
}

/**
 * Métricas do balanço, recalculadas sempre a partir do banco. Distâncias em
 * metros, como `plannedWeeklyKm`; paces em segundos por km.
 */
export function buildWeeklyReviewMetrics(
  input: WeeklyReviewMetricsInput,
): WeeklyReviewMetrics {
  const { sessions, activities, weekStart, weekEnd, now } = input;
  const trainingSessions = sessions.filter(
    (session) => session.type !== 'rest',
  );
  const strengthWorkouts = workoutsInWeek(
    input.strengthWorkouts,
    weekStart,
    weekEnd,
  );
  const runs = activities.filter((activity) =>
    isRunInsideWindow(activity, weekStart, weekEnd),
  );
  const linkedActivityIdsSet = linkedActivityIds(sessions);

  const plannedKm = trainingSessions.reduce(
    (sum, session) => sum + (session.plannedDistance ?? 0),
    0,
  );
  const actualKm = runs.reduce((sum, activity) => sum + activity.distance, 0);

  const longRunSession = sessions.find(
    (session) => session.type === 'long_run',
  );
  const longRun: WeeklyReviewLongRun | null = longRunSession
    ? {
        plannedKm: longRunSession.plannedDistance ?? 0,
        actualKm: longRunSession.actualDistance ?? 0,
        status: sessionStatus(longRunSession, now, weekEnd),
      }
    : null;

  const qualitySessions = trainingSessions.filter((session) =>
    QUALITY_SESSION_TYPES.includes(session.type),
  );
  const quality: WeeklyReviewQuality = {
    planned: qualitySessions.length,
    completed: 0,
    missed: 0,
    swapped: 0,
  };
  for (const session of qualitySessions) {
    const status = sessionStatus(session, now, weekEnd);
    if (status === 'done') quality.completed++;
    else if (status === 'missed') quality.missed++;
    else if (status === 'swapped') quality.swapped++;
  }

  const paired = trainingSessions.filter((session) =>
    Boolean(session.activityId),
  );
  let plannedWeight = 0;
  let plannedTime = 0;
  let actualWeight = 0;
  let actualTime = 0;

  for (const session of paired) {
    if ((session.plannedPace ?? 0) > 0 && (session.plannedDistance ?? 0) > 0) {
      plannedTime += session.plannedPace * session.plannedDistance;
      plannedWeight += session.plannedDistance;
    }
    if ((session.actualPace ?? 0) > 0 && (session.actualDistance ?? 0) > 0) {
      actualTime += session.actualPace! * session.actualDistance!;
      actualWeight += session.actualDistance!;
    }
  }

  const pace: WeeklyReviewPace | null =
    paired.length > 0 && (plannedWeight > 0 || actualWeight > 0)
      ? {
          planned: plannedWeight > 0 ? plannedTime / plannedWeight : 0,
          actual: actualWeight > 0 ? actualTime / actualWeight : 0,
        }
      : null;

  const extraActivities = runs.filter(
    (activity) => !linkedActivityIdsSet.has(activity.id),
  ).length;

  return {
    plannedKm,
    actualKm,
    plannedSessions: trainingSessions.length + strengthWorkouts.length,
    completedSessions:
      trainingSessions.filter((session) => session.completed).length +
      strengthWorkouts.filter((workout) => workout.completed).length,
    longRun,
    quality,
    pace,
    extraActivities,
    noRuns: runs.length === 0,
    noRunSessions: trainingSessions.length === 0,
  };
}

/**
 * Corridas da semana que chegaram depois do retrato da finalização. Só existe
 * quando o retrato foi gravado; a nota é em pt-BR.
 */
export function buildWeeklyReviewLateActivities(
  activities: Array<Pick<Activity, 'id'>>,
  includedActivityIds: string[] | null | undefined,
): WeeklyReviewLateActivities | null {
  if (!Array.isArray(includedActivityIds)) return null;

  const included = new Set(includedActivityIds);
  const count = activities.filter(
    (activity) => !included.has(activity.id),
  ).length;

  if (count === 0) return null;

  return {
    count,
    note:
      count === 1
        ? '1 atividade chegou depois da finalização e entrou nos números.'
        : `${count} atividades chegaram depois da finalização e entraram nos números.`,
  };
}

function normalizeBodyMeasurementsSnapshot(
  snapshot: BodyMeasurementsSnapshot | null | undefined,
): BodyMeasurementsSnapshot | null {
  if (!snapshot) return null;
  return {
    current: snapshot.current,
    history: [...snapshot.history]
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, BODY_MEASUREMENTS_SNAPSHOT_LIMIT),
  };
}

function inWindow(iso: string | null | undefined, window: WeeklyReviewWindow) {
  if (!iso) return false;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return false;
  return date >= window.weekStart && date < window.weekEnd;
}

function formatSeconds(total: number): string {
  const safe = Math.max(0, Math.round(total));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = minutes.toString().padStart(2, '0');
  const ss = seconds.toString().padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${minutes}:${ss}`;
}

/**
 * Conquista citada pelo balanço: só troféus e melhores tempos com data dentro
 * da semana. Nada é criado nem recalculado aqui.
 */
export function resolveWeeklyReviewAchievements(
  input: WeeklyReviewAchievementsInput,
  window: WeeklyReviewWindow,
): WeeklyReviewAchievement[] {
  const achievements: WeeklyReviewAchievement[] = [];

  for (const trophy of input.trophies ?? []) {
    if (!trophy.earned || !inWindow(trophy.earnedDate, window)) continue;
    achievements.push({
      kind: 'trophy',
      name: trophy.name,
      detail: trophy.description,
      date: trophy.earnedDate!,
    });
  }

  for (const effort of input.bestEfforts ?? []) {
    if (!inWindow(effort.achievedAt, window)) continue;
    achievements.push({
      kind: 'best_effort',
      name: `Melhor esforço de ${effort.distanceKm} km`,
      detail: `${formatSeconds(effort.timeSeconds)} (${formatSeconds(effort.paceSecondsPerKm)}/km)`,
      date: effort.achievedAt!,
    });
  }

  return achievements.sort((a, b) => {
    const byDate = a.date.localeCompare(b.date);
    return byDate !== 0 ? byDate : a.name.localeCompare(b.name);
  });
}

function toKm(meters: number): number {
  return Math.round((meters / 1000) * 100) / 100;
}

function formatPace(secondsPerKm: number): string | null {
  if (!secondsPerKm || secondsPerKm <= 0) return null;
  return formatSeconds(secondsPerKm);
}

function dateOnly(date: Date | string | null | undefined): string | null {
  if (!date) return null;
  const parsed = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

function sessionDateFor(weekStart: Date, dayOrder: number): Date {
  const date = new Date(weekStart.getTime());
  date.setDate(date.getDate() + dayOrder);
  date.setHours(0, 0, 0, 0);
  return date;
}

/**
 * Numera as sessões futuras das semanas seguintes na ordem de `weekStart` e
 * `dayOrder`. Descanso entra numerado para ativação; a sessão de treino é o
 * alvo quando a proposta a transforma em descanso. Dia passado fica fora.
 */
export function buildWeeklyReviewProposalTargets(
  nextWeeks: WeeklyReviewHashWeek[],
  now: Date = new Date(),
): WeeklyReviewProposalTargets {
  const today = new Date(now.getTime());
  today.setHours(0, 0, 0, 0);

  const targets: WeeklyReviewProposalTarget[] = [];
  const byNumber = new Map<number, string>();
  const bySessionId = new Map<string, WeeklyReviewProposalTarget>();
  const weeks = [...nextWeeks].sort(
    (a, b) => new Date(a.weekStart).getTime() - new Date(b.weekStart).getTime(),
  );

  for (const week of weeks) {
    const weekStart = new Date(week.weekStart);
    const sessions = [...(week.sessions ?? [])].sort(
      (a, b) => a.dayOrder - b.dayOrder,
    );

    for (const session of sessions) {
      if (sessionDateFor(weekStart, session.dayOrder) < today) continue;

      const target: WeeklyReviewProposalTarget = {
        number: targets.length + 1,
        sessionId: session.id,
        planId: session.planId,
        weekStart: week.weekStart,
        day: session.day,
        type: session.type,
        plannedDistance: session.plannedDistance ?? 0,
        plannedPace: session.plannedPace ?? 0,
      };
      targets.push(target);
      byNumber.set(target.number, target.sessionId);
      bySessionId.set(target.sessionId, target);
    }
  }

  return { targets, byNumber, bySessionId };
}

/**
 * Contexto JSON enviado ao modelo. Só dados reais do banco; a conquista entra
 * pelo campo determinístico montado pelo servidor.
 */
export function buildWeeklyReviewContext(
  input: WeeklyReviewContextInput,
): string {
  const linkedIds = linkedActivityIds(input.sessions);
  const proposalWeeks = new Map<string, WeeklyReviewProposalTarget[]>();
  for (const target of input.proposalTargets?.targets ?? []) {
    const list = proposalWeeks.get(target.weekStart) ?? [];
    list.push(target);
    proposalWeeks.set(target.weekStart, list);
  }

  return JSON.stringify({
    semana: {
      inicio: dateOnly(input.weekStart),
      fim: dateOnly(input.weekEnd),
    },
    plano: {
      inicio: dateOnly(input.plan.weekStart),
      foco: input.plan.focus ?? null,
      notas: input.plan.coachNotes ?? null,
    },
    meta: input.goal
      ? {
          titulo: input.goal.title,
          provaKm: toKm(input.goal.targetDistance),
          dataAlvo: dateOnly(input.goal.targetDate),
          tempoAlvoSegundos: input.goal.targetTime ?? null,
          diasPorSemana: input.goal.daysPerWeek,
          diaLongao: input.goal.longRunDay ?? null,
        }
      : null,
    metricas: {
      volumePlanejadoKm: toKm(input.metrics.plannedKm),
      volumeRealizadoKm: toKm(input.metrics.actualKm),
      sessoesPlanejadas: input.metrics.plannedSessions,
      sessoesConcluidas: input.metrics.completedSessions,
      longao: input.metrics.longRun
        ? {
            planejadoKm: toKm(input.metrics.longRun.plannedKm),
            realizadoKm: toKm(input.metrics.longRun.actualKm),
            status: input.metrics.longRun.status,
          }
        : null,
      qualidade: input.metrics.quality,
      pacePlanejado: formatPace(input.metrics.pace?.planned ?? 0),
      paceRealizado: formatPace(input.metrics.pace?.actual ?? 0),
      atividadesExtras: input.metrics.extraActivities,
      semCorrida: input.metrics.noRuns,
      semSessaoDeCorrida: input.metrics.noRunSessions,
    },
    sessoes: input.sessions.map((session) => ({
      dia: session.day,
      tipo: session.type,
      kmPlanejados: toKm(session.plannedDistance ?? 0),
      pacePlanejado: formatPace(session.plannedPace ?? 0),
      concluida: Boolean(session.completed),
      kmRealizados:
        session.actualDistance != null ? toKm(session.actualDistance) : null,
      paceRealizado: formatPace(session.actualPace ?? 0),
      status:
        session.type === 'rest'
          ? 'rest'
          : sessionStatus(session, input.now, input.weekEnd),
    })),
    treinosDeForca: workoutsInWeek(
      input.strengthWorkouts,
      input.weekStart,
      input.weekEnd,
    ).map((workout) => ({
      data: workout.date,
      nome: workout.name,
      concluido: Boolean(workout.completed),
      exercicios: sortedWorkoutExercises(workout).map((exercise) => ({
        nome: exercise.name,
        series: exercise.sets,
        repeticoes: exercise.reps,
        cargaKg: exercise.loadKg,
      })),
    })),
    atividades: input.activities
      .filter((activity) =>
        isRunInsideWindow(activity, input.weekStart, input.weekEnd),
      )
      .map((activity) => ({
        nome: activity.name,
        data: dateOnly(activity.start_date),
        km: toKm(activity.distance),
        pace:
          activity.moving_time && activity.distance
            ? formatPace(activity.moving_time / (activity.distance / 1000))
            : null,
        vinculada: linkedIds.has(activity.id),
      })),
    perfil: {
      nivel: input.profile.level,
      volumeSemanalRecenteKm: input.profile.recentWeeklyKm,
      longaoRecenteKm: input.profile.longestRunKm,
      corridasPorSemana: input.profile.runsPerWeek,
      idade: input.age ?? input.profile.age ?? null,
    },
    limitePorIdade: input.planAdjustment?.reason ?? null,
    alertasDeSaude: (input.healthAlerts ?? []).slice(0, 5).map((alert) => ({
      severidade: alert.severity,
      titulo: alert.title,
      mensagem: alert.message,
      recomendacao: alert.recommendation,
    })),
    conquistas: input.achievements,
    resumoRicoDeCorridasRecentes:
      input.recentActivitySummary ?? EMPTY_RECENT_ACTIVITY_SUMMARY,
    medidasCorporais: normalizeBodyMeasurementsSnapshot(input.bodyMeasurements),
    proximasSemanas: [...proposalWeeks.entries()].map(
      ([weekStart, targets]) => ({
        inicio: dateOnly(weekStart),
        sessoes: targets.map((target) => ({
          numero: target.number,
          dia: target.day,
          tipo: target.type,
          kmPlanejados: toKm(target.plannedDistance),
          pacePlanejado: formatPace(target.plannedPace),
        })),
      }),
    ),
  });
}

export function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value
      .map(canonicalize)
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.keys(record)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = canonicalize(record[key]);
        return acc;
      }, {});
  }
  return value;
}

/**
 * Chave curta e segura para URL de uma proposta: SHA-256 canônico de sessão,
 * mudanças e instante da geração, em 12 caracteres hexadecimais. Muda quando
 * a proposta é regerada, porque `generatedAt` entra no hash.
 */
export function buildWeeklyReviewProposalKey(
  sessionId: string,
  changes: CoachProposal['changes'],
  generatedAt: Date,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        canonicalize({
          sessionId,
          changes,
          generatedAt: generatedAt.toISOString(),
        }),
      ),
    )
    .digest('hex')
    .slice(0, 12);
}

function hashSession(session: TrainingSession) {
  return {
    id: session.id,
    dia: session.day,
    ordemDia: session.dayOrder,
    tipo: session.type,
    kmPlanejados: session.plannedDistance ?? 0,
    pacePlanejado: session.plannedPace ?? 0,
    concluida: Boolean(session.completed),
    atividade: session.activityId ?? null,
    kmRealizados: session.actualDistance ?? null,
    paceRealizado: session.actualPace ?? null,
  };
}

/**
 * Hash determinístico do insumo: a mesma entrada, em qualquer ordem, gera o
 * mesmo valor; mudança de plano, sessão, atividade, meta, perfil ou semana
 * seguinte muda o hash.
 */
export function buildWeeklyReviewInputHash(
  input: WeeklyReviewHashInput,
): string {
  const strengthWorkouts = workoutsInWeek(
    input.strengthWorkouts,
    input.weekStart,
    input.weekEnd,
  );
  const bodyMeasurements = normalizeBodyMeasurementsSnapshot(
    input.bodyMeasurements,
  );
  const payload = {
    semana: {
      inicio: input.weekStart.toISOString(),
      fim: input.weekEnd.toISOString(),
    },
    plano: {
      id: input.plan.id,
      inicio: input.plan.weekStart,
      foco: input.plan.focus ?? null,
      notas: input.plan.coachNotes ?? null,
    },
    meta: input.goal
      ? {
          id: input.goal.id,
          distancia: input.goal.targetDistance,
          dataAlvo: input.goal.targetDate,
          temAlvo: input.goal.targetTime ?? null,
          diasPorSemana: input.goal.daysPerWeek,
          diaLongao: input.goal.longRunDay ?? null,
          status: input.goal.status,
        }
      : null,
    perfil: {
      nivel: input.profile.level,
      volumeSemanalRecenteKm: input.profile.recentWeeklyKm,
      longaoRecenteKm: input.profile.longestRunKm,
      corridasPorSemana: input.profile.runsPerWeek,
      idade: input.profile.age ?? null,
    },
    sessoes: input.sessions.map(hashSession),
    ...(strengthWorkouts.length > 0
      ? {
          treinosDeForca: strengthWorkouts.map((workout) => ({
            data: workout.date,
            nome: workout.name,
            concluido: Boolean(workout.completed),
            exercicios: sortedWorkoutExercises(workout).map((exercise) => ({
              posicao: exercise.position,
              nome: exercise.name,
              series: exercise.sets,
              repeticoes: exercise.reps,
              cargaKg: exercise.loadKg,
            })),
          })),
        }
      : {}),
    atividades: input.activities.map((activity) => ({
      id: activity.id,
      data: activityDate(activity)?.toISOString() ?? null,
      esporte: activity.sport_type,
      nome: activity.name,
      km: activity.distance,
      tempo: activity.moving_time,
    })),
    proximasSemanas: (input.nextWeeks ?? []).map((week) => ({
      inicio: week.weekStart,
      sessoes: week.sessions.map(hashSession),
    })),
    conquistas: input.achievements,
    ...(input.recentActivitySummary
      ? { resumoRicoDeCorridasRecentes: input.recentActivitySummary }
      : {}),
    ...(bodyMeasurements ? { bodyMeasurements } : {}),
  };

  return createHash('sha256')
    .update(JSON.stringify(canonicalize(payload)))
    .digest('hex');
}
