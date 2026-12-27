import type { Activity } from 'src/activities/entities/activity.entity';
import { buildRecentActivitySummary } from 'src/activities/recent-activity-summary';
import type { BestEffort, Trophy } from 'src/achievements/achievement-rules';
import type { BodyMeasurementsSnapshot } from 'src/body-measurements/body-measurements-context';
import type { Goal } from 'src/goals/entities/goal.entity';
import type { StrengthWorkout } from 'src/strength-workouts/entities/strength-workout.entity';
import type { StrengthWorkoutExercise } from 'src/strength-workouts/entities/strength-workout-exercise.entity';
import type { AthleteProfile } from 'src/training-plans/athlete-profile.service';
import type { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import type { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import {
  buildWeeklyReviewContext,
  buildWeeklyReviewInputHash,
  buildWeeklyReviewMetrics,
  buildWeeklyReviewProposalTargets,
  resolveWeeklyReviewAchievements,
  resolveWeeklyReviewAnchor,
  resolveWeeklyReviewWindow,
  type WeeklyReviewMetrics,
} from './weekly-review-context';

const WEEK_START = new Date(2026, 10, 30); // segunda-feira, 30/11/2026 local
const WEEK_END = new Date(2026, 11, 7);
const AFTER_WEEK = new Date(2026, 11, 8, 9, 0, 0);

function session(overrides: Partial<TrainingSession> = {}): TrainingSession {
  return {
    id: 'session-1',
    planId: 'plan-1',
    day: 'Seg',
    dayOrder: 0,
    type: 'easy',
    plannedDistance: 5000,
    plannedPace: 380,
    completed: false,
    activityId: null,
    actualDistance: null,
    actualPace: null,
    ...overrides,
  } as TrainingSession;
}

function activity(overrides: Partial<Activity> = {}): Activity {
  return {
    id: 'activity-1',
    activityStravaId: 1,
    elapsed_time: 2000,
    moving_time: 1800,
    name: 'Corrida',
    type: 'Run',
    sport_type: 'Run',
    distance: 5000,
    start_date: new Date(2026, 11, 1, 8, 0, 0),
    ...overrides,
  } as Activity;
}

function exercise(
  overrides: Partial<StrengthWorkoutExercise> = {},
): StrengthWorkoutExercise {
  return {
    id: 'exercise-1',
    workoutId: 'workout-1',
    position: 0,
    name: 'Supino',
    sets: 3,
    reps: 10,
    loadKg: 40,
    ...overrides,
  } as StrengthWorkoutExercise;
}

function strengthWorkout(
  overrides: Partial<StrengthWorkout> = {},
): StrengthWorkout {
  return {
    id: 'workout-1',
    userId: 'user-1',
    date: '2026-12-01',
    name: 'Upper 1',
    completed: false,
    exercises: [exercise()],
    ...overrides,
  } as StrengthWorkout;
}

function metrics(
  sessions: TrainingSession[],
  activities: Activity[],
  now: Date = AFTER_WEEK,
  strengthWorkouts: StrengthWorkout[] = [],
): WeeklyReviewMetrics {
  return buildWeeklyReviewMetrics({
    sessions,
    activities,
    weekStart: WEEK_START,
    weekEnd: WEEK_END,
    now,
    strengthWorkouts,
  });
}

const profile = {
  level: 'intermediate',
  hasData: true,
  recentWeeklyKm: 42,
  peakWeeklyKm: 48,
  typicalWeeklyKm: 45,
  longestRunKm: 18,
  runsPerWeek: 4,
} as AthleteProfile;

const goal = {
  id: 'goal-1',
  userId: 'user-1',
  title: 'Meia maratona',
  targetDistance: 21100,
  targetDate: '2026-12-20',
  discipline: 'Corrida de rua',
  currentProgress: 0,
  status: 'active',
  daysPerWeek: 4,
  threeKmTime: 0,
} as Goal;

const plan = {
  id: 'plan-1',
  userId: 'user-1',
  weekStart: WEEK_START.toISOString(),
  focus: 'Base',
  coachNotes: 'Semana de base',
} as TrainingPlan;

function bodySnapshot(count = 20): BodyMeasurementsSnapshot {
  const latestDate = new Date(2026, 11, 20);
  const history = Array.from({ length: count }, (_, index) => {
    const date = new Date(latestDate.getTime());
    date.setDate(date.getDate() - index);
    return {
      date: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
      weightKg: 80 - index * 0.1,
      heightCm: index === 0 ? 175 : null,
      waistCm: null,
      hipCm: null,
      armCm: null,
      thighCm: null,
    };
  });
  return {
    current: {
      weightKg: { value: history[0].weightKg, date: history[0].date },
      heightCm: { value: 175, date: history[0].date },
      waistCm: null,
      hipCm: null,
      armCm: null,
      thighCm: null,
    },
    history,
  };
}

function hashBase() {
  return {
    weekStart: WEEK_START,
    weekEnd: WEEK_END,
    plan,
    sessions: [],
    activities: [],
    goal,
    profile,
    achievements: [],
  };
}

describe('weekly-review-context', () => {
  it('calcula volume, longão, qualidade e pace na janela da semana', () => {
    const sessions = [
      session({
        id: 'long',
        type: 'long_run',
        dayOrder: 2,
        plannedDistance: 18000,
        plannedPace: 360,
        completed: true,
        activityId: 'activity-long',
        actualDistance: 18400,
        actualPace: 365,
      }),
      session({
        id: 'interval',
        type: 'interval',
        dayOrder: 1,
        plannedDistance: 8000,
        plannedPace: 300,
        completed: true,
        activityId: 'activity-interval',
        actualDistance: 7000,
        actualPace: 330,
      }),
      session({
        id: 'tempo',
        type: 'tempo',
        dayOrder: 3,
        plannedDistance: 10000,
        plannedPace: 320,
        completed: true,
        activityId: 'activity-tempo',
        actualDistance: 5000,
        actualPace: 420,
      }),
      session({
        id: 'fartlek',
        type: 'fartlek',
        dayOrder: 4,
        plannedDistance: 6000,
        plannedPace: 330,
        completed: false,
      }),
      session({
        id: 'easy',
        type: 'easy',
        dayOrder: 5,
        plannedDistance: 5000,
        plannedPace: 380,
        completed: true,
      }),
      session({
        id: 'rest',
        type: 'rest',
        dayOrder: 6,
        plannedDistance: 0,
        plannedPace: 0,
      }),
    ];

    const activities = [
      activity({
        id: 'activity-long',
        distance: 18400,
        moving_time: 6716,
        start_date: new Date(2026, 11, 2, 7, 0, 0),
      }),
      activity({
        id: 'activity-interval',
        distance: 7000,
        moving_time: 2310,
        start_date: new Date(2026, 11, 1, 7, 0, 0),
      }),
      activity({
        id: 'activity-tempo',
        distance: 5000,
        moving_time: 2100,
        start_date: new Date(2026, 11, 3, 7, 0, 0),
      }),
      activity({
        id: 'activity-extra',
        distance: 3000,
        moving_time: 1050,
        start_date: new Date(2026, 11, 4, 7, 0, 0),
      }),
    ];

    const result = metrics(sessions, activities);

    expect(result.plannedKm).toBe(47000);
    expect(result.actualKm).toBe(33400);
    expect(result.plannedSessions).toBe(5);
    expect(result.completedSessions).toBe(4);
    expect(result.longRun).toEqual({
      plannedKm: 18000,
      actualKm: 18400,
      status: 'done',
    });
    expect(result.quality).toEqual({
      planned: 3,
      completed: 1,
      missed: 1,
      swapped: 1,
    });
    expect(result.pace?.planned).toBeCloseTo(335.56, 1);
    expect(result.pace?.actual).toBeCloseTo(365.99, 1);
    expect(result.extraActivities).toBe(1);
    expect(result.noRuns).toBe(false);
    expect(result.noRunSessions).toBe(false);
  });

  it('conta a Sessão de benchmark como qualidade nas métricas', () => {
    const sessions = [
      session({
        id: 'benchmark',
        type: 'benchmark',
        plannedDistance: 6500,
        plannedPace: 340,
        completed: true,
        activityId: 'activity-bench',
        actualDistance: 6600,
        actualPace: 345,
      }),
      session({
        id: 'easy',
        plannedDistance: 5000,
        plannedPace: 380,
      }),
    ];
    const activities = [activity({ id: 'activity-bench', distance: 6600 })];

    const result = metrics(sessions, activities);

    expect(result.quality).toEqual({
      planned: 1,
      completed: 1,
      missed: 0,
      swapped: 0,
    });
  });

  it('separa atividades extras e ignora descanso', () => {
    const sessions = [
      session({
        id: 'rest',
        type: 'rest',
        plannedDistance: 0,
        plannedPace: 0,
      }),
      session({
        id: 'easy',
        completed: true,
        activityId: 'activity-easy',
        actualDistance: 5200,
        actualPace: 375,
      }),
      session({
        id: 'interval',
        type: 'interval',
        plannedDistance: 8000,
        completed: false,
      }),
    ];

    const activities = [
      activity({ id: 'activity-easy', distance: 5200 }),
      activity({ id: 'activity-extra', distance: 4000 }),
    ];

    const result = metrics(sessions, activities, new Date(2026, 11, 2, 12, 0));

    expect(result.plannedKm).toBe(13000);
    expect(result.plannedSessions).toBe(2);
    expect(result.actualKm).toBe(9200);
    expect(result.extraActivities).toBe(1);
    expect(result.quality).toEqual({
      planned: 1,
      completed: 0,
      missed: 0,
      swapped: 0,
    });
    expect(result.pace).toEqual({ planned: 380, actual: 375 });
  });

  it('mantém pendente o que ainda não foi concluído na semana aberta', () => {
    const sessions = [
      session({
        id: 'long',
        type: 'long_run',
        plannedDistance: 14000,
        plannedPace: 370,
        completed: false,
      }),
      session({
        id: 'tempo',
        type: 'tempo',
        plannedDistance: 9000,
        plannedPace: 320,
        completed: false,
      }),
    ];

    const result = metrics(sessions, [], new Date(2026, 11, 2, 12, 0));

    expect(result.longRun).toEqual({
      plannedKm: 14000,
      actualKm: 0,
      status: 'pending',
    });
    expect(result.quality).toEqual({
      planned: 1,
      completed: 0,
      missed: 0,
      swapped: 0,
    });
    expect(result.noRuns).toBe(true);
  });

  it('sinaliza semana sem corrida e plano sem sessão de corrida', () => {
    const result = metrics(
      [
        session({
          id: 'rest',
          type: 'rest',
          plannedDistance: 0,
          plannedPace: 0,
        }),
      ],
      [],
    );

    expect(result.noRuns).toBe(true);
    expect(result.noRunSessions).toBe(true);
    expect(result.plannedKm).toBe(0);
    expect(result.actualKm).toBe(0);
    expect(result.extraActivities).toBe(0);
  });

  it('cita a conquista da semana e ignora a antiga', () => {
    const trophies: Trophy[] = [
      {
        id: 'century',
        name: 'Centenário',
        description: 'Acumule 100 km de corrida',
        icon: 'trophy',
        category: 'distance',
        earned: true,
        earnedDate: '2026-12-03T10:00:00.000Z',
        progress: null,
      },
      {
        id: 'marathoner',
        name: 'Maratonista',
        description: 'Complete uma maratona',
        icon: 'medal',
        category: 'distance',
        earned: true,
        earnedDate: '2026-10-03T10:00:00.000Z',
        progress: null,
      },
    ];
    const bestEfforts: BestEffort[] = [
      {
        distanceKm: 10,
        timeSeconds: 2700,
        paceSecondsPerKm: 270,
        activityId: 'activity-1',
        activityName: '10 km forte',
        achievedAt: '2026-12-02T10:00:00.000Z',
      },
      {
        distanceKm: 5,
        timeSeconds: 1500,
        paceSecondsPerKm: 300,
        activityId: 'activity-2',
        activityName: '5 km antigo',
        achievedAt: '2026-11-01T10:00:00.000Z',
      },
    ];

    const result = resolveWeeklyReviewAchievements(
      { trophies, bestEfforts },
      { weekStart: WEEK_START, weekEnd: WEEK_END },
    );

    expect(result).toEqual([
      expect.objectContaining({
        kind: 'best_effort',
        name: 'Melhor esforço de 10 km',
      }),
      expect.objectContaining({ kind: 'trophy', name: 'Centenário' }),
    ]);
  });

  it('gera o mesmo hash para a mesma entrada em ordem diferente', () => {
    const sessions = [
      session({ id: 'session-a', activityId: 'activity-a' }),
      session({ id: 'session-b', type: 'long_run' }),
    ];
    const activities = [
      activity({ id: 'activity-a' }),
      activity({ id: 'activity-b', distance: 7000 }),
    ];

    const base = {
      weekStart: WEEK_START,
      weekEnd: WEEK_END,
      plan,
      sessions,
      activities,
      goal,
      profile,
      achievements: [],
    };

    const first = buildWeeklyReviewInputHash(base);
    const second = buildWeeklyReviewInputHash({
      ...base,
      sessions: [...sessions].reverse(),
      activities: [...activities].reverse(),
    });

    expect(first).toBe(second);

    const changed = buildWeeklyReviewInputHash({
      ...base,
      activities: [
        activity({ id: 'activity-a', distance: 5100 }),
        activity({ id: 'activity-b', distance: 7000 }),
      ],
    });

    expect(changed).not.toBe(first);
  });

  it('muda o hash com sessão, meta, perfil ou semana seguinte', () => {
    const nextWeeks = [
      {
        weekStart: new Date(2026, 11, 7).toISOString(),
        sessions: [
          session({
            id: 'next-session',
            planId: 'plan-2',
            type: 'long_run',
            plannedDistance: 12000,
          }),
        ],
      },
    ];
    const base = {
      weekStart: WEEK_START,
      weekEnd: WEEK_END,
      plan,
      sessions: [session({ id: 'session-a' })],
      activities: [activity({ id: 'activity-a' })],
      goal,
      profile,
      achievements: [],
      nextWeeks,
    };

    const baseHash = buildWeeklyReviewInputHash(base);

    expect(
      buildWeeklyReviewInputHash({
        ...base,
        sessions: [session({ id: 'session-a', plannedDistance: 6000 })],
      }),
    ).not.toBe(baseHash);

    expect(
      buildWeeklyReviewInputHash({
        ...base,
        sessions: [
          session({
            id: 'session-a',
            activityId: 'activity-a',
            actualDistance: 5000,
            actualPace: 380,
          }),
        ],
      }),
    ).not.toBe(baseHash);

    expect(
      buildWeeklyReviewInputHash({
        ...base,
        plan: { ...plan, coachNotes: 'Semana editada' },
      }),
    ).not.toBe(baseHash);

    expect(
      buildWeeklyReviewInputHash({
        ...base,
        goal: { ...goal, targetDistance: 42100 },
      }),
    ).not.toBe(baseHash);

    expect(
      buildWeeklyReviewInputHash({
        ...base,
        profile: { ...profile, recentWeeklyKm: 50 },
      }),
    ).not.toBe(baseHash);

    expect(
      buildWeeklyReviewInputHash({
        ...base,
        nextWeeks: [
          {
            ...nextWeeks[0],
            sessions: [{ ...nextWeeks[0].sessions[0], plannedDistance: 14000 }],
          },
        ],
      }),
    ).not.toBe(baseHash);
  });

  it('inclui o resumo rico no contexto e no hash do Balanço', () => {
    const recentActivitySummary = buildRecentActivitySummary({
      activities: [activity()],
      profile,
      now: AFTER_WEEK,
    });

    const context = JSON.parse(
      buildWeeklyReviewContext({
        weekStart: WEEK_START,
        weekEnd: WEEK_END,
        now: AFTER_WEEK,
        plan,
        sessions: [],
        activities: [],
        metrics: metrics([], []),
        profile,
        achievements: [],
        recentActivitySummary,
      }),
    ) as { resumoRicoDeCorridasRecentes: unknown };

    expect(context.resumoRicoDeCorridasRecentes).toEqual(recentActivitySummary);

    const base = {
      weekStart: WEEK_START,
      weekEnd: WEEK_END,
      plan,
      sessions: [],
      activities: [],
      goal,
      profile,
      achievements: [],
    };
    const withSummary = buildWeeklyReviewInputHash({
      ...base,
      recentActivitySummary,
    });
    expect(withSummary).not.toBe(
      buildWeeklyReviewInputHash({
        ...base,
        recentActivitySummary: null,
      }),
    );
  });

  it('muda o hash do Balanço quando o resumo rico muda', () => {
    const base = {
      weekStart: WEEK_START,
      weekEnd: WEEK_END,
      plan,
      sessions: [],
      activities: [],
      goal,
      profile,
      achievements: [],
    };
    const first = buildRecentActivitySummary({
      activities: [activity()],
      profile,
      now: AFTER_WEEK,
    });
    const second = buildRecentActivitySummary({
      activities: [activity({ name: 'Corrida alterada', suffer_score: 120 })],
      profile,
      now: AFTER_WEEK,
    });

    expect(
      buildWeeklyReviewInputHash({
        ...base,
        recentActivitySummary: first,
      }),
    ).not.toBe(
      buildWeeklyReviewInputHash({
        ...base,
        recentActivitySummary: second,
      }),
    );
  });

  it('inclui Medidas corporais no contexto e no hash do Balanço', () => {
    const snapshot = bodySnapshot(21);
    const context = JSON.parse(
      buildWeeklyReviewContext({
        weekStart: WEEK_START,
        weekEnd: WEEK_END,
        now: AFTER_WEEK,
        plan,
        sessions: [],
        activities: [],
        metrics: metrics([], []),
        profile,
        achievements: [],
        bodyMeasurements: snapshot,
      }),
    ) as {
      medidasCorporais: BodyMeasurementsSnapshot | null;
    };

    expect(context.medidasCorporais?.current).toEqual(snapshot.current);
    expect(context.medidasCorporais?.history).toHaveLength(20);
    expect(context.medidasCorporais?.history[0].date).toBe('2026-12-20');
    expect(context.medidasCorporais?.history[19].date).toBe('2026-12-01');

    const withoutMeasurements = JSON.parse(
      buildWeeklyReviewContext({
        weekStart: WEEK_START,
        weekEnd: WEEK_END,
        now: AFTER_WEEK,
        plan,
        sessions: [],
        activities: [],
        metrics: metrics([], []),
        profile,
        achievements: [],
      }),
    ) as { medidasCorporais: BodyMeasurementsSnapshot | null };
    expect(withoutMeasurements.medidasCorporais).toBeNull();

    const base = hashBase();
    expect(
      buildWeeklyReviewInputHash({ ...base, bodyMeasurements: snapshot }),
    ).not.toBe(buildWeeklyReviewInputHash({ ...base, bodyMeasurements: null }));
  });

  it('mantém o hash estável para o mesmo snapshot e sensível a current e aos últimos 20, ignorando registro fora dos 20', () => {
    const snapshot = bodySnapshot(20);
    const base = hashBase();
    const original = buildWeeklyReviewInputHash({
      ...base,
      bodyMeasurements: snapshot,
    });

    expect(
      buildWeeklyReviewInputHash({
        ...base,
        bodyMeasurements: {
          ...snapshot,
          history: [...snapshot.history].reverse(),
        },
      }),
    ).toBe(original);

    expect(
      buildWeeklyReviewInputHash({
        ...base,
        bodyMeasurements: {
          ...snapshot,
          current: {
            ...snapshot.current,
            weightKg: { value: 81, date: '2026-12-20' },
          },
        },
      }),
    ).not.toBe(original);

    expect(
      buildWeeklyReviewInputHash({
        ...base,
        bodyMeasurements: {
          ...snapshot,
          history: snapshot.history.map((row, index) =>
            index === 20 - 1 ? { ...row, weightKg: 70 } : row,
          ),
        },
      }),
    ).not.toBe(original);

    const olderRecord = {
      date: '2026-11-30',
      weightKg: 95,
      heightCm: 160,
      waistCm: 95,
      hipCm: 95,
      armCm: 40,
      thighCm: 65,
    };
    expect(
      buildWeeklyReviewInputHash({
        ...base,
        bodyMeasurements: {
          ...snapshot,
          history: [...snapshot.history, olderRecord],
        },
      }),
    ).toBe(original);
  });

  it('preserva o hash existente sem snapshot', () => {
    const base = hashBase();

    const expected =
      'e482abd70eb7370f6bfe146737ccf252b964ff465bff89276946d24f79386542';
    expect(buildWeeklyReviewInputHash(base)).toBe(expected);
    expect(
      buildWeeklyReviewInputHash({ ...base, bodyMeasurements: null }),
    ).toBe(expected);
    expect(
      buildWeeklyReviewInputHash({ ...base, bodyMeasurements: undefined }),
    ).toBe(expected);
  });

  it('numera só as sessões futuras das três semanas seguintes, com descanso para ativação e treino para desativação', () => {
    const now = new Date(2026, 11, 9, 12, 0, 0); // quarta-feira, 09/12/2026
    const nextWeeks = [
      {
        weekStart: new Date(2026, 11, 7).toISOString(),
        sessions: [
          session({ id: 'mon-past', day: 'Seg', dayOrder: 0 }),
          session({ id: 'tue-past', day: 'Ter', dayOrder: 1 }),
          session({ id: 'wed', day: 'Qua', dayOrder: 2 }),
          session({
            id: 'fri-rest',
            day: 'Sex',
            dayOrder: 4,
            type: 'rest',
            plannedDistance: 0,
            plannedPace: 0,
          }),
        ],
      },
      {
        weekStart: new Date(2026, 11, 14).toISOString(),
        sessions: [
          session({
            id: 'next-tue-rest',
            day: 'Ter',
            dayOrder: 1,
            type: 'rest',
            plannedDistance: 0,
            plannedPace: 0,
          }),
          session({
            id: 'next-qua-long',
            day: 'Qua',
            dayOrder: 2,
            type: 'long_run',
            plannedDistance: 18000,
            plannedPace: 360,
          }),
        ],
      },
    ];

    const targets = buildWeeklyReviewProposalTargets(nextWeeks, now);

    expect(targets.targets.map((target) => target.sessionId)).toEqual([
      'wed',
      'fri-rest',
      'next-tue-rest',
      'next-qua-long',
    ]);
    expect(targets.byNumber.get(1)).toBe('wed');
    expect(targets.bySessionId.get('fri-rest')?.weekStart).toBe(
      nextWeeks[0].weekStart,
    );
    expect(targets.bySessionId.has('mon-past')).toBe(false);
    expect(targets.bySessionId.has('tue-past')).toBe(false);

    const context = JSON.parse(
      buildWeeklyReviewContext({
        weekStart: WEEK_START,
        weekEnd: WEEK_END,
        now,
        plan,
        sessions: [],
        activities: [],
        metrics: metrics([], []),
        profile,
        achievements: [],
        proposalTargets: targets,
      }),
    ) as { proximasSemanas: unknown };

    expect(context.proximasSemanas).toEqual([
      {
        inicio: '2026-12-07',
        sessoes: [
          {
            numero: 1,
            dia: 'Qua',
            tipo: 'easy',
            kmPlanejados: 5,
            pacePlanejado: '6:20',
          },
          {
            numero: 2,
            dia: 'Sex',
            tipo: 'rest',
            kmPlanejados: 0,
            pacePlanejado: null,
          },
        ],
      },
      {
        inicio: '2026-12-14',
        sessoes: [
          {
            numero: 3,
            dia: 'Ter',
            tipo: 'rest',
            kmPlanejados: 0,
            pacePlanejado: null,
          },
          {
            numero: 4,
            dia: 'Qua',
            tipo: 'long_run',
            kmPlanejados: 18,
            pacePlanejado: '6:00',
          },
        ],
      },
    ]);
  });

  it('resolve a âncora com precedência da prova e a janela de segunda-feira', () => {
    const window = resolveWeeklyReviewWindow('2026-11-30');

    expect(window?.weekStart.getDay()).toBe(1);
    expect(window?.weekEnd.getTime()).toBe(new Date(2026, 11, 7).getTime());

    expect(
      resolveWeeklyReviewAnchor([
        session({ id: 'long', type: 'long_run', completed: true }),
        session({ id: 'race', type: 'race', completed: false }),
      ]),
    ).toEqual({ type: 'race', completed: false });

    expect(resolveWeeklyReviewAnchor([session({ type: 'easy' })])).toEqual({
      type: null,
      completed: false,
    });

    expect(resolveWeeklyReviewWindow('2026-11-29')).toBeNull();
    expect(resolveWeeklyReviewWindow('2026-13-01')).toBeNull();
  });

  it('soma Treinos de força da semana em plannedSessions e completedSessions sem contar descanso nem mudar as métricas de corrida', () => {
    const sessions = [
      session({
        id: 'rest',
        type: 'rest',
        dayOrder: 6,
        plannedDistance: 0,
        plannedPace: 0,
      }),
      session({
        id: 'long',
        type: 'long_run',
        dayOrder: 2,
        plannedDistance: 18000,
        plannedPace: 360,
        completed: true,
        activityId: 'activity-long',
        actualDistance: 18400,
        actualPace: 365,
      }),
      session({
        id: 'easy',
        dayOrder: 4,
        plannedDistance: 5000,
        plannedPace: 380,
        completed: false,
      }),
    ];
    const activities = [
      activity({
        id: 'activity-long',
        distance: 18400,
        moving_time: 6716,
        start_date: new Date(2026, 11, 2, 7, 0, 0),
      }),
      activity({
        id: 'activity-extra',
        distance: 3000,
        moving_time: 1050,
        start_date: new Date(2026, 11, 4, 7, 0, 0),
      }),
    ];
    const strengthWorkouts = [
      strengthWorkout({
        id: 'workout-monday',
        date: '2026-11-30',
        completed: true,
      }),
      strengthWorkout({
        id: 'workout-sunday',
        date: '2026-12-06',
        completed: false,
      }),
      strengthWorkout({
        id: 'workout-before',
        date: '2026-11-29',
        completed: true,
      }),
      strengthWorkout({
        id: 'workout-next-monday',
        date: '2026-12-07',
        completed: true,
      }),
      strengthWorkout({
        id: 'workout-after',
        date: '2026-12-10',
        completed: true,
      }),
    ];

    const withoutStrength = metrics(sessions, activities);
    const result = metrics(sessions, activities, AFTER_WEEK, strengthWorkouts);

    expect(withoutStrength.plannedSessions).toBe(2);
    expect(withoutStrength.completedSessions).toBe(1);
    expect(result.plannedSessions).toBe(4);
    expect(result.completedSessions).toBe(2);
    expect(result.plannedKm).toBe(withoutStrength.plannedKm);
    expect(result.actualKm).toBe(withoutStrength.actualKm);
    expect(result.longRun).toEqual(withoutStrength.longRun);
    expect(result.quality).toEqual(withoutStrength.quality);
    expect(result.pace).toEqual(withoutStrength.pace);
    expect(result.extraActivities).toBe(withoutStrength.extraActivities);
    expect(result.noRuns).toBe(withoutStrength.noRuns);
    expect(result.noRunSessions).toBe(false);

    const restOnly = metrics(
      [
        session({
          id: 'rest-only',
          type: 'rest',
          plannedDistance: 0,
          plannedPace: 0,
        }),
      ],
      [],
      AFTER_WEEK,
      [strengthWorkout({ date: '2026-12-01', completed: true })],
    );
    expect(restOnly.plannedSessions).toBe(1);
    expect(restOnly.completedSessions).toBe(1);
    expect(restOnly.noRunSessions).toBe(true);
    expect(restOnly.plannedKm).toBe(0);
  });

  it('inclui treinosDeForca no contexto JSON com data, nome, concluido e exercícios', () => {
    const strengthWorkouts = [
      strengthWorkout({
        id: 'workout-wed',
        date: '2026-12-02',
        name: 'Lower',
        completed: true,
        exercises: [
          exercise({
            id: 'ex-2',
            position: 1,
            name: 'Agachamento',
            sets: 4,
            reps: 8,
            loadKg: 60,
          }),
          exercise({
            id: 'ex-1',
            position: 0,
            name: 'Leg press',
            sets: 3,
            reps: 12,
            loadKg: 80,
          }),
        ],
      }),
      strengthWorkout({
        id: 'workout-mon',
        date: '2026-11-30',
        name: 'Upper 1',
        completed: false,
        exercises: [
          exercise({ name: 'Supino', sets: 3, reps: 10, loadKg: 40 }),
        ],
      }),
      strengthWorkout({ id: 'workout-out', date: '2026-12-07', name: 'Fora' }),
    ];

    const context = JSON.parse(
      buildWeeklyReviewContext({
        weekStart: WEEK_START,
        weekEnd: WEEK_END,
        now: AFTER_WEEK,
        plan,
        sessions: [],
        activities: [],
        metrics: metrics([], []),
        profile,
        achievements: [],
        strengthWorkouts,
      }),
    ) as { treinosDeForca: unknown };

    expect(context.treinosDeForca).toEqual([
      {
        data: '2026-11-30',
        nome: 'Upper 1',
        concluido: false,
        exercicios: [
          { nome: 'Supino', series: 3, repeticoes: 10, cargaKg: 40 },
        ],
      },
      {
        data: '2026-12-02',
        nome: 'Lower',
        concluido: true,
        exercicios: [
          { nome: 'Leg press', series: 3, repeticoes: 12, cargaKg: 80 },
          { nome: 'Agachamento', series: 4, repeticoes: 8, cargaKg: 60 },
        ],
      },
    ]);

    const empty = JSON.parse(
      buildWeeklyReviewContext({
        weekStart: WEEK_START,
        weekEnd: WEEK_END,
        now: AFTER_WEEK,
        plan,
        sessions: [],
        activities: [],
        metrics: metrics([], []),
        profile,
        achievements: [],
      }),
    ) as { treinosDeForca: unknown };
    expect(empty.treinosDeForca).toEqual([]);
  });

  it('muda o hash do Balanço ao incluir, editar, concluir ou excluir um Treino de força', () => {
    const base = {
      weekStart: WEEK_START,
      weekEnd: WEEK_END,
      plan,
      sessions: [],
      activities: [],
      goal,
      profile,
      achievements: [],
    };
    const workout = strengthWorkout({
      id: 'workout-1',
      date: '2026-12-01',
      name: 'Upper 1',
      completed: false,
      exercises: [
        exercise({
          id: 'ex-1',
          position: 0,
          name: 'Supino',
          sets: 3,
          reps: 10,
          loadKg: 40,
        }),
        exercise({
          id: 'ex-2',
          position: 1,
          name: 'Remada',
          sets: 4,
          reps: 8,
          loadKg: 30,
        }),
      ],
    });

    const withoutWorkouts = buildWeeklyReviewInputHash(base);
    const withWorkout = buildWeeklyReviewInputHash({
      ...base,
      strengthWorkouts: [workout],
    });
    expect(withWorkout).not.toBe(withoutWorkouts);
    expect(buildWeeklyReviewInputHash({ ...base, strengthWorkouts: [] })).toBe(
      withoutWorkouts,
    );

    // Ordem de entrada não muda o hash.
    expect(
      buildWeeklyReviewInputHash({
        ...base,
        strengthWorkouts: [
          workout,
          strengthWorkout({ id: 'workout-2', date: '2026-12-03' }),
        ],
      }),
    ).toBe(
      buildWeeklyReviewInputHash({
        ...base,
        strengthWorkouts: [
          strengthWorkout({ id: 'workout-2', date: '2026-12-03' }),
          workout,
        ],
      }),
    );

    expect(
      buildWeeklyReviewInputHash({
        ...base,
        strengthWorkouts: [{ ...workout, name: 'Upper 2' }],
      }),
    ).not.toBe(withWorkout);

    expect(
      buildWeeklyReviewInputHash({
        ...base,
        strengthWorkouts: [
          {
            ...workout,
            exercises: [
              exercise({
                id: 'ex-1',
                position: 0,
                name: 'Supino',
                sets: 3,
                reps: 10,
                loadKg: 45,
              }),
              workout.exercises![1],
            ],
          },
        ],
      }),
    ).not.toBe(withWorkout);

    expect(
      buildWeeklyReviewInputHash({
        ...base,
        strengthWorkouts: [
          {
            ...workout,
            exercises: [
              exercise({ ...workout.exercises![0], position: 1 }),
              exercise({ ...workout.exercises![1], position: 0 }),
            ],
          },
        ],
      }),
    ).not.toBe(withWorkout);

    expect(
      buildWeeklyReviewInputHash({
        ...base,
        strengthWorkouts: [{ ...workout, completed: true }],
      }),
    ).not.toBe(withWorkout);

    expect(
      buildWeeklyReviewInputHash({
        ...base,
        strengthWorkouts: [
          { ...workout, completed: true },
          strengthWorkout({ id: 'workout-2', date: '2026-12-03' }),
        ],
      }),
    ).not.toBe(
      buildWeeklyReviewInputHash({
        ...base,
        strengthWorkouts: [
          workout,
          strengthWorkout({ id: 'workout-2', date: '2026-12-03' }),
        ],
      }),
    );
  });
});
