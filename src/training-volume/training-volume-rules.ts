import { RUN_SPORTS } from 'src/activities/run-sports';

export type WeeklyCheckInLevel =
  | 'leve'
  | 'adequado'
  | 'pesado'
  | 'muito_pesado';

export const WEEKLY_CHECK_IN_LEVELS: WeeklyCheckInLevel[] = [
  'leve',
  'adequado',
  'pesado',
  'muito_pesado',
];

export const WEEKLY_CHECK_IN_NOTE_MAX_LENGTH = 500;

export type ExcessAlertReasonCode =
  | 'run_above_plan'
  | 'run_above_history'
  | 'strength_above_history'
  | 'frequency';

export interface ExcessAlertReason {
  code: ExcessAlertReasonCode;
  message: string;
}

export interface ExcessAlert {
  active: true;
  reasons: ExcessAlertReason[];
  check_in_aggravating: boolean;
}

export interface TrainingVolumeRunInput {
  sport_type?: string;
  start_date?: Date | string | null;
  distance?: number;
}

export interface TrainingVolumeStrengthWorkoutInput {
  date: string;
  completed?: boolean;
  exercises?: Array<{ sets?: number }> | null;
}

export interface TrainingWeekWindow {
  weekStart: Date;
  weekEnd: Date;
}

export interface BuildExcessAlertInput {
  weekStart: Date;
  activities: TrainingVolumeRunInput[];
  strengthWorkouts: TrainingVolumeStrengthWorkoutInput[];
  hasPlan: boolean;
  plannedMeters: number | null;
  checkInLevel: WeeklyCheckInLevel | null;
  now: Date;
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
 * Início da semana local (segunda-feira 00:00) no calendário do servidor.
 */
export function startOfLocalWeek(now: Date): Date {
  const start = new Date(now.getTime());
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  start.setHours(0, 0, 0, 0);
  return start;
}

/**
 * Data local `YYYY-MM-DD` (ano/mês/dia do servidor, não UTC) para comparar
 * datas de Treino de força e dias treinados sem deslocar o dia.
 */
export function localDateOnly(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Resolve a janela de uma semana local `[segunda 00:00, segunda seguinte)`.
 * Sem `rawWeekStart`, usa a semana local atual; `YYYY-MM-DD` é lido no
 * calendário local, igual a `weekly_reviews.weekStart`.
 */
export function resolveTrainingWeekWindow(
  rawWeekStart: string | undefined,
  now: Date = new Date(),
): TrainingWeekWindow | null {
  let start: Date | null;

  if (rawWeekStart === undefined) {
    start = startOfLocalWeek(now);
  } else if (isDateOnly(rawWeekStart)) {
    start = parseDateOnly(rawWeekStart);
  } else {
    const parsed = new Date(rawWeekStart);
    start = Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  if (!start) return null;

  start.setHours(0, 0, 0, 0);
  if (start.getDay() !== 1) return null;

  const weekEnd = new Date(start.getTime());
  weekEnd.setDate(weekEnd.getDate() + 7);

  return { weekStart: start, weekEnd };
}

function addDaysLocal(date: Date, days: number): Date {
  const copy = new Date(date.getTime());
  copy.setDate(copy.getDate() + days);
  return copy;
}

export function windowForWeekStart(weekStart: Date): TrainingWeekWindow {
  const weekEnd = addDaysLocal(weekStart, 7);
  return { weekStart, weekEnd };
}

function previousWindow(weekStart: Date, weeksAgo: number): TrainingWeekWindow {
  return windowForWeekStart(addDaysLocal(weekStart, -7 * weeksAgo));
}

function activityDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function runActivitiesInWindow(
  activities: TrainingVolumeRunInput[],
  window: TrainingWeekWindow,
): TrainingVolumeRunInput[] {
  return activities.filter((activity) => {
    if (!RUN_SPORTS.includes(activity.sport_type ?? '')) return false;
    const date = activityDate(activity.start_date);
    if (!date) return false;
    return (
      date.getTime() >= window.weekStart.getTime() &&
      date.getTime() < window.weekEnd.getTime()
    );
  });
}

function sumRunMeters(activities: TrainingVolumeRunInput[]): number {
  return activities.reduce(
    (sum, activity) =>
      sum +
      (typeof activity.distance === 'number' &&
      Number.isFinite(activity.distance)
        ? activity.distance
        : 0),
    0,
  );
}

export function runMetersInWeek(
  activities: TrainingVolumeRunInput[],
  window: TrainingWeekWindow,
): number {
  return sumRunMeters(runActivitiesInWindow(activities, window));
}

function completedWorkoutsInWindow(
  workouts: TrainingVolumeStrengthWorkoutInput[],
  window: TrainingWeekWindow,
): TrainingVolumeStrengthWorkoutInput[] {
  const start = localDateOnly(window.weekStart);
  const end = localDateOnly(window.weekEnd);
  return workouts.filter(
    (workout) =>
      workout.completed === true &&
      typeof workout.date === 'string' &&
      workout.date >= start &&
      workout.date < end,
  );
}

function workoutSets(workout: TrainingVolumeStrengthWorkoutInput): number {
  return (workout.exercises ?? []).reduce(
    (sum, exercise) =>
      sum +
      (typeof exercise.sets === 'number' && Number.isFinite(exercise.sets)
        ? exercise.sets
        : 0),
    0,
  );
}

function sumStrengthSets(
  workouts: TrainingVolumeStrengthWorkoutInput[],
): number {
  return workouts.reduce((sum, workout) => sum + workoutSets(workout), 0);
}

export function strengthSetsInWeek(
  workouts: TrainingVolumeStrengthWorkoutInput[],
  window: TrainingWeekWindow,
): number {
  return sumStrengthSets(completedWorkoutsInWindow(workouts, window));
}

function frequencyTrigger(
  activities: TrainingVolumeRunInput[],
  workouts: TrainingVolumeStrengthWorkoutInput[],
  window: TrainingWeekWindow,
): 'seven_days' | 'six_consecutive_strength' | null {
  const runDates = new Set(
    runActivitiesInWindow(activities, window)
      .map((activity) => activityDate(activity.start_date))
      .filter((date): date is Date => date !== null)
      .map((date) => localDateOnly(date)),
  );
  const completed = completedWorkoutsInWindow(workouts, window);
  const strengthDates = new Set(completed.map((workout) => workout.date));
  for (const date of strengthDates) runDates.add(date);

  const trained = Array.from({ length: 7 }, (_, day) =>
    runDates.has(localDateOnly(addDaysLocal(window.weekStart, day))),
  );
  if (trained.every(Boolean)) return 'seven_days';

  for (const start of [0, 1]) {
    const consecutive = trained.slice(start, start + 6);
    if (!consecutive.every(Boolean)) continue;
    const hasStrength = Array.from({ length: 6 }, (_, offset) =>
      localDateOnly(addDaysLocal(window.weekStart, start + offset)),
    ).some((date) => strengthDates.has(date));
    if (hasStrength) return 'six_consecutive_strength';
  }

  return null;
}

function formatDecimal(value: number, decimals: number): string {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return String(rounded).replace('.', ',');
}

function formatKm(meters: number): string {
  return formatDecimal(meters / 1000, 2);
}

function formatSets(sets: number): string {
  return formatDecimal(sets, 1);
}

/**
 * Regra determinística do Alerta de excesso: só realizado concluído na
 * semana local `[segunda, domingo+1)`, sem persistência. Devolve um único
 * alerta com todos os motivos em ordem fixa, ou `null`.
 */
export function buildExcessAlert(
  input: BuildExcessAlertInput,
): ExcessAlert | null {
  if (input.now.getTime() < input.weekStart.getTime()) return null;

  const window = windowForWeekStart(input.weekStart);
  const reasons: ExcessAlertReason[] = [];

  const actualRun = runMetersInWeek(input.activities, window);

  if (input.hasPlan && input.plannedMeters !== null) {
    const planned = input.plannedMeters;
    if (actualRun - planned >= 1000 && actualRun > planned * 1.15) {
      reasons.push({
        code: 'run_above_plan',
        message: `Corrida acima do planejado: ${formatKm(actualRun)} km realizados contra ${formatKm(planned)} km planejados.`,
      });
    }
  } else {
    const previous = [1, 2, 3].map((weeksAgo) =>
      runActivitiesInWindow(
        input.activities,
        previousWindow(input.weekStart, weeksAgo),
      ),
    );
    const baseWeeks = previous.filter((runs) => runs.length > 0).length;
    if (baseWeeks >= 2) {
      const average =
        previous.reduce((sum, runs) => sum + sumRunMeters(runs), 0) / 3;
      if (actualRun - average >= 1000 && actualRun > average * 1.15) {
        reasons.push({
          code: 'run_above_history',
          message: `Corrida acima da média das 3 semanas anteriores: ${formatKm(actualRun)} km realizados contra média de ${formatKm(average)} km.`,
        });
      }
    }
  }

  const actualSets = strengthSetsInWeek(input.strengthWorkouts, window);
  const previousStrength = [1, 2, 3].map((weeksAgo) =>
    completedWorkoutsInWindow(
      input.strengthWorkouts,
      previousWindow(input.weekStart, weeksAgo),
    ),
  );
  const strengthBaseWeeks = previousStrength.filter(
    (workouts) => workouts.length > 0,
  ).length;
  if (strengthBaseWeeks >= 2) {
    const average =
      previousStrength.reduce(
        (sum, workouts) => sum + sumStrengthSets(workouts),
        0,
      ) / 3;
    if (actualSets > average * 1.2) {
      reasons.push({
        code: 'strength_above_history',
        message: `Volume de força acima de 120% da média das 3 semanas anteriores: ${formatSets(actualSets)} séries contra média de ${formatSets(average)} séries.`,
      });
    }
  }

  const frequency = frequencyTrigger(
    input.activities,
    input.strengthWorkouts,
    window,
  );
  if (frequency === 'seven_days') {
    reasons.push({
      code: 'frequency',
      message: 'Frequência elevada: treino em todos os 7 dias da semana.',
    });
  } else if (frequency === 'six_consecutive_strength') {
    reasons.push({
      code: 'frequency',
      message:
        'Frequência elevada: 6 dias consecutivos de treino com ao menos um treino de força.',
    });
  }

  if (reasons.length === 0) return null;

  const heavyCheckIn =
    input.checkInLevel === 'pesado' || input.checkInLevel === 'muito_pesado';
  if (heavyCheckIn) {
    const label = input.checkInLevel === 'pesado' ? 'Pesado' : 'Muito pesado';
    const clause = ` O Check-in semanal "${label}" é um fator agravante.`;
    for (const reason of reasons) {
      reason.message += clause;
    }
  }

  return {
    active: true,
    reasons,
    check_in_aggravating: heavyCheckIn,
  };
}
