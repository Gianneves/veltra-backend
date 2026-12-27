import { createHash } from 'crypto';
import {
  capSessionDistanceMeters,
  fitSessionsToWeeklyCap,
} from './plan-methodology';
import type { TrainingSession } from './entities/training-session.entity';
import type { TrainingPlan } from './entities/training-plan.entity';

export type PlanCalibrationStatus =
  | 'partial'
  | 'final'
  | 'applied'
  | 'rejected'
  | 'failed';

export type PlanCalibrationState =
  | 'no_plan'
  | 'not_started'
  | 'not_enough_evidence'
  | PlanCalibrationStatus;

export interface PlanCalibrationPaces {
  easy: number;
  recovery: number;
  threshold: number;
  interval: number;
  rep: number;
  goal: number;
}

export interface PlanCalibrationSessionSnapshot {
  type: string;
  day: string;
  plannedDistance: number;
  plannedPace: number;
  notes: string | null;
}

export interface PlanCalibrationSessionChanges {
  plannedDistance?: number;
  plannedPace?: number;
  notes?: string | null;
}

export interface PlanCalibrationSessionDiff {
  sessionId: string;
  day: string;
  type: string;
  before: PlanCalibrationSessionSnapshot;
  after: PlanCalibrationSessionSnapshot;
  changes: PlanCalibrationSessionChanges;
}

export interface PlanCalibrationWeekDiff {
  weekStart: string;
  plannedKmBefore: number;
  plannedKmAfter: number;
  longRunKmBefore: number;
  longRunKmAfter: number;
  sessions: PlanCalibrationSessionDiff[];
}

export interface PlanCalibrationContent {
  summary: string;
  changes: {
    paces: {
      before: PlanCalibrationPaces;
      after: PlanCalibrationPaces;
    };
    weeks: PlanCalibrationWeekDiff[];
  };
}

export interface PlanCalibrationMissingEvidence {
  benchmarkCompleted: boolean;
  completedSessions: number;
  requiredSessions: 2;
}

export interface PlanCalibrationDecisionView {
  decision: 'applied' | 'rejected';
  reason: string | null;
  decidedAt: string;
}

export interface PlanCalibrationRecordView {
  id: string;
  weekStart: string;
  status: PlanCalibrationStatus;
  generatedAt: string | null;
  finalizedAt: string | null;
  content: PlanCalibrationContent | null;
  decision: PlanCalibrationDecisionView | null;
}

export interface PlanCalibrationView {
  state: PlanCalibrationState;
  weekStart: string | null;
  missingEvidence: PlanCalibrationMissingEvidence | null;
  applicable: boolean;
  calibration: PlanCalibrationRecordView | null;
}

export const CALIBRATION_REQUIRED_SESSIONS = 2;

export const CALIBRATION_NOT_ENOUGH_EVIDENCE_MESSAGE =
  'Ainda não dá para calibrar esta semana. Falta concluir a Sessão de benchmark ou pelo menos duas sessões do plano. Quando houver essa evidência, a Calibração do plano aparece aqui.';

export const CALIBRATION_NOT_ENOUGH_EVIDENCE_PLAN_MESSAGE =
  'Ainda não dá para calibrar esta semana. Falta concluir pelo menos duas sessões do plano. Quando houver essa evidência, a Calibração do plano aparece aqui.';

export type CalibrationSessionLike = Pick<
  TrainingSession,
  | 'id'
  | 'day'
  | 'dayOrder'
  | 'type'
  | 'plannedDistance'
  | 'plannedPace'
  | 'notes'
> & { completed?: boolean };

export type CalibrationPlanLike = Pick<TrainingPlan, 'weekStart'> & {
  id?: string;
  frozenAt?: Date | string | null;
  sessions?: CalibrationSessionLike[];
};

export interface CalibrationPlansInput {
  weekStart: string | Date;
  frozenAt?: Date | string | null;
  sessions?: CalibrationSessionLike[];
}

export function parseCalibrationLocalDate(value: string | Date): Date {
  let date: Date;
  if (value instanceof Date) {
    date = new Date(value.getTime());
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-').map(Number);
    date = new Date(year, month - 1, day);
  } else {
    date = new Date(value);
  }
  if (Number.isNaN(date.getTime())) {
    return new Date(Number.NaN);
  }
  date.setHours(0, 0, 0, 0);
  return date;
}

export function formatLocalCalibrationDate(value: string | Date): string {
  const date = parseCalibrationLocalDate(value);
  if (Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function isCalibrationTargetSession(
  plan: Pick<CalibrationPlansInput, 'weekStart' | 'frozenAt'>,
  session: CalibrationSessionLike,
  weekOneStart: string | Date,
  now: Date = new Date(),
): boolean {
  if (plan.frozenAt) return false;
  if (!session || session.type === 'rest' || session.completed) return false;

  const planStart = parseCalibrationLocalDate(plan.weekStart);
  const weekOne = parseCalibrationLocalDate(weekOneStart);
  if (
    Number.isNaN(planStart.getTime()) ||
    Number.isNaN(weekOne.getTime()) ||
    planStart.getTime() <= weekOne.getTime()
  ) {
    return false;
  }

  const sessionDate = new Date(planStart.getTime());
  sessionDate.setDate(sessionDate.getDate() + (session.dayOrder ?? 0));
  const today = parseCalibrationLocalDate(now);
  if (Number.isNaN(sessionDate.getTime()) || Number.isNaN(today.getTime())) {
    return false;
  }
  return sessionDate.getTime() >= today.getTime();
}

export interface CalibrationEvidenceOptions {
  benchmarkBeforePlan?: boolean;
}

export function buildCalibrationMissingEvidence(
  weekOneSessions: CalibrationSessionLike[] | undefined,
  options?: CalibrationEvidenceOptions,
): PlanCalibrationMissingEvidence {
  const sessions = weekOneSessions ?? [];
  const benchmarkCompleted = sessions.some(
    (session) => session.type === 'benchmark' && !!session.completed,
  );
  const completedSessions = sessions.filter(
    (session) =>
      session.type !== 'rest' &&
      !!session.completed &&
      !(options?.benchmarkBeforePlan && session.type === 'benchmark'),
  ).length;

  return {
    benchmarkCompleted: options?.benchmarkBeforePlan
      ? true
      : benchmarkCompleted,
    completedSessions,
    requiredSessions: CALIBRATION_REQUIRED_SESSIONS,
  };
}

export function hasCalibrationEvidence(
  weekOneSessions: CalibrationSessionLike[] | undefined,
  options?: CalibrationEvidenceOptions,
): boolean {
  const missing = buildCalibrationMissingEvidence(weekOneSessions, options);
  if (options?.benchmarkBeforePlan) {
    return missing.completedSessions >= missing.requiredSessions;
  }
  return (
    missing.benchmarkCompleted ||
    missing.completedSessions >= missing.requiredSessions
  );
}

export interface CalibrationHashInput {
  goal?: unknown;
  profile?: unknown;
  weekOne: {
    weekStart: string | Date;
    sessions?: CalibrationSessionLike[];
    activities?: unknown[];
  };
  futurePlans?: CalibrationPlansInput[];
  policy?: unknown;
  now?: Date;
}

function canonicalize(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (value !== null && typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const next = canonicalize((value as Record<string, unknown>)[key]);
      if (next !== undefined) output[key] = next;
    }
    return output;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return String(value);
  }
  return value;
}

function canonicalStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function compareSessions(
  a: CalibrationSessionLike,
  b: CalibrationSessionLike,
): number {
  const dayOrder = (a.dayOrder ?? 0) - (b.dayOrder ?? 0);
  if (dayOrder !== 0) return dayOrder;
  const day = (a.day ?? '').localeCompare(b.day ?? '');
  if (day !== 0) return day;
  return (a.id ?? '').localeCompare(b.id ?? '');
}

function normalizedHashSessions(
  sessions: CalibrationSessionLike[] | undefined,
): unknown[] {
  return [...(sessions ?? [])]
    .sort(compareSessions)
    .map((session) => canonicalize(session));
}

function normalizedHashActivities(
  activities: unknown[] | undefined,
): unknown[] {
  return [...(activities ?? [])]
    .map((activity) => canonicalize(activity))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

/**
 * SHA-256 de um JSON canônico (chaves ordenadas) cobrindo Meta, perfil e
 * evidência, semana 1 (sessões e atividades vinculadas), plano futuro alvo e
 * política de idade. Sessões que deixam de ser alvo mudam o conjunto e o hash.
 */
export function buildCalibrationInputHash(input: CalibrationHashInput): string {
  const weekOneStart = parseCalibrationLocalDate(input.weekOne.weekStart);
  const now = input.now ?? new Date();
  const futurePlans = [...(input.futurePlans ?? [])]
    .sort(
      (a, b) =>
        parseCalibrationLocalDate(a.weekStart).getTime() -
        parseCalibrationLocalDate(b.weekStart).getTime(),
    )
    .map((plan) => {
      const frozenAt = plan.frozenAt
        ? new Date(plan.frozenAt).toISOString()
        : null;
      const targets = (plan.sessions ?? []).filter((session) =>
        isCalibrationTargetSession(plan, session, weekOneStart, now),
      );
      return canonicalize({
        weekStart: formatLocalCalibrationDate(plan.weekStart),
        frozenAt,
        sessions: normalizedHashSessions(targets),
      });
    });

  const payload = canonicalize({
    goal: input.goal ?? null,
    profile: input.profile ?? null,
    weekOne: {
      weekStart: formatLocalCalibrationDate(weekOneStart),
      sessions: normalizedHashSessions(input.weekOne.sessions),
      activities: normalizedHashActivities(input.weekOne.activities),
    },
    futurePlans,
    policy: input.policy ?? null,
  });

  return createHash('sha256').update(canonicalStringify(payload)).digest('hex');
}

export interface CalibrationPolicyOptions {
  guardReferenceKm: number;
  ageMaxLongRunKm?: number;
  ageMaxWeeklyKm?: number;
}

export function applyCalibrationAgePolicy<
  T extends Pick<CalibrationSessionLike, 'type' | 'plannedDistance'>,
>(sessions: T[], options: CalibrationPolicyOptions): T[] {
  const adjusted = sessions.map((session) => {
    const copy = { ...session };
    copy.plannedDistance = capSessionDistanceMeters(copy.plannedDistance ?? 0, {
      type: copy.type,
      referenceLongestKm: options.guardReferenceKm,
      ageMaxLongRunKm: options.ageMaxLongRunKm,
    });
    return copy;
  });

  fitSessionsToWeeklyCap(adjusted, options.ageMaxWeeklyKm);
  return adjusted;
}

export interface CalibrationPlanApplication<T extends CalibrationSessionLike> {
  sessions: T[];
  changedSessions: T[];
  plannedWeeklyKm: number;
  missingSessionIds: string[];
}

/**
 * Aplica o diff de uma semana às cópias das sessões, preservando todos os
 * campos fora de `changes` (dia, tipo, conclusão, vínculo, realizados e notas
 * não alteradas). Planos congelados não são alterados.
 */
export function applyCalibrationDiffToPlan<T extends CalibrationSessionLike>(
  plan:
    | Pick<CalibrationPlansInput, 'weekStart' | 'frozenAt'>
    | null
    | undefined,
  sessions: T[],
  weekDiff: PlanCalibrationWeekDiff | null | undefined,
): CalibrationPlanApplication<T> {
  const finalSessions = sessions.map((session) => ({ ...session }));
  const diffs = weekDiff?.sessions ?? [];
  if (!weekDiff || plan?.frozenAt) {
    return {
      sessions: finalSessions,
      changedSessions: [],
      plannedWeeklyKm: sumPlannedMeters(finalSessions),
      missingSessionIds: [],
    };
  }

  const byId = new Map(finalSessions.map((session) => [session.id, session]));
  const changedSessions: T[] = [];
  const missingSessionIds: string[] = [];

  for (const diff of diffs) {
    const session = byId.get(diff.sessionId);
    if (!session) {
      missingSessionIds.push(diff.sessionId);
      continue;
    }
    if (session.completed || session.type === 'rest') continue;

    let changed = false;
    const next = { ...session } as T & {
      plannedDistance: number;
      plannedPace: number;
      notes?: string;
    };
    if (
      diff.changes.plannedDistance !== undefined &&
      next.plannedDistance !== diff.changes.plannedDistance
    ) {
      next.plannedDistance = diff.changes.plannedDistance;
      changed = true;
    }
    if (
      diff.changes.plannedPace !== undefined &&
      next.plannedPace !== diff.changes.plannedPace
    ) {
      next.plannedPace = diff.changes.plannedPace;
      changed = true;
    }
    if (
      diff.changes.notes !== undefined &&
      (next.notes ?? null) !== (diff.changes.notes ?? null)
    ) {
      (next as { notes?: string | null }).notes = diff.changes.notes;
      changed = true;
    }
    if (!changed) continue;

    const index = finalSessions.findIndex((item) => item.id === session.id);
    finalSessions[index] = next;
    byId.set(next.id, next);
    changedSessions.push(next);
  }

  return {
    sessions: finalSessions,
    changedSessions,
    plannedWeeklyKm: sumPlannedMeters(finalSessions),
    missingSessionIds,
  };
}

export interface PlanCalibrationContentInput {
  weekOneStart: string | Date;
  now: Date;
  pacesBefore: PlanCalibrationPaces;
  pacesAfter: PlanCalibrationPaces;
  plans: CalibrationPlansInput[];
  proposed:
    | Map<string, PlanCalibrationSessionSnapshot>
    | Record<string, PlanCalibrationSessionSnapshot>;
}

const PACES_KEYS: Array<keyof PlanCalibrationPaces> = [
  'easy',
  'recovery',
  'threshold',
  'interval',
  'rep',
  'goal',
];

function snapshotOf(
  session: CalibrationSessionLike,
): PlanCalibrationSessionSnapshot {
  return {
    type: session.type,
    day: session.day,
    plannedDistance: session.plannedDistance ?? 0,
    plannedPace: session.plannedPace ?? 0,
    notes: session.notes ?? null,
  };
}

function buildSessionChanges(
  before: PlanCalibrationSessionSnapshot,
  after: PlanCalibrationSessionSnapshot,
): PlanCalibrationSessionChanges {
  const changes: PlanCalibrationSessionChanges = {};
  if (before.plannedDistance !== after.plannedDistance) {
    changes.plannedDistance = after.plannedDistance;
  }
  if (before.plannedPace !== after.plannedPace) {
    changes.plannedPace = after.plannedPace;
  }
  if ((before.notes ?? null) !== (after.notes ?? null)) {
    changes.notes = after.notes ?? null;
  }
  return changes;
}

function roundKm(meters: number): number {
  return Math.round((meters / 1000) * 10) / 10;
}

function sumPlannedMeters(
  sessions: Array<{ type: string; plannedDistance: number }>,
): number {
  return sessions
    .filter((session) => session.type !== 'rest')
    .reduce((sum, session) => sum + (session.plannedDistance ?? 0), 0);
}

function longRunMeters(
  sessions: Array<{ type: string; plannedDistance: number }>,
): number {
  return sessions
    .filter((session) => session.type === 'long_run')
    .reduce((sum, session) => sum + (session.plannedDistance ?? 0), 0);
}

export function buildCalibrationSummary(
  weeks: PlanCalibrationWeekDiff[],
  pacesBefore: PlanCalibrationPaces,
  pacesAfter: PlanCalibrationPaces,
): string {
  const sessionsCount = weeks.reduce(
    (sum, week) => sum + week.sessions.length,
    0,
  );
  if (sessionsCount === 0) {
    return 'Sua Calibração do plano está pronta: o plano atual já está alinhado à sua evidência e nenhuma sessão futura precisa mudar.';
  }

  const pacesChanged = PACES_KEYS.some(
    (key) => pacesBefore[key] !== pacesAfter[key],
  );
  const sessionsLabel = `${sessionsCount} ${sessionsCount === 1 ? 'sessão' : 'sessões'}`;
  const weeksLabel = `${weeks.length} ${weeks.length === 1 ? 'semana' : 'semanas'}`;
  const futureLabel = weeks.length === 1 ? 'futura' : 'futuras';
  const verb = sessionsCount === 1 ? 'será ajustada' : 'serão ajustadas';

  return `Sua Calibração do plano está pronta: ${sessionsLabel} em ${weeksLabel} ${futureLabel} ${verb} com a evidência atual${pacesChanged ? ', incluindo os paces' : ''}. A semana 1, dias passados e sessões concluídas ficam como estão.`;
}

function proposedFor(
  proposed: PlanCalibrationContentInput['proposed'],
  sessionId: string | undefined,
): PlanCalibrationSessionSnapshot | undefined {
  if (!sessionId) return undefined;
  if (proposed instanceof Map) return proposed.get(sessionId);
  return proposed[sessionId];
}

function paceSnapshot(paces: PlanCalibrationPaces): PlanCalibrationPaces {
  return {
    easy: paces.easy,
    recovery: paces.recovery,
    threshold: paces.threshold,
    interval: paces.interval,
    rep: paces.rep,
    goal: paces.goal,
  };
}

/**
 * Monta a proposta determinística: considera apenas sessões alvo, preserva dia
 * e tipo, altera somente distância/pace/notas e devolve apenas semanas e
 * sessões com alguma mudança. `paces` guarda antes/depois para auditoria.
 */
export function buildPlanCalibrationContent(
  input: PlanCalibrationContentInput,
): PlanCalibrationContent {
  const weekOne = parseCalibrationLocalDate(input.weekOneStart);
  const weeks: PlanCalibrationWeekDiff[] = [];
  const sortedPlans = [...input.plans].sort(
    (a, b) =>
      parseCalibrationLocalDate(a.weekStart).getTime() -
      parseCalibrationLocalDate(b.weekStart).getTime(),
  );

  for (const plan of sortedPlans) {
    const planStart = parseCalibrationLocalDate(plan.weekStart);
    if (
      Number.isNaN(planStart.getTime()) ||
      planStart.getTime() <= weekOne.getTime() ||
      plan.frozenAt
    ) {
      continue;
    }

    const originalSessions = [...(plan.sessions ?? [])].sort(compareSessions);
    const afterById = new Map<string, PlanCalibrationSessionSnapshot>();
    const diffs: PlanCalibrationSessionDiff[] = [];

    for (const session of originalSessions) {
      if (!isCalibrationTargetSession(plan, session, weekOne, input.now)) {
        continue;
      }

      const proposed = proposedFor(input.proposed, session.id);
      if (!proposed) continue;

      const before = snapshotOf(session);
      const after: PlanCalibrationSessionSnapshot = {
        type: session.type,
        day: session.day,
        plannedDistance: proposed.plannedDistance,
        plannedPace: proposed.plannedPace,
        notes: proposed.notes ?? null,
      };
      const changes = buildSessionChanges(before, after);
      if (Object.keys(changes).length === 0) continue;

      diffs.push({
        sessionId: session.id ?? '',
        day: session.day,
        type: session.type,
        before,
        after,
        changes,
      });
      afterById.set(session.id ?? '', after);
    }

    if (diffs.length === 0) continue;

    const afterSessions = originalSessions.map((session) => {
      const changed = afterById.get(session.id ?? '');
      return changed
        ? {
            type: session.type,
            day: session.day,
            plannedDistance: changed.plannedDistance,
          }
        : {
            type: session.type,
            day: session.day,
            plannedDistance: session.plannedDistance ?? 0,
          };
    });

    weeks.push({
      weekStart:
        typeof plan.weekStart === 'string'
          ? plan.weekStart
          : plan.weekStart.toISOString(),
      plannedKmBefore: roundKm(sumPlannedMeters(originalSessions)),
      plannedKmAfter: roundKm(sumPlannedMeters(afterSessions)),
      longRunKmBefore: roundKm(longRunMeters(originalSessions)),
      longRunKmAfter: roundKm(longRunMeters(afterSessions)),
      sessions: diffs,
    });
  }

  const pacesBefore = paceSnapshot(input.pacesBefore);
  const pacesAfter = paceSnapshot(input.pacesAfter);

  return {
    summary: buildCalibrationSummary(weeks, pacesBefore, pacesAfter),
    changes: {
      paces: {
        before: pacesBefore,
        after: pacesAfter,
      },
      weeks,
    },
  };
}
