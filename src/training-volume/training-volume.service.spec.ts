import { HttpException } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import type { Activity } from 'src/activities/entities/activity.entity';
import type { Goal } from 'src/goals/entities/goal.entity';
import type { StrengthWorkout } from 'src/strength-workouts/entities/strength-workout.entity';
import type { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import type { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import type { WeeklyCheckIn } from './entities/weekly-check-in.entity';
import type { WeeklyCheckInLevel } from './training-volume-rules';
import { TrainingVolumeService } from './training-volume.service';

const NOW = new Date(2026, 11, 2, 12, 0, 0); // quarta-feira, 02/12/2026
const WEEK_START = new Date(2026, 10, 30); // segunda-feira, 30/11/2026
const WEEK_START_ISO = WEEK_START.toISOString();
const NEXT_WEEK_START = new Date(2026, 11, 7); // segunda-feira, 07/12/2026

function addDays(date: Date, days: number): Date {
  const copy = new Date(date.getTime());
  copy.setDate(copy.getDate() + days);
  return copy;
}

function ymd(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function matchesValue(actual: unknown, expected: unknown): boolean {
  if (
    expected &&
    typeof expected === 'object' &&
    '_type' in (expected as Record<string, unknown>)
  ) {
    const operator = expected as {
      _type: string;
      value?: unknown;
      child?: unknown;
    };
    const value = operator.value;
    if (operator._type === 'not') return actual !== value;
    if (operator._type === 'in') return (value as unknown[]).includes(actual);
    if (operator._type === 'and') {
      return (value as unknown[]).every((item) => matchesValue(actual, item));
    }
    if (operator._type === 'moreThanOrEqual') {
      return actual instanceof Date && value instanceof Date
        ? actual.getTime() >= value.getTime()
        : String(actual) >= String(value);
    }
    if (operator._type === 'lessThan') {
      return actual instanceof Date && value instanceof Date
        ? actual.getTime() < value.getTime()
        : String(actual) < String(value);
    }
    if (operator._type === 'between') {
      const [from, to] = value as [unknown, unknown];
      if (actual instanceof Date) {
        return (
          actual.getTime() >= (from as Date).getTime() &&
          actual.getTime() <= (to as Date).getTime()
        );
      }
      return String(actual) >= String(from) && String(actual) <= String(to);
    }
    return false;
  }
  if (expected instanceof Date) {
    return actual instanceof Date && actual.getTime() === expected.getTime();
  }
  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object') return false;
    return Object.entries(expected as Record<string, unknown>).every(
      ([key, value]) =>
        matchesValue((actual as Record<string, unknown>)[key], value),
    );
  }
  return actual === expected;
}

function matchesWhere(
  row: Record<string, unknown>,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([key, expected]) =>
    matchesValue(row[key], expected),
  );
}

interface StoredCheckIn {
  id?: string;
  userId: string;
  weekStart: string;
  level: WeeklyCheckInLevel;
  note?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

interface HarnessInput {
  checkIns?: StoredCheckIn[];
  goals?: Goal[];
  plans?: TrainingPlan[];
  activities?: Activity[];
  workouts?: StrengthWorkout[];
}

function createHarness(initial: HarnessInput = {}) {
  const state = {
    checkIns: (initial.checkIns ?? []).map((row) => ({ ...row })),
    goals: (initial.goals ?? []).map((row) => ({ ...row })),
    plans: (initial.plans ?? []).map((row) => ({
      ...row,
      sessions: [...(row.sessions ?? [])],
    })),
    activities: (initial.activities ?? []).map((row) => ({ ...row })),
    workouts: (initial.workouts ?? []).map((row) => ({
      ...row,
      exercises: [...(row.exercises ?? [])],
    })),
  };

  const checkInRepository = {
    find: jest.fn(
      (options: {
        where: Record<string, unknown>;
        order?: { weekStart?: 'ASC' | 'DESC' };
      }) => {
        const found = state.checkIns
          .filter((row) =>
            matchesWhere(
              row as unknown as Record<string, unknown>,
              options.where,
            ),
          )
          .map((row) => ({ ...row }));
        found.sort((a, b) => a.weekStart.localeCompare(b.weekStart));
        if (options.order?.weekStart === 'DESC') found.reverse();
        return Promise.resolve(found);
      },
    ),
    findOne: jest.fn((options: { where: Record<string, unknown> }) => {
      const found = state.checkIns.find((row) =>
        matchesWhere(row as unknown as Record<string, unknown>, options.where),
      );
      return Promise.resolve(found ? { ...found } : null);
    }),
    create: jest.fn((value: Partial<WeeklyCheckIn>) => ({ ...value })),
    save: jest.fn((entity: StoredCheckIn) => {
      const row: StoredCheckIn = { ...entity };
      if (!row.id) row.id = uuidv7();
      if (!row.createdAt) row.createdAt = new Date(NOW.getTime());
      row.updatedAt = new Date(NOW.getTime());
      const index = state.checkIns.findIndex((item) => item.id === row.id);
      if (index >= 0) state.checkIns[index] = row;
      else state.checkIns.push(row);
      return Promise.resolve({ ...row });
    }),
  };

  const goalRepository = {
    findOne: jest.fn((options: { where: Record<string, unknown> }) => {
      const found = state.goals
        .filter((goal) =>
          matchesWhere(
            goal as unknown as Record<string, unknown>,
            options.where,
          ),
        )
        .sort(
          (a, b) =>
            (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0),
        );
      return Promise.resolve(found[0] ? { ...found[0] } : null);
    }),
  };

  const planRepository = {
    findOne: jest.fn((options: { where: Record<string, unknown> }) => {
      const found = state.plans.find((plan) =>
        matchesWhere(plan as unknown as Record<string, unknown>, options.where),
      );
      if (!found) return Promise.resolve(null);
      const copy = {
        ...found,
        sessions: [...(found.sessions ?? [])].sort(
          (a, b) => a.dayOrder - b.dayOrder,
        ),
      };
      return Promise.resolve(copy);
    }),
  };

  const activityRepository = {
    find: jest.fn((options: { where: Record<string, unknown> }) => {
      const found = state.activities
        .filter((activity) =>
          matchesWhere(
            activity as unknown as Record<string, unknown>,
            options.where,
          ),
        )
        .map((activity) => ({ ...activity }));
      found.sort(
        (a, b) =>
          (a.start_date?.getTime() ?? 0) - (b.start_date?.getTime() ?? 0),
      );
      return Promise.resolve(found);
    }),
  };

  const workoutRepository = {
    find: jest.fn((options: { where: Record<string, unknown> }) => {
      const found = state.workouts
        .filter((workout) =>
          matchesWhere(
            workout as unknown as Record<string, unknown>,
            options.where,
          ),
        )
        .map((workout) => ({
          ...workout,
          exercises: [...(workout.exercises ?? [])].map((exercise) => ({
            ...exercise,
          })),
        }));
      found.sort((a, b) => a.date.localeCompare(b.date));
      return Promise.resolve(found);
    }),
  };

  const service = new TrainingVolumeService(
    checkInRepository as never,
    goalRepository as never,
    planRepository as never,
    activityRepository as never,
    workoutRepository as never,
  );

  return {
    service,
    state,
    checkInRepository,
    goalRepository,
    planRepository,
    activityRepository,
    workoutRepository,
  };
}

function makeGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    id: 'goal-1',
    userId: 'user-1',
    title: 'Meta de teste',
    targetDistance: 10000,
    targetDate: '2026-12-20',
    discipline: 'Corrida de rua',
    currentProgress: 0,
    status: 'active',
    daysPerWeek: 4,
    threeKmTime: 1200,
    createdAt: new Date(2026, 10, 1),
    milestones: [],
    ...overrides,
  } as Goal;
}

function makeSession(
  overrides: Partial<TrainingSession> = {},
): TrainingSession {
  return {
    id: 'session-1',
    planId: 'plan-1',
    day: 'Ter',
    dayOrder: 1,
    type: 'easy',
    plannedDistance: 5000,
    plannedPace: 360,
    completed: false,
    ...overrides,
  } as TrainingSession;
}

function makePlan(overrides: Partial<TrainingPlan> = {}): TrainingPlan {
  return {
    id: 'plan-1',
    userId: 'user-1',
    goalId: 'goal-1',
    weekStart: WEEK_START_ISO,
    sessions: [],
    ...overrides,
  } as TrainingPlan;
}

function makeActivity(overrides: Partial<Activity> = {}): Activity {
  return {
    id: `activity-${overrides.id ?? '1'}`,
    sport_type: 'Run',
    type: 'Run',
    start_date: new Date(2026, 10, 30, 8, 0, 0),
    distance: 5000,
    moving_time: 1500,
    name: 'Corrida',
    user: { id: 'user-1' },
    ...overrides,
  } as unknown as Activity;
}

function makeWorkout(
  overrides: Partial<StrengthWorkout> = {},
): StrengthWorkout {
  return {
    id: `workout-${overrides.id ?? '1'}`,
    userId: 'user-1',
    date: ymd(WEEK_START),
    name: 'Força A',
    completed: true,
    exercises: [
      {
        id: 'exercise-1',
        workoutId: 'workout-1',
        position: 0,
        name: 'Agachamento',
        sets: 4,
        reps: 10,
        loadKg: 20,
      },
    ],
    ...overrides,
  } as StrengthWorkout;
}

function workoutWithSets(
  date: string,
  sets: number,
  options: { userId?: string; completed?: boolean } = {},
): StrengthWorkout {
  const userId = options.userId ?? 'user-1';
  const id = `workout-${userId}-${date}`;
  return makeWorkout({
    id,
    userId,
    date,
    completed: options.completed ?? true,
    exercises: [
      {
        id: `exercise-${userId}-${date}`,
        workoutId: id,
        position: 0,
        name: 'Agachamento',
        sets,
        reps: 10,
        loadKg: 20,
      },
    ],
  });
}

function runOn(date: Date, distance: number, id = 'run'): Activity {
  const start = new Date(date.getTime());
  start.setHours(8, 0, 0, 0);
  return makeActivity({
    id,
    start_date: start,
    distance,
  });
}

function planWithMeters(
  plannedMeters: number,
  weekStart: Date = WEEK_START,
): TrainingPlan {
  return makePlan({
    weekStart: weekStart.toISOString(),
    sessions: [
      makeSession({
        id: 'easy',
        dayOrder: 1,
        plannedDistance: plannedMeters / 2,
      }),
      makeSession({
        id: 'long',
        type: 'long_run',
        dayOrder: 6,
        plannedDistance: plannedMeters / 2,
      }),
      makeSession({
        id: 'rest',
        type: 'rest',
        dayOrder: 0,
        plannedDistance: 99999,
      }),
    ],
  });
}

function reasonCodes(
  alert: { reasons: Array<{ code: string }> } | null,
): string[] {
  return alert?.reasons.map((reason) => reason.code) ?? [];
}

async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  code: string,
) {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(HttpException);
  const exception = caught as HttpException;
  expect(exception.getStatus()).toBe(status);
  expect(exception.getResponse()).toMatchObject({ code });
  return exception;
}

describe('TrainingVolumeService', () => {
  describe('leitura semanal', () => {
    it('usa a semana local atual quando weekStart está ausente', async () => {
      const harness = createHarness();

      const view = await harness.service.getWeekly('user-1', undefined, NOW);

      expect(view.week_start).toBe(WEEK_START_ISO);
      expect(view.has_plan).toBe(false);
      expect(view.run).toEqual({ planned_meters: null, actual_meters: 0 });
      expect(view.strength_volume_sets).toBe(0);
    });

    it('normaliza YYYY-MM-DD e ISO de segunda no mesmo week_start de weekly_reviews', async () => {
      const harness = createHarness();

      const dateOnlyView = await harness.service.getWeekly(
        'user-1',
        ymd(WEEK_START),
        NOW,
      );
      const isoView = await harness.service.getWeekly(
        'user-1',
        WEEK_START_ISO,
        NOW,
      );

      expect(dateOnlyView.week_start).toBe(WEEK_START_ISO);
      expect(isoView.week_start).toBe(WEEK_START_ISO);
    });

    it('recusa weekStart inválido ou que não é segunda com INVALID_WEEK', async () => {
      const harness = createHarness();

      await expectHttpError(
        harness.service.getWeekly('user-1', 'nao-e-data', NOW),
        400,
        'INVALID_WEEK',
      );
      await expectHttpError(
        harness.service.getWeekly('user-1', '2026-12-01', NOW),
        400,
        'INVALID_WEEK',
      );
      await expectHttpError(
        harness.service.getWeekly('user-1', '2026-02-30', NOW),
        400,
        'INVALID_WEEK',
      );
    });

    it('devolve planned_meters null sem plano vigente e a soma das sessões não-descanso com plano', async () => {
      const withoutPlan = createHarness();
      const noPlanView = await withoutPlan.service.getWeekly(
        'user-1',
        undefined,
        NOW,
      );
      expect(noPlanView.has_plan).toBe(false);
      expect(noPlanView.run.planned_meters).toBeNull();

      const withPlan = createHarness({
        goals: [makeGoal()],
        plans: [
          makePlan({
            sessions: [
              makeSession({
                id: 'easy',
                type: 'easy',
                dayOrder: 1,
                plannedDistance: 5000,
              }),
              makeSession({
                id: 'rest',
                type: 'rest',
                dayOrder: 0,
                plannedDistance: 8000,
              }),
              makeSession({
                id: 'long',
                type: 'long_run',
                dayOrder: 6,
                plannedDistance: 10000,
              }),
            ],
          }),
        ],
      });
      const planView = await withPlan.service.getWeekly(
        'user-1',
        undefined,
        NOW,
      );
      expect(planView.has_plan).toBe(true);
      expect(planView.run.planned_meters).toBe(15000);

      const inactiveGoal = createHarness({
        goals: [makeGoal({ status: 'pending_benchmark' })],
        plans: [makePlan()],
      });
      const inactiveView = await inactiveGoal.service.getWeekly(
        'user-1',
        undefined,
        NOW,
      );
      expect(inactiveView.has_plan).toBe(false);
      expect(inactiveView.run.planned_meters).toBeNull();
    });

    it('zera realizado e força e devolve excess_alert null em semana futura', async () => {
      const harness = createHarness({
        goals: [makeGoal()],
        plans: [
          makePlan({
            weekStart: NEXT_WEEK_START.toISOString(),
            sessions: [
              makeSession({ plannedDistance: 7000 }),
              makeSession({
                id: 'rest',
                type: 'rest',
                plannedDistance: 7000,
              }),
            ],
          }),
        ],
        activities: [
          makeActivity({
            id: 'future-run',
            start_date: new Date(2026, 11, 7, 8, 0, 0),
            distance: 12000,
          }),
        ],
        workouts: [
          makeWorkout({
            id: 'future-workout',
            date: ymd(NEXT_WEEK_START),
            exercises: [
              {
                id: 'future-exercise',
                workoutId: 'workout-future-workout',
                position: 0,
                name: 'Agachamento',
                sets: 10,
                reps: 10,
                loadKg: 20,
              },
            ],
          }),
        ],
      });

      const view = await harness.service.getWeekly(
        'user-1',
        NEXT_WEEK_START.toISOString(),
        NOW,
      );

      expect(view.has_plan).toBe(true);
      expect(view.run.planned_meters).toBe(7000);
      expect(view.run.actual_meters).toBe(0);
      expect(view.strength_volume_sets).toBe(0);
      expect(view.excess_alert).toBeNull();
    });

    it('monta WeeklyVolumeView em snake_case com check_in e excess_alert anuláveis', async () => {
      const harness = createHarness();

      const view = await harness.service.getWeekly('user-1', undefined, NOW);

      expect(Object.keys(view).sort()).toEqual([
        'check_in',
        'excess_alert',
        'has_plan',
        'run',
        'strength_volume_sets',
        'week_start',
      ]);
      expect(Object.keys(view.run).sort()).toEqual([
        'actual_meters',
        'planned_meters',
      ]);
      expect(view.check_in).toBeNull();
      expect(view.excess_alert).toBeNull();
    });
  });

  describe('alerta de excesso', () => {
    it('dispara corrida acima do plano só com 1 km e 15%, exclui rest e ignora dados fora da janela', async () => {
      const triggers = createHarness({
        goals: [makeGoal()],
        plans: [planWithMeters(10000)],
        activities: [runOn(WEEK_START, 12000, 'current')],
      });
      const triggered = await triggers.service.getWeekly(
        'user-1',
        undefined,
        NOW,
      );
      expect(reasonCodes(triggered.excess_alert)).toEqual(['run_above_plan']);

      const exactly15Percent = createHarness({
        goals: [makeGoal()],
        plans: [planWithMeters(10000)],
        activities: [runOn(WEEK_START, 11500, 'current')],
      });
      expect(
        (await exactly15Percent.service.getWeekly('user-1', undefined, NOW))
          .excess_alert,
      ).toBeNull();

      const only15PercentShortOf1Km = createHarness({
        goals: [makeGoal()],
        plans: [planWithMeters(5000)],
        activities: [runOn(WEEK_START, 5800, 'current')],
      });
      expect(
        (
          await only15PercentShortOf1Km.service.getWeekly(
            'user-1',
            undefined,
            NOW,
          )
        ).excess_alert,
      ).toBeNull();

      const outsideWindow = createHarness({
        goals: [makeGoal()],
        plans: [planWithMeters(10000)],
        activities: [
          runOn(WEEK_START, 12000, 'current'),
          runOn(addDays(WEEK_START, -1), 50000, 'before'),
          runOn(addDays(NEXT_WEEK_START, 0), 50000, 'after'),
          makeActivity({
            id: 'ride',
            sport_type: 'Ride',
            type: 'Ride',
            start_date: new Date(WEEK_START.getTime()),
            distance: 50000,
          }),
        ],
      });
      const outsideView = await outsideWindow.service.getWeekly(
        'user-1',
        undefined,
        NOW,
      );
      expect(outsideView.run.actual_meters).toBe(12000);
      expect(reasonCodes(outsideView.excess_alert)).toEqual(['run_above_plan']);
    });

    it('dispara corrida sem plano pela média das 3 semanas dividida por 3 com base mínima de 2 semanas', async () => {
      const prev1 = addDays(WEEK_START, -7);
      const prev2 = addDays(WEEK_START, -14);
      const prev3 = addDays(WEEK_START, -21);

      const triggers = createHarness({
        activities: [
          runOn(WEEK_START, 5500, 'current'),
          runOn(prev1, 6000, 'prev1'),
          runOn(prev2, 6000, 'prev2'),
        ],
      });
      const triggered = await triggers.service.getWeekly(
        'user-1',
        undefined,
        NOW,
      );
      expect(reasonCodes(triggered.excess_alert)).toEqual([
        'run_above_history',
      ]);

      const exactlyMargin = createHarness({
        activities: [
          runOn(WEEK_START, 4600, 'current'),
          runOn(prev1, 6000, 'prev1'),
          runOn(prev2, 6000, 'prev2'),
        ],
      });
      expect(
        (await exactlyMargin.service.getWeekly('user-1', undefined, NOW))
          .excess_alert,
      ).toBeNull();

      const onlyOneBaseWeek = createHarness({
        activities: [
          runOn(WEEK_START, 30000, 'current'),
          runOn(prev1, 6000, 'prev1'),
        ],
      });
      expect(
        (await onlyOneBaseWeek.service.getWeekly('user-1', undefined, NOW))
          .excess_alert,
      ).toBeNull();

      // Semana zerada continua dividindo o total por 3.
      const zeroWeek = createHarness({
        activities: [
          runOn(WEEK_START, 5500, 'current'),
          runOn(prev1, 6000, 'prev1'),
          runOn(prev2, 6000, 'prev2'),
        ],
      });
      const zeroWeekView = await zeroWeek.service.getWeekly(
        'user-1',
        undefined,
        NOW,
      );
      expect(zeroWeekView.run.actual_meters).toBe(5500);
      expect(reasonCodes(zeroWeekView.excess_alert)).toEqual([
        'run_above_history',
      ]);
      expect(prev3.getTime()).toBeLessThan(prev2.getTime());
    });

    it('dispara Volume de força estritamente acima de 120% da média com base mínima de 2 semanas', async () => {
      const prev1 = ymd(addDays(WEEK_START, -7));
      const prev2 = ymd(addDays(WEEK_START, -14));
      const currentDate = ymd(WEEK_START);

      const triggers = createHarness({
        workouts: [
          workoutWithSets(currentDate, 13),
          workoutWithSets(prev1, 10),
          workoutWithSets(prev2, 20),
        ],
      });
      const triggered = await triggers.service.getWeekly(
        'user-1',
        undefined,
        NOW,
      );
      expect(triggered.strength_volume_sets).toBe(13);
      expect(reasonCodes(triggered.excess_alert)).toEqual([
        'strength_above_history',
      ]);

      const exactly120Percent = createHarness({
        workouts: [
          workoutWithSets(currentDate, 12),
          workoutWithSets(prev1, 10),
          workoutWithSets(prev2, 20),
        ],
      });
      expect(
        (await exactly120Percent.service.getWeekly('user-1', undefined, NOW))
          .excess_alert,
      ).toBeNull();

      const onlyOneBaseWeek = createHarness({
        workouts: [
          workoutWithSets(currentDate, 30),
          workoutWithSets(prev1, 10),
        ],
      });
      expect(
        (await onlyOneBaseWeek.service.getWeekly('user-1', undefined, NOW))
          .excess_alert,
      ).toBeNull();

      const ignoresUncompletedAndOtherAthlete = createHarness({
        workouts: [
          workoutWithSets(currentDate, 30, { completed: false }),
          workoutWithSets(currentDate, 99, { userId: 'user-2' }),
          workoutWithSets(prev1, 10),
          workoutWithSets(prev2, 20),
        ],
      });
      const ignoredView =
        await ignoresUncompletedAndOtherAthlete.service.getWeekly(
          'user-1',
          undefined,
          NOW,
        );
      expect(ignoredView.strength_volume_sets).toBe(0);
      expect(ignoredView.excess_alert).toBeNull();
    });

    it('dispara frequência com 7 dias treinados ou 6 consecutivos com Treino de força concluído', async () => {
      const sevenDays = createHarness({
        activities: Array.from({ length: 7 }, (_, day) =>
          runOn(addDays(WEEK_START, day), 1000, `day-${day}`),
        ),
      });
      const sevenView = await sevenDays.service.getWeekly(
        'user-1',
        undefined,
        NOW,
      );
      expect(reasonCodes(sevenView.excess_alert)).toEqual(['frequency']);

      const sixWithStrength = createHarness({
        activities: Array.from({ length: 6 }, (_, day) =>
          runOn(addDays(WEEK_START, day), 1000, `day-${day}`),
        ),
        workouts: [workoutWithSets(ymd(addDays(WEEK_START, 4)), 4)],
      });
      const sixWithStrengthView = await sixWithStrength.service.getWeekly(
        'user-1',
        undefined,
        NOW,
      );
      expect(reasonCodes(sixWithStrengthView.excess_alert)).toEqual([
        'frequency',
      ]);

      const sixWithoutStrength = createHarness({
        activities: Array.from({ length: 6 }, (_, day) =>
          runOn(addDays(WEEK_START, day), 1000, `day-${day}`),
        ),
      });
      expect(
        (await sixWithoutStrength.service.getWeekly('user-1', undefined, NOW))
          .excess_alert,
      ).toBeNull();

      const sixWithUncompletedStrength = createHarness({
        activities: Array.from({ length: 6 }, (_, day) =>
          runOn(addDays(WEEK_START, day), 1000, `day-${day}`),
        ),
        workouts: [
          workoutWithSets(ymd(addDays(WEEK_START, 4)), 4, {
            completed: false,
          }),
        ],
      });
      expect(
        (
          await sixWithUncompletedStrength.service.getWeekly(
            'user-1',
            undefined,
            NOW,
          )
        ).excess_alert,
      ).toBeNull();

      // Seis dias consecutivos cruzando o domingo anterior não contam.
      const crossingWeekStart = createHarness({
        activities: Array.from({ length: 5 }, (_, day) =>
          runOn(addDays(WEEK_START, day), 1000, `day-${day}`),
        ),
        workouts: [
          workoutWithSets(ymd(addDays(WEEK_START, -1)), 4),
          workoutWithSets(ymd(addDays(WEEK_START, 4)), 4),
        ],
      });
      expect(
        (await crossingWeekStart.service.getWeekly('user-1', undefined, NOW))
          .excess_alert,
      ).toBeNull();

      const sixAtWeekEnd = createHarness({
        activities: Array.from({ length: 6 }, (_, day) =>
          runOn(addDays(WEEK_START, day + 1), 1000, `day-${day}`),
        ),
        workouts: [workoutWithSets(ymd(addDays(WEEK_START, 6)), 4)],
      });
      expect(
        reasonCodes(
          (await sixAtWeekEnd.service.getWeekly('user-1', undefined, NOW))
            .excess_alert,
        ),
      ).toEqual(['frequency']);
    });

    it('devolve um único alerta com todos os motivos em ordem determinística e mensagens em pt-BR', async () => {
      const prev1 = ymd(addDays(WEEK_START, -7));
      const prev2 = ymd(addDays(WEEK_START, -14));
      const harness = createHarness({
        goals: [makeGoal()],
        plans: [planWithMeters(10000)],
        activities: [
          runOn(addDays(WEEK_START, 0), 3000, 'day-0'),
          runOn(addDays(WEEK_START, 1), 2000, 'day-1'),
          runOn(addDays(WEEK_START, 2), 2000, 'day-2'),
          runOn(addDays(WEEK_START, 3), 2000, 'day-3'),
          runOn(addDays(WEEK_START, 4), 2000, 'day-4'),
          runOn(addDays(WEEK_START, 5), 1000, 'day-5'),
          runOn(addDays(WEEK_START, 6), 1000, 'day-6'),
        ],
        workouts: [
          workoutWithSets(ymd(WEEK_START), 20),
          workoutWithSets(prev1, 10),
          workoutWithSets(prev2, 10),
        ],
      });

      const view = await harness.service.getWeekly('user-1', undefined, NOW);

      expect(view.excess_alert?.active).toBe(true);
      expect(reasonCodes(view.excess_alert)).toEqual([
        'run_above_plan',
        'strength_above_history',
        'frequency',
      ]);
      expect(view.excess_alert?.check_in_aggravating).toBe(false);
      for (const reason of view.excess_alert?.reasons ?? []) {
        expect(reason.message.length).toBeGreaterThan(0);
      }
      expect(view.excess_alert?.reasons[0].message).toMatch(/Corrida/);
      expect(view.excess_alert?.reasons[1].message).toMatch(/força/);
      expect(view.excess_alert?.reasons[2].message).toMatch(/Frequência/);
    });

    it('não dispara em semana futura, sem dados ou sem base e não dispara só por Check-in', async () => {
      const future = createHarness({
        activities: [runOn(NEXT_WEEK_START, 50000, 'future')],
        workouts: [workoutWithSets(ymd(NEXT_WEEK_START), 100)],
      });
      expect(
        (
          await future.service.getWeekly(
            'user-1',
            NEXT_WEEK_START.toISOString(),
            NOW,
          )
        ).excess_alert,
      ).toBeNull();

      const empty = createHarness();
      expect(
        (await empty.service.getWeekly('user-1', undefined, NOW)).excess_alert,
      ).toBeNull();

      const withoutBase = createHarness({
        activities: [runOn(WEEK_START, 50000, 'current')],
        workouts: [workoutWithSets(ymd(WEEK_START), 100)],
      });
      expect(
        (await withoutBase.service.getWeekly('user-1', undefined, NOW))
          .excess_alert,
      ).toBeNull();

      for (const level of ['pesado', 'muito_pesado'] as const) {
        const heavyOnly = createHarness({
          checkIns: [
            {
              id: `checkin-${level}`,
              userId: 'user-1',
              weekStart: WEEK_START_ISO,
              level,
            },
          ],
        });
        const view = await heavyOnly.service.getWeekly(
          'user-1',
          undefined,
          NOW,
        );
        expect(view.excess_alert).toBeNull();
      }
    });

    it('marca check_in_aggravating com Check-in Pesado/Muito pesado quando há excesso e cita o agravante', async () => {
      for (const [level, label] of [
        ['pesado', 'Pesado'],
        ['muito_pesado', 'Muito pesado'],
      ] as const) {
        const harness = createHarness({
          goals: [makeGoal()],
          plans: [planWithMeters(10000)],
          activities: [runOn(WEEK_START, 12000, 'current')],
          checkIns: [
            {
              id: `checkin-${level}`,
              userId: 'user-1',
              weekStart: WEEK_START_ISO,
              level,
            },
          ],
        });
        const view = await harness.service.getWeekly('user-1', undefined, NOW);
        expect(view.excess_alert?.check_in_aggravating).toBe(true);
        expect(view.excess_alert?.reasons[0].message).toContain('Check-in');
        expect(view.excess_alert?.reasons[0].message).toContain(label);
      }

      const adequate = createHarness({
        goals: [makeGoal()],
        plans: [planWithMeters(10000)],
        activities: [runOn(WEEK_START, 12000, 'current')],
        checkIns: [
          {
            id: 'checkin-adequado',
            userId: 'user-1',
            weekStart: WEEK_START_ISO,
            level: 'adequado',
          },
        ],
      });
      const adequateView = await adequate.service.getWeekly(
        'user-1',
        undefined,
        NOW,
      );
      expect(adequateView.excess_alert?.check_in_aggravating).toBe(false);
      expect(adequateView.excess_alert?.reasons[0].message).not.toContain(
        'Check-in',
      );
    });

    it('recalcula o alerta na leitura seguinte após corrigir ou excluir atividade ou treino, isolando outro atleta', async () => {
      const prev1 = ymd(addDays(WEEK_START, -7));
      const prev2 = ymd(addDays(WEEK_START, -14));
      const harness = createHarness({
        goals: [makeGoal()],
        plans: [planWithMeters(10000)],
        activities: [
          runOn(WEEK_START, 12000, 'current'),
          runOn(WEEK_START, 5000, 'other-athlete'),
        ],
        workouts: [
          workoutWithSets(ymd(WEEK_START), 20),
          workoutWithSets(prev1, 10),
          workoutWithSets(prev2, 10),
        ],
      });
      // A atividade do outro atleta precisa pertencer a ele no cenário.
      harness.state.activities[1].user = { id: 'user-2' } as never;

      const first = await harness.service.getWeekly('user-1', undefined, NOW);
      expect(reasonCodes(first.excess_alert)).toEqual([
        'run_above_plan',
        'strength_above_history',
      ]);
      expect(first.run.actual_meters).toBe(12000);

      harness.state.activities = harness.state.activities.filter(
        (activity) => activity.id !== 'current',
      );
      const afterDelete = await harness.service.getWeekly(
        'user-1',
        undefined,
        NOW,
      );
      expect(afterDelete.run.actual_meters).toBe(0);
      expect(reasonCodes(afterDelete.excess_alert)).toEqual([
        'strength_above_history',
      ]);

      harness.state.workouts = harness.state.workouts.map((workout) =>
        workout.date === ymd(WEEK_START)
          ? { ...workout, completed: false }
          : workout,
      );
      const afterUncomplete = await harness.service.getWeekly(
        'user-1',
        undefined,
        NOW,
      );
      expect(afterUncomplete.strength_volume_sets).toBe(0);
      expect(afterUncomplete.excess_alert).toBeNull();

      const other = await harness.service.getWeekly('user-2', undefined, NOW);
      expect(other.run.actual_meters).toBe(5000);
      expect(other.strength_volume_sets).toBe(0);
    });
  });

  describe('check-in semanal', () => {
    it('cria o Check-in da semana atual nos quatro níveis e trima a nota, vazia vira null', async () => {
      for (const level of [
        'leve',
        'adequado',
        'pesado',
        'muito_pesado',
      ] as const) {
        const harness = createHarness();
        const view = await harness.service.saveCheckIn(
          'user-1',
          ymd(WEEK_START),
          { level, note: '  semana equilibrada  ' },
          NOW,
        );

        expect(view.level).toBe(level);
        expect(view.week_start).toBe(WEEK_START_ISO);
        expect(view.note).toBe('semana equilibrada');
        expect(view.editable).toBe(true);
        expect(view.id).toMatch(/^00000000-0000-7000-8000-\d{12}$/);
        expect(view.created_at).not.toBeNull();
        expect(view.updated_at).not.toBeNull();
        expect(harness.state.checkIns).toHaveLength(1);
        expect(harness.state.checkIns[0]).toMatchObject({
          userId: 'user-1',
          weekStart: WEEK_START_ISO,
          level,
          note: 'semana equilibrada',
        });
      }

      for (const note of ['   ', undefined, null]) {
        const harness = createHarness();
        const view = await harness.service.saveCheckIn(
          'user-1',
          WEEK_START_ISO,
          { level: 'leve', ...(note === undefined ? {} : { note }) },
          NOW,
        );
        expect(view.note).toBeNull();
        expect(harness.state.checkIns[0].note).toBeNull();
      }
    });

    it('edita o Check-in da semana atual preservando o id e substitui a nota', async () => {
      const harness = createHarness();
      const created = await harness.service.saveCheckIn(
        'user-1',
        WEEK_START_ISO,
        { level: 'adequado', note: 'primeira' },
        NOW,
      );
      const updated = await harness.service.saveCheckIn(
        'user-1',
        WEEK_START_ISO,
        { level: 'pesado', note: 'segunda' },
        NOW,
      );

      expect(updated.id).toBe(created.id);
      expect(updated.level).toBe('pesado');
      expect(updated.note).toBe('segunda');
      expect(updated.week_start).toBe(WEEK_START_ISO);
      expect(harness.state.checkIns).toHaveLength(1);
      expect(harness.state.checkIns[0]).toMatchObject({
        id: created.id,
        userId: 'user-1',
        weekStart: WEEK_START_ISO,
        level: 'pesado',
        note: 'segunda',
      });
    });

    it('congela semana passada com CHECKIN_FROZEN e recusa semana futura com CHECKIN_NOT_OPEN sem alterar', async () => {
      const prevWeekStart = addDays(WEEK_START, -7);
      const harness = createHarness({
        checkIns: [
          {
            id: 'past-checkin',
            userId: 'user-1',
            weekStart: prevWeekStart.toISOString(),
            level: 'leve',
            note: 'original',
          },
          {
            id: 'current-checkin',
            userId: 'user-1',
            weekStart: WEEK_START_ISO,
            level: 'adequado',
            note: 'atual',
          },
        ],
      });
      const before = harness.state.checkIns.map((row) => ({ ...row }));

      await expectHttpError(
        harness.service.saveCheckIn(
          'user-1',
          prevWeekStart.toISOString(),
          { level: 'pesado', note: 'mudou' },
          NOW,
        ),
        400,
        'CHECKIN_FROZEN',
      );
      await expectHttpError(
        harness.service.saveCheckIn(
          'user-1',
          NEXT_WEEK_START.toISOString(),
          { level: 'pesado', note: 'futuro' },
          NOW,
        ),
        400,
        'CHECKIN_NOT_OPEN',
      );
      await expectHttpError(
        harness.service.saveCheckIn(
          'user-1',
          WEEK_START_ISO,
          { level: 'pesado', note: 'congelada' },
          new Date(NEXT_WEEK_START.getTime()),
        ),
        400,
        'CHECKIN_FROZEN',
      );

      expect(harness.state.checkIns).toEqual(before);
    });

    it('recusa nível inválido, nota acima de 500 caracteres e semana não segunda com INVALID_CHECKIN ou INVALID_WEEK', async () => {
      const harness = createHarness();

      await expectHttpError(
        harness.service.saveCheckIn(
          'user-1',
          WEEK_START_ISO,
          { level: 'extremo' },
          NOW,
        ),
        400,
        'INVALID_CHECKIN',
      );
      await expectHttpError(
        harness.service.saveCheckIn('user-1', WEEK_START_ISO, {}, NOW),
        400,
        'INVALID_CHECKIN',
      );
      await expectHttpError(
        harness.service.saveCheckIn(
          'user-1',
          WEEK_START_ISO,
          { level: 'leve', note: 'a'.repeat(501) },
          NOW,
        ),
        400,
        'INVALID_CHECKIN',
      );
      await expectHttpError(
        harness.service.saveCheckIn(
          'user-1',
          '2026-12-01',
          { level: 'leve' },
          NOW,
        ),
        400,
        'INVALID_WEEK',
      );
      await expectHttpError(
        harness.service.saveCheckIn(
          'user-1',
          'nao-e-data',
          { level: 'leve' },
          NOW,
        ),
        400,
        'INVALID_WEEK',
      );
      expect(harness.state.checkIns).toHaveLength(0);

      const withExisting = createHarness({
        checkIns: [
          {
            id: 'existing-checkin',
            userId: 'user-1',
            weekStart: WEEK_START_ISO,
            level: 'adequado',
            note: 'mantida',
          },
        ],
      });
      const before = withExisting.state.checkIns.map((row) => ({ ...row }));
      await expectHttpError(
        withExisting.service.saveCheckIn(
          'user-1',
          WEEK_START_ISO,
          { level: 'leve', note: 'a'.repeat(501) },
          NOW,
        ),
        400,
        'INVALID_CHECKIN',
      );
      expect(withExisting.state.checkIns).toEqual(before);

      const boundary = await harness.service.saveCheckIn(
        'user-1',
        WEEK_START_ISO,
        {
          level: 'leve',
          note: `  ${'a'.repeat(500)}  `,
        },
        NOW,
      );
      expect(boundary.note).toBe('a'.repeat(500));
    });

    it('lista a semana atual editável e o histórico congelado em ordem decrescente com ou sem Meta/Plano', async () => {
      const prev1 = addDays(WEEK_START, -7);
      const prev2 = addDays(WEEK_START, -14);
      const prev3 = addDays(WEEK_START, -21);
      const checkIns: StoredCheckIn[] = [
        {
          id: 'checkin-current',
          userId: 'user-1',
          weekStart: WEEK_START_ISO,
          level: 'adequado',
          note: 'atual',
        },
        {
          id: 'checkin-prev1',
          userId: 'user-1',
          weekStart: prev1.toISOString(),
          level: 'pesado',
          note: null,
        },
        {
          id: 'checkin-prev2',
          userId: 'user-1',
          weekStart: prev2.toISOString(),
          level: 'leve',
          note: 'leve',
        },
        {
          id: 'checkin-prev3',
          userId: 'user-1',
          weekStart: prev3.toISOString(),
          level: 'muito_pesado',
          note: 'muito',
        },
      ];

      for (const withPlan of [false, true]) {
        const harness = createHarness({
          checkIns,
          ...(withPlan
            ? { goals: [makeGoal()], plans: [planWithMeters(10000)] }
            : {}),
        });
        const view = await harness.service.getCheckIns('user-1', NOW);

        expect(view.current_week_start).toBe(WEEK_START_ISO);
        expect(view.current.editable).toBe(true);
        expect(view.current.check_in).toMatchObject({
          id: 'checkin-current',
          week_start: WEEK_START_ISO,
          level: 'adequado',
          note: 'atual',
          editable: true,
        });
        expect(view.history.map((entry) => entry.id)).toEqual([
          'checkin-prev1',
          'checkin-prev2',
          'checkin-prev3',
        ]);
        expect(view.history.map((entry) => entry.week_start)).toEqual([
          prev1.toISOString(),
          prev2.toISOString(),
          prev3.toISOString(),
        ]);
        expect(view.history.every((entry) => !entry.editable)).toBe(true);
      }

      const empty = createHarness();
      const emptyView = await empty.service.getCheckIns('user-1', NOW);
      expect(emptyView.current).toEqual({ editable: true, check_in: null });
      expect(emptyView.history).toEqual([]);
    });

    it('isola leitura e escrita do Check-in por userId', async () => {
      const prev1 = addDays(WEEK_START, -7);
      const harness = createHarness({
        checkIns: [
          {
            id: 'checkin-user-1',
            userId: 'user-1',
            weekStart: WEEK_START_ISO,
            level: 'leve',
            note: 'user 1',
          },
          {
            id: 'checkin-user-2',
            userId: 'user-2',
            weekStart: WEEK_START_ISO,
            level: 'pesado',
            note: 'user 2',
          },
          {
            id: 'checkin-user-2-prev',
            userId: 'user-2',
            weekStart: prev1.toISOString(),
            level: 'adequado',
            note: 'historico 2',
          },
        ],
      });

      const viewUser1 = await harness.service.getCheckIns('user-1', NOW);
      expect(viewUser1.current.check_in?.id).toBe('checkin-user-1');
      expect(viewUser1.history).toEqual([]);

      const viewUser2 = await harness.service.getCheckIns('user-2', NOW);
      expect(viewUser2.current.check_in?.id).toBe('checkin-user-2');
      expect(viewUser2.history.map((entry) => entry.id)).toEqual([
        'checkin-user-2-prev',
      ]);

      const updated = await harness.service.saveCheckIn(
        'user-2',
        WEEK_START_ISO,
        { level: 'muito_pesado', note: 'atualizado' },
        NOW,
      );
      expect(updated.id).toBe('checkin-user-2');
      expect(harness.state.checkIns).toHaveLength(3);
      expect(
        harness.state.checkIns.find((row) => row.id === 'checkin-user-1'),
      ).toMatchObject({ level: 'leve', note: 'user 1' });
      expect(
        harness.state.checkIns.find((row) => row.id === 'checkin-user-2'),
      ).toMatchObject({ level: 'muito_pesado', note: 'atualizado' });

      const weeklyUser1 = await harness.service.getWeekly(
        'user-1',
        undefined,
        NOW,
      );
      expect(weeklyUser1.check_in?.id).toBe('checkin-user-1');
      expect(weeklyUser1.check_in?.editable).toBe(true);
    });
  });
});
