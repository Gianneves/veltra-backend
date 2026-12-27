import { BadRequestException } from '@nestjs/common';
import { Not } from 'typeorm';
import { TrainingPlansService } from './training-plans.service';
import { qualityMainScale, resolvePhase } from './workout-library';
import {
  calculateVdot,
  fallbackPacesForLevel,
  resolveThreeKmEquivalent,
} from './recent-evidence';
import { countQualitySessions } from './training-session-state';
import { TRAINING_SESSION_TYPES } from './dto/update-training-session.dto';
import { TrainingPattern, emptyTrainingPattern } from './training-pattern';
import { Goal } from 'src/goals/entities/goal.entity';
import type { Activity } from 'src/activities/entities/activity.entity';
import type { AthleteProfile } from './athlete-profile.service';
import { TrainingPlan } from './entities/training-plan.entity';
import { TrainingSession } from './entities/training-session.entity';
import { PlanCalibration } from './entities/plan-calibration.entity';
import { resolvePlanPaces } from './recent-evidence';
import { WeeklyReview } from 'src/weekly-reviews/entities/weekly-review.entity';
import type { PlanReview } from 'src/ai/ai.service';
import { AiProviderStateService } from 'src/ai/ai-provider-state.service';

let planCounter = 0;
let sessionCounter = 0;

const START = new Date('2026-09-14T12:00:00.000Z');
const GOAL_END = '2026-12-06T15:00:00.000Z';

function makeGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    id: 'goal-1',
    userId: 'user-1',
    title: 'Meta de teste',
    targetDistance: 10000,
    targetDate: GOAL_END,
    discipline: 'Corrida de rua',
    currentProgress: 0,
    status: 'active',
    runDays: ['Seg', 'Ter', 'Qui', 'Sex', 'Sáb'],
    longRunDay: 'Sáb',
    daysPerWeek: 5,
    threeKmTime: 1200,
    benchmarkDate: null,
    benchmarkBeforePlan: false,
    longestRunDistance: 10000,
    longestRunTime: 3600,
    milestones: [],
    ...overrides,
  } as Goal;
}

function matchesFindValue(actual: unknown, expected: unknown): boolean {
  if (
    expected &&
    typeof expected === 'object' &&
    '_type' in (expected as Record<string, unknown>)
  ) {
    const operator = expected as { type: string; value?: unknown };
    if (operator.type === 'isNull')
      return actual === null || actual === undefined;
    if (operator.type === 'not') return actual !== operator.value;
  }
  return actual === expected;
}

function matchesWhere<T>(
  item: T,
  where: Partial<Record<keyof T, unknown>>,
): boolean {
  return Object.entries(where).every(([key, value]) =>
    matchesFindValue(item[key as keyof T], value),
  );
}

function makeProfile(overrides: Partial<AthleteProfile> = {}): AthleteProfile {
  const hasData = overrides.hasData ?? true;
  const recentWeeklyKm = overrides.recentWeeklyKm ?? (hasData ? 40 : 0);
  const peakWeeklyKm = overrides.peakWeeklyKm ?? (hasData ? 45 : 0);
  const longestRunKm = overrides.longestRunKm ?? (hasData ? 16 : 0);
  const recentForm = overrides.recentForm ?? {
    windowStart: '2026-08-23T03:00:00.000Z',
    windowEnd: '2026-09-13T03:00:00.000Z',
    weeks: 3,
    hasData,
    runs: hasData ? 9 : 0,
    weeklyKm: recentWeeklyKm,
    peakWeeklyKm,
    runsPerWeek: overrides.runsPerWeek ?? (hasData ? 4 : 0),
    longestKm: longestRunKm,
  };

  return {
    level: 'intermediate',
    hasData,
    recentWeeklyKm,
    peakWeeklyKm,
    typicalWeeklyKm: 45,
    longestRunKm,
    longestRunPace: 370,
    bestShortPace: 334,
    bestMediumPace: 348,
    bestLongPace: 365,
    runsPerWeek: 4,
    pattern: emptyTrainingPattern(),
    recentBestEfforts: hasData
      ? [
          {
            distanceKm: 3,
            timeSeconds: 1020,
            paceSecondsPerKm: 340,
            source: 'laps',
            achievedAt: '2026-09-08T12:00:00.000Z',
          },
          {
            distanceKm: 5,
            timeSeconds: 1700,
            paceSecondsPerKm: 340,
            source: 'laps',
            achievedAt: '2026-09-08T12:00:00.000Z',
          },
          {
            distanceKm: 10,
            timeSeconds: 3500,
            paceSecondsPerKm: 350,
            source: 'laps',
            achievedAt: '2026-09-01T12:00:00.000Z',
          },
        ]
      : [],
    recentLongest90dKm: longestRunKm,
    referenceLongestKm: longestRunKm,
    recentForm,
    ...overrides,
    recentForm,
    recentBestEfforts:
      overrides.recentBestEfforts ??
      (overrides.hasData === false
        ? []
        : hasData
          ? [
              {
                distanceKm: 3,
                timeSeconds: 1020,
                paceSecondsPerKm: 340,
                source: 'laps',
                achievedAt: '2026-09-08T12:00:00.000Z',
              },
              {
                distanceKm: 5,
                timeSeconds: 1700,
                paceSecondsPerKm: 340,
                source: 'laps',
                achievedAt: '2026-09-08T12:00:00.000Z',
              },
              {
                distanceKm: 10,
                timeSeconds: 3500,
                paceSecondsPerKm: 350,
                source: 'laps',
                achievedAt: '2026-09-01T12:00:00.000Z',
              },
            ]
          : []),
    recentLongest90dKm: overrides.recentLongest90dKm ?? longestRunKm,
    referenceLongestKm: overrides.referenceLongestKm ?? longestRunKm,
  };
}

function makePattern(
  overrides: Partial<TrainingPattern> = {},
): TrainingPattern {
  return {
    hasData: true,
    confidence: 'high',
    sampleSize: 40,
    weeksAnalyzed: 12,
    runsPerWeek: 4,
    qualityPerWeek: 2,
    weekdayRate: {
      Dom: 0.9,
      Seg: 0,
      Ter: 0.9,
      Qua: 0.1,
      Qui: 0.9,
      Sex: 0.8,
      Sáb: 0.2,
    },
    preferredRunDays: ['Dom', 'Ter', 'Qui', 'Sex'],
    preferredLongRunDay: 'Dom',
    qualityDayRate: { Ter: 0.5, Qui: 0.5 },
    preferredQualityDays: ['Ter', 'Qui'],
    typeMix: {
      interval: 0.35,
      tempo: 0.2,
      fartlek: 0.1,
      easy: 0.25,
      long: 0.1,
    },
    typicalQuality: {
      interval: {
        count: 12,
        km: 9.5,
        pace: 345,
        repPace: 320,
        reps: ['800m'],
        repSets: [{ count: 5, size: '800m', sizeKm: 0.8 }],
      },
      tempo: {
        count: 6,
        km: 10,
        pace: 355,
        repPace: 340,
        reps: [],
        repSets: [],
      },
    },
    easyPace: 385,
    longRun: { km: 17, pace: 380 },
    ...overrides,
  };
}

function fakeRedis() {
  let now = Date.now();
  const entries = new Map<string, { value: string; expiresAt: number }>();

  function live(key: string) {
    const entry = entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= now) {
      entries.delete(key);
      return null;
    }
    return entry;
  }

  return {
    set: jest.fn((key: string, value: string, ttlSeconds?: number) => {
      entries.set(key, {
        value,
        expiresAt:
          ttlSeconds === undefined ? Infinity : now + ttlSeconds * 1000,
      });
      return Promise.resolve();
    }),
    get: jest.fn((key: string) => Promise.resolve(live(key)?.value ?? null)),
    del: jest.fn((key: string) => {
      entries.delete(key);
      return Promise.resolve();
    }),
    setNx: jest.fn((key: string, value: string, ttlSeconds: number) => {
      if (live(key)) return Promise.resolve(false);
      entries.set(key, { value, expiresAt: now + ttlSeconds * 1000 });
      return Promise.resolve(true);
    }),
    advance(ms: number) {
      now += ms;
    },
    ttlMs(key: string) {
      const entry = live(key);
      return entry ? entry.expiresAt - now : 0;
    },
  };
}

function createMocks(profile: AthleteProfile) {
  planCounter = 0;
  sessionCounter = 0;

  const planRepository = {
    create: jest.fn((data: Partial<TrainingPlan>) => ({
      ...data,
      id: `plan-${++planCounter}`,
    })),
    save: jest.fn((plan: TrainingPlan) => Promise.resolve(plan)),
    find: jest.fn(() => Promise.resolve([] as TrainingPlan[])),
    findOne: jest.fn(() => Promise.resolve(null)),
    update: jest.fn(() => Promise.resolve(undefined)),
    delete: jest.fn(() => Promise.resolve(undefined)),
  };

  const sessionRepository = {
    create: jest.fn((data: Partial<TrainingSession>) => ({
      ...data,
      id: `session-${++sessionCounter}`,
    })),
    save: jest.fn((sessions: TrainingSession | TrainingSession[]) =>
      Promise.resolve(sessions),
    ),
    findOne: jest.fn(() => Promise.resolve(null)),
    update: jest.fn(() => Promise.resolve(undefined)),
    delete: jest.fn(() => Promise.resolve(undefined)),
  };

  const goalRepository = {
    findOne: jest.fn(() => Promise.resolve(null)),
    find: jest.fn(() => Promise.resolve([])),
    update: jest.fn(),
    delete: jest.fn(),
    save: jest.fn((goal: Goal) => Promise.resolve(goal)),
  };

  const activityRepository = {
    find: jest.fn(() => Promise.resolve([] as Activity[])),
    findOne: jest.fn(() => Promise.resolve(null)),
  };

  const athleteProfileService = {
    build: jest.fn(() => Promise.resolve(profile)),
    getAge: jest.fn(() => Promise.resolve(30)),
  };

  const aiService = {
    isConfigured: jest.fn(() => true),
    generatePlanReview: jest.fn(
      (): Promise<PlanReview | null> => Promise.resolve(null),
    ),
  };

  const activityMatcher = {
    matchActivity: jest.fn(() => Promise.resolve({ matched: false })),
    unlinkSessionsForActivity: jest.fn(() => Promise.resolve(0)),
    linkActivityToSession: jest.fn(() => Promise.resolve(null)),
    isManuallyLinked: jest.fn(() => Promise.resolve(false)),
  };

  const redis = fakeRedis();
  const aiProviderState = new AiProviderStateService(redis as any);
  const planCalibrationRepository = {
    create: jest.fn((data: Partial<PlanCalibration>) => ({ ...data })),
    save: jest.fn((row: PlanCalibration) => Promise.resolve(row)),
    findOne: jest.fn(() => Promise.resolve(null)),
    manager: {
      transaction: jest.fn(async (cb: (manager: unknown) => Promise<unknown>) =>
        cb({ getRepository: () => planCalibrationRepository }),
      ),
    },
  };
  const dataSource = {
    transaction: jest.fn(
      async <T>(callback: (manager: unknown) => Promise<T>): Promise<T> =>
        callback({
          getRepository: (entity: unknown) => {
            if (entity === Goal) return goalRepository;
            if (entity === TrainingSession) return sessionRepository;
            if (entity === TrainingPlan) return planRepository;
            throw new Error('repositório inesperado');
          },
        }),
    ),
  };

  const service = new TrainingPlansService(
    planRepository as any,
    sessionRepository as any,
    goalRepository as any,
    activityRepository as any,
    athleteProfileService as any,
    aiService as any,
    aiProviderState,
    activityMatcher as any,
    dataSource as any,
    planCalibrationRepository as any,
    redis as any,
  );

  return {
    service,
    planRepository,
    sessionRepository,
    goalRepository,
    activityRepository,
    athleteProfileService,
    aiService,
    aiProviderState,
    dataSource,
    redis,
  };
}

async function generate(goal: Goal, profile: AthleteProfile) {
  const mocks = createMocks(profile);
  const { plans } = await mocks.service.regenerateFromGoal(goal, {
    startDate: START,
  });
  return { plans, ...mocks };
}

function raceSession(plans: TrainingPlan[]): TrainingSession | undefined {
  return allSessions(plans).find((s) => s.type === 'race');
}

function targetNoteFrom(planRepository: {
  update: jest.Mock;
}): string | undefined {
  const calls = planRepository.update.mock.calls as Array<
    [string, { coachNotes?: string }]
  >;

  return calls.find(([, patch]) =>
    patch?.coachNotes?.includes('Meta de tempo'),
  )?.[1].coachNotes;
}

function allCoachNotes(planRepository: {
  update: jest.Mock;
}): string | undefined {
  const calls = planRepository.update.mock.calls as Array<
    [string, { coachNotes?: string }]
  >;

  return calls
    .map(([, patch]) => patch?.coachNotes)
    .filter((notes): notes is string => !!notes)
    .join('\n');
}

function planFocusUpdates(planRepository: { update: jest.Mock }) {
  const calls = planRepository.update.mock.calls as Array<
    [string, { focus?: string; coachNotes?: string }]
  >;

  return calls.filter(([, patch]) => 'focus' in patch);
}

function weekVolume(plan: TrainingPlan): number {
  return (plan.sessions ?? [])
    .filter((s) => s.type !== 'rest' && s.type !== 'race')
    .reduce((total, s) => total + s.plannedDistance, 0);
}

function allSessions(plans: TrainingPlan[]): TrainingSession[] {
  return plans.flatMap((p) => p.sessions ?? []);
}

function planState(plans: TrainingPlan[]) {
  return plans.flatMap((plan) =>
    (plan.sessions ?? []).map((session) => ({
      id: session.id,
      planId: session.planId,
      day: session.day,
      dayOrder: session.dayOrder,
      type: session.type,
      plannedDistance: session.plannedDistance,
      plannedPace: session.plannedPace,
      completed: session.completed,
      notes: session.notes,
    })),
  );
}

describe('resolvePhase', () => {
  it('encurta a fase de base para atletas experientes', () => {
    expect(resolvePhase(1, 12, false)).toBe('base');
    expect(resolvePhase(1, 12, true)).toBe('build');
  });

  it('reserva taper para as duas últimas semanas', () => {
    expect(resolvePhase(9, 12, true)).toBe('peak');
    expect(resolvePhase(10, 12, true)).toBe('taper');
    expect(resolvePhase(11, 12, true)).toBe('taper');
  });
});

describe('TrainingPlansService', () => {
  beforeEach(() => {
    delete process.env.OPENAI_API_KEY;
  });

  it('gera plano cauteloso para iniciante sem histórico', async () => {
    const goal = makeGoal({
      threeKmTime: 1320,
      longestRunDistance: undefined,
      daysPerWeek: 4,
      runDays: ['Seg', 'Qua', 'Sex', 'Sáb'],
    });
    const profile = makeProfile({
      level: 'beginner',
      hasData: false,
      recentWeeklyKm: 0,
      typicalWeeklyKm: 0,
      longestRunKm: 0,
      longestRunPace: undefined,
      bestShortPace: undefined,
      bestMediumPace: undefined,
      bestLongPace: undefined,
      runsPerWeek: 0,
    });

    const { plans } = await generate(goal, profile);
    const sessions = allSessions(plans).filter((s) => s.type !== 'rest');

    expect(plans.length).toBeGreaterThan(0);
    expect(sessions.length).toBeGreaterThan(0);

    for (const session of sessions) {
      expect(Number.isFinite(session.plannedPace)).toBe(true);
      expect(session.plannedPace).toBeGreaterThanOrEqual(150);
      expect(session.plannedPace).toBeLessThanOrEqual(600);
      expect(session.plannedDistance).toBeGreaterThanOrEqual(2000);
    }

    expect(sessions.some((s) => s.type === 'tempo')).toBe(false);
    expect(sessions.some((s) => s.type === 'interval')).toBe(true);
  });

  it('não regride o longão de atleta experiente e gera paces realistas', async () => {
    const goal = makeGoal({
      targetDistance: 21097,
      longestRunDistance: 20000,
      threeKmTime: 1180,
    });
    const profile = makeProfile({
      level: 'intermediate',
      recentWeeklyKm: 40,
      longestRunKm: 20.7,
      bestShortPace: 334,
      bestMediumPace: 345,
      bestLongPace: 360,
    });

    const { plans } = await generate(goal, profile);
    const sessions = allSessions(plans);

    const longRunsByWeek = plans.map((plan) =>
      (plan.sessions ?? []).find((s) => s.type === 'long_run'),
    );

    expect(longRunsByWeek[0]).toBeDefined();
    expect(longRunsByWeek[0]!.plannedDistance).toBeGreaterThanOrEqual(20000);
    expect(longRunsByWeek[1]!.plannedDistance).toBeGreaterThanOrEqual(20000);
    expect(longRunsByWeek[2]!.plannedDistance).toBeGreaterThanOrEqual(20000);

    const intervals = sessions.filter((s) => s.type === 'interval');
    expect(intervals.length).toBeGreaterThan(0);

    for (const session of intervals) {
      expect(session.plannedPace).toBeGreaterThanOrEqual(300);
      expect(session.plannedPace).toBeLessThanOrEqual(400);
      expect(session.notes ?? '').not.toMatch(/-\d+:\d/);
    }
  });

  it('aplica deload a cada 4 semanas', async () => {
    const { plans } = await generate(
      makeGoal({ targetDistance: 42195, longestRunDistance: 25000 }),
      makeProfile({ level: 'intermediate', longestRunKm: 25 }),
    );

    expect(plans.length).toBeGreaterThanOrEqual(8);

    for (const deloadIndex of [3, 7]) {
      expect(weekVolume(plans[deloadIndex])).toBeLessThan(
        weekVolume(plans[deloadIndex - 1]),
      );
    }
  });

  it('rotaciona estímulos de qualidade ao longo do plano', async () => {
    const { plans } = await generate(
      makeGoal({ targetDistance: 21097, longestRunDistance: 18000 }),
      makeProfile({ level: 'intermediate', longestRunKm: 18 }),
    );

    const quality = allSessions(plans).filter((s) =>
      ['interval', 'tempo', 'fartlek'].includes(s.type),
    );
    const types = new Set(quality.map((s) => s.type));

    expect(types.size).toBeGreaterThanOrEqual(2);
    expect(types.has('interval')).toBe(true);
    expect(types.has('fartlek') || types.has('tempo')).toBe(true);

    for (const plan of plans) {
      const weekQuality = (plan.sessions ?? []).filter((s) =>
        ['interval', 'tempo', 'fartlek'].includes(s.type),
      );
      const weekTypes = new Set(weekQuality.map((s) => s.type));
      expect(weekTypes.size).toBe(weekQuality.length);
    }
  });

  it('adiciona blocos no pace da prova dentro do longão', async () => {
    const { plans } = await generate(
      makeGoal({ targetDistance: 21097, longestRunDistance: 20000 }),
      makeProfile({ level: 'intermediate', longestRunKm: 20 }),
    );

    const longRuns = allSessions(plans).filter((s) => s.type === 'long_run');
    const withBlocks = longRuns.filter((s) =>
      (s.notes ?? '').includes('pace da prova'),
    );

    expect(withBlocks.length).toBeGreaterThan(0);
  });

  it('reduz volume no taper e marca o dia da prova', async () => {
    const goal = makeGoal({
      targetDistance: 10000,
      targetDate: '2026-10-11T23:00:00.000Z',
      longestRunDistance: 16000,
    });

    const { plans } = await generate(
      goal,
      makeProfile({ level: 'intermediate', longestRunKm: 16 }),
    );

    const last = plans[plans.length - 1];
    expect(weekVolume(last)).toBeLessThan(weekVolume(plans[0]));

    const raceSessions = allSessions(plans).filter((s) => s.type === 'race');
    expect(raceSessions).toHaveLength(1);
    expect(raceSessions[0].plannedDistance).toBe(10000);
    expect(raceSessions[0].day).toBe('Dom');
  });

  it('gera semanas sem sessões faltando para dias de treino', async () => {
    const goal = makeGoal({
      targetDistance: 42195,
      longestRunDistance: 25000,
      daysPerWeek: 5,
    });

    const { plans } = await generate(
      goal,
      makeProfile({ level: 'advanced', longestRunKm: 25 }),
    );

    for (const plan of plans) {
      expect((plan.sessions ?? []).length).toBe(7);
    }
  });

  it('aceita meta de tempo conservadora e registra o veredito', async () => {
    const targetTime = 8500;
    const goal = makeGoal({ targetDistance: 21097, targetTime });
    const profile = makeProfile();

    const { plans, planRepository } = await generate(goal, profile);
    const race = raceSession(plans);

    expect(race).toBeDefined();
    const targetPace = targetTime / 21.097;
    expect(Math.abs(race!.plannedPace - targetPace)).toBeLessThanOrEqual(1);
    expect(targetNoteFrom(planRepository)).toContain('conservadora');
  });

  it('aceita meta de tempo realista usando o pace alvo', async () => {
    const profile = makeProfile();
    const { plans: baselinePlans } = await generate(
      makeGoal({ targetDistance: 21097 }),
      profile,
    );
    const predictedTime = raceSession(baselinePlans)!.plannedPace * 21.097;
    const targetTime = Math.round(predictedTime * 0.98);

    const { plans, planRepository } = await generate(
      makeGoal({ targetDistance: 21097, targetTime }),
      profile,
    );
    const race = raceSession(plans);

    const targetPace = targetTime / 21.097;
    expect(Math.abs(race!.plannedPace - targetPace)).toBeLessThanOrEqual(1);
    expect(targetNoteFrom(planRepository)).toContain('realista');
  });

  it('limita meta de tempo agressiva ao ganho realista e avisa', async () => {
    const profile = makeProfile();
    const { plans: baselinePlans } = await generate(
      makeGoal({ targetDistance: 21097 }),
      profile,
    );
    const predictedTime = raceSession(baselinePlans)!.plannedPace * 21.097;
    const targetTime = Math.round(predictedTime * 0.94);

    const { plans, planRepository } = await generate(
      makeGoal({ targetDistance: 21097, targetTime }),
      profile,
    );
    const race = raceSession(plans);

    const targetPace = targetTime / 21.097;
    expect(race!.plannedPace).toBeGreaterThan(targetPace);
    expect(targetNoteFrom(planRepository)).toContain('agressiva');
  });

  it('segue os dias de qualidade e o longão do histórico quando o formulário não define', async () => {
    const goal = makeGoal({
      targetDistance: 21097,
      longestRunDistance: 18000,
      runDays: [],
      longRunDay: undefined,
      daysPerWeek: 3,
    });
    const profile = makeProfile({
      level: 'intermediate',
      longestRunKm: 18,
      pattern: makePattern(),
    });

    const { plans } = await generate(goal, profile);
    const firstWeek = plans[0].sessions ?? [];

    const qualityDays = firstWeek
      .filter((s) => ['interval', 'tempo', 'fartlek'].includes(s.type))
      .map((s) => s.day)
      .sort();
    expect(qualityDays).toEqual(['Qui', 'Ter']);

    const longRun = firstWeek.find((s) => s.type === 'long_run');
    expect(longRun?.day).toBe('Dom');

    expect(firstWeek.filter((s) => s.type === 'rest').length).toBeGreaterThan(
      0,
    );
  });

  it('limita a qualidade semanal à mediana do histórico', async () => {
    const goal = makeGoal({
      targetDistance: 21097,
      longestRunDistance: 18000,
      runDays: [],
      longRunDay: undefined,
    });
    const profile = makeProfile({
      level: 'intermediate',
      longestRunKm: 18,
      pattern: makePattern({ qualityPerWeek: 1 }),
    });

    const { plans } = await generate(goal, profile);

    for (const plan of plans) {
      const quality = (plan.sessions ?? []).filter((s) =>
        ['interval', 'tempo', 'fartlek'].includes(s.type),
      );
      expect(quality.length).toBeLessThanOrEqual(1);
    }
  });

  it('deriva os paces do VDOT dos Melhores tempos recentes e não do pace de tiro do padrão', async () => {
    const goal = makeGoal({ targetDistance: 10000 });
    const profile = makeProfile();
    const pattern = makePattern({
      easyPace: 300,
      typicalQuality: {
        interval: {
          count: 10,
          km: 9,
          pace: 350,
          repPace: 250,
          reps: ['800m'],
        },
      },
    });

    const { plans: baselinePlans } = await generate(goal, profile);
    const { plans } = await generate(
      goal,
      makeProfile({ pattern, pattern: { ...pattern, easyPace: 300 } }),
    );

    const relevant = (session: TrainingSession) =>
      session.type === 'interval' &&
      !(session.notes ?? '').includes('pace da prova');

    const baselineIntervals = allSessions(baselinePlans).filter(relevant);
    const intervals = allSessions(plans).filter(relevant);

    const baselineRace = raceSession(baselinePlans)!;
    const race = raceSession(plans)!;
    expect(baselineIntervals.length).toBeGreaterThan(0);
    expect(intervals.length).toBeGreaterThan(0);
    expect(race.plannedPace).toBe(baselineRace.plannedPace);
    expect(Math.min(...intervals.map((s) => s.plannedPace))).toBeGreaterThan(
      290,
    );
  });

  it('ajusta o volume da qualidade ao histórico e explica a estrutura', async () => {
    const goal = makeGoal({ targetDistance: 21097, longestRunDistance: 18000 });
    const pattern = makePattern({
      typicalQuality: {
        interval: {
          count: 12,
          km: 6,
          pace: 350,
          repPace: 320,
          reps: ['800m'],
        },
      },
    });
    const profile = makeProfile({ level: 'intermediate', longestRunKm: 18 });

    const { plans, planRepository } = await generate(
      goal,
      makeProfile({ ...profile, pattern }),
    );

    const intervals = allSessions(plans).filter(
      (s) =>
        s.type === 'interval' && !(s.notes ?? '').includes('pace da prova'),
    );

    expect(intervals.length).toBeGreaterThan(0);
    for (const session of intervals) {
      expect(session.plannedDistance).toBeLessThanOrEqual(8200);
    }

    const notes = allCoachNotes(planRepository);
    expect(notes).toContain('histórico');
    expect(notes).toContain('longão');
  });

  it('escala a qualidade para respeitar o teto de 20%', () => {
    expect(qualityMainScale(50, 8, 0.2)).toBe(1);
    expect(qualityMainScale(50, 20, 0.2)).toBeCloseTo(0.5, 5);
    expect(qualityMainScale(50, 0, 0.2)).toBe(1);
  });

  it('mantém a progressão semanal dentro de 10% e reentrada segura após deload', async () => {
    const goal = makeGoal({
      targetDistance: 21097,
      longestRunDistance: 18000,
    });
    const profile = makeProfile({
      recentWeeklyKm: 40,
      peakWeeklyKm: 45,
      longestRunKm: 18,
      pattern: makePattern({ longRun: { km: 17, pace: 380 }, easyKm: 8 }),
    });

    const { plans } = await generate(goal, profile);
    const volumes = plans.map((plan) => weekVolume(plan) / 1000);
    const longs = plans.map(
      (plan) =>
        (plan.sessions ?? []).find((session) => session.type === 'long_run')
          ?.plannedDistance ?? 0,
    );
    const deloadIndexes = [3, 7];
    const taperStart = plans.length - 2;

    expect(longs[0] / 1000).toBeCloseTo(17, 0);

    for (let i = 1; i < taperStart; i++) {
      if (deloadIndexes.includes(i)) {
        expect(volumes[i]).toBeLessThan(volumes[i - 1]);
        continue;
      }

      const afterDeload = deloadIndexes.includes(i - 1);
      const reference = afterDeload ? volumes[i - 2] : volumes[i - 1];
      const allowed = reference * (afterDeload ? 1.05 : 1.1) + 0.4;
      expect(volumes[i]).toBeLessThanOrEqual(allowed);

      if (!afterDeload) {
        expect(longs[i]).toBeLessThanOrEqual(longs[i - 1] * 1.1 + 50);
      }
    }
  });

  it('limita o volume forte da qualidade a 20% da semana', async () => {
    const goal = makeGoal({
      targetDistance: 21097,
      longestRunDistance: 18000,
    });
    const pattern = makePattern({
      longRun: { km: 17, pace: 380 },
      easyKm: 8,
      typicalQuality: {
        interval: {
          count: 12,
          km: 20,
          pace: 345,
          repPace: 300,
          reps: ['1km'],
          repSets: [{ count: 10, size: '1km', sizeKm: 1 }],
        },
      },
    });
    const profile = makeProfile({
      recentWeeklyKm: 40,
      peakWeeklyKm: 45,
      longestRunKm: 18,
      pattern,
    });

    const { plans } = await generate(goal, profile);
    const taperStart = plans.length - 2;

    for (let i = 0; i < taperStart; i++) {
      const weekKm = weekVolume(plans[i]) / 1000;
      let hardKm = 0;

      for (const session of plans[i].sessions ?? []) {
        if (session.type !== 'interval') continue;
        const match = (session.notes ?? '').match(
          /(\d+) repetições de ([\d.,]+)(km|m)/,
        );
        if (!match) continue;

        const reps = Number(match[1]);
        const size = Number(match[2].replace(',', '.'));
        hardKm += match[3] === 'km' ? reps * size : (reps * size) / 1000;
      }

      expect(hardKm).toBeLessThanOrEqual(weekKm * 0.2 + 0.6);
    }
  });

  it('reaproveita a estrutura de tiros do atleta e evolui por fase', async () => {
    const goal = makeGoal({
      targetDistance: 21097,
      longestRunDistance: 18000,
    });
    const pattern = makePattern({
      longRun: { km: 17, pace: 380 },
      easyKm: 6,
      qualityPerWeek: 1,
      typicalQuality: {
        interval: {
          count: 12,
          km: 10,
          pace: 345,
          repPace: 300,
          reps: ['600m'],
          repSets: [{ count: 6, size: '600m', sizeKm: 0.6 }],
        },
      },
    });
    const profile = makeProfile({
      recentWeeklyKm: 60,
      peakWeeklyKm: 70,
      longestRunKm: 18,
      pattern,
    });

    const { plans } = await generate(goal, profile);
    const nonTaperPlans = plans.slice(0, -2);
    const repeats = allSessions(nonTaperPlans)
      .filter((session) => session.type === 'interval')
      .map(
        (session) =>
          (session.notes ?? '').match(/(\d+) repetições de 600m/)?.[1],
      )
      .filter((value): value is string => !!value)
      .map(Number);

    expect(repeats.length).toBeGreaterThan(0);
    expect(Math.min(...repeats)).toBeGreaterThanOrEqual(6);
    expect(repeats.some((reps) => reps > 6)).toBe(true);
  });

  it('não reaproveita estrutura de tiro que não é esforço de qualidade', async () => {
    const goal = makeGoal({
      targetDistance: 21097,
      longestRunDistance: 18000,
    });
    const pattern = makePattern({
      typicalQuality: {
        interval: {
          count: 8,
          km: 8,
          pace: 380,
          repPace: 380,
          reps: ['600m'],
          repSets: [{ count: 6, size: '600m', sizeKm: 0.6 }],
        },
      },
    });

    const { plans } = await generate(goal, makeProfile({ pattern }));
    const historySessions = allSessions(plans).filter((session) =>
      (session.notes ?? '').includes('repetições de 600m'),
    );

    expect(historySessions).toHaveLength(0);
  });

  it('preserva a distância típica das corridas leves ajustando a qualidade', async () => {
    const goal = makeGoal({
      targetDistance: 21097,
      longestRunDistance: 18000,
    });
    const pattern = makePattern({
      easyKm: 8,
      qualityPerWeek: 1,
      longRun: { km: 12, pace: 380 },
      typicalQuality: {
        interval: {
          count: 12,
          km: 20,
          pace: 345,
          repPace: 300,
          reps: ['1km'],
          repSets: [{ count: 10, size: '1km', sizeKm: 1 }],
        },
        tempo: {
          count: 6,
          km: 12,
          pace: 355,
          repPace: 340,
          reps: [],
          repSets: [],
        },
      },
    });
    const profile = makeProfile({
      recentWeeklyKm: 40,
      peakWeeklyKm: 45,
      longestRunKm: 18,
      pattern,
    });

    const { plans } = await generate(goal, profile);
    const taperStart = plans.length - 2;
    const deloadIndexes = [3, 7];
    const easyDistances = plans
      .filter(
        (_, index) => index < taperStart && !deloadIndexes.includes(index),
      )
      .flatMap((plan) =>
        (plan.sessions ?? [])
          .filter((session) => session.type === 'easy')
          .map((session) => session.plannedDistance / 1000),
      );

    expect(easyDistances.length).toBeGreaterThan(0);
    expect(Math.min(...easyDistances)).toBeGreaterThanOrEqual(6.9);
  });

  it('monta plano coerente sem histórico respeitando dias e longão do formulário', async () => {
    const goal = makeGoal({
      targetDistance: 21097,
      longestRunDistance: undefined,
      longestRunTime: undefined,
      runDays: [],
      longRunDay: 'Dom',
      daysPerWeek: 5,
    });
    const profile = makeProfile({
      hasData: false,
      recentWeeklyKm: 0,
      peakWeeklyKm: 0,
      longestRunKm: 0,
      bestShortPace: undefined,
      bestMediumPace: undefined,
      bestLongPace: undefined,
      runsPerWeek: 0,
      pattern: emptyTrainingPattern(),
    });

    const { plans } = await generate(goal, profile);
    const firstWeek = plans[0].sessions ?? [];
    const trainingDays = firstWeek.filter((session) => session.type !== 'rest');

    expect(trainingDays).toHaveLength(5);
    expect(firstWeek.find((session) => session.type === 'long_run')?.day).toBe(
      'Dom',
    );

    for (const session of trainingDays) {
      expect(session.plannedPace).toBeGreaterThanOrEqual(150);
      expect(session.plannedDistance).toBeGreaterThan(0);
    }
  });

  it('inclui zona e pace nas sessões quando há FC máxima observada', async () => {
    const goal = makeGoal({ targetDistance: 10000 });
    const profile = makeProfile({
      maxHeartRate: 190,
      pattern: makePattern(),
    });

    const { plans } = await generate(goal, profile);
    const sessions = allSessions(plans).filter(
      (session) => session.type !== 'rest',
    );
    const easy = sessions.filter((session) => session.type === 'easy');
    const intervals = sessions.filter((session) => session.type === 'interval');

    expect(easy.length).toBeGreaterThan(0);
    expect(
      easy.every((session) => (session.notes ?? '').includes('Z2 (FC')),
    ).toBe(true);

    expect(intervals.length).toBeGreaterThan(0);
    expect(
      intervals.some((session) => (session.notes ?? '').includes('Z4 (FC')),
    ).toBe(true);
    expect(
      intervals.some((session) =>
        (session.notes ?? '').includes('Pace médio por tiro'),
      ),
    ).toBe(true);
  });

  it('pede o perfil recente (recentOnly) ao regenerar o plano', async () => {
    const goal = makeGoal();
    const mocks = createMocks(makeProfile());

    await mocks.service.regenerateFromGoal(goal, { startDate: START });

    expect(mocks.athleteProfileService.build).toHaveBeenCalledWith(
      'user-1',
      goal,
      expect.any(Date),
      { recentOnly: true },
    );
  });

  it('adiciona nota de calibração das últimas 3 semanas', async () => {
    const goal = makeGoal({ targetDistance: 10000, threeKmTime: 1200 });
    const profile = makeProfile({
      recentForm: {
        windowStart: '2026-08-23T03:00:00.000Z',
        windowEnd: '2026-09-13T03:00:00.000Z',
        weeks: 3,
        hasData: true,
        runs: 9,
        weeklyKm: 28.5,
        peakWeeklyKm: 32,
        runsPerWeek: 3,
        longestKm: 12,
      },
      threeKm: { time: 1200, pace: 400, level: 'novice' },
    });

    const { planRepository } = await generate(goal, profile);

    expect(allCoachNotes(planRepository)).toContain(
      'Plano calibrado pelas suas últimas 3 semanas de treino',
    );
  });

  it('ignora o teste de 3 km declarado quando não há forma recente', async () => {
    const goal = makeGoal({ targetDistance: 21097, threeKmTime: 1260 });
    const profile = makeProfile({
      hasData: false,
      recentWeeklyKm: 0,
      peakWeeklyKm: 0,
      longestRunKm: 0,
      bestShortPace: undefined,
      bestMediumPace: undefined,
      bestLongPace: undefined,
      runsPerWeek: 0,
      pattern: emptyTrainingPattern(),
      threeKm: undefined,
    });

    const { planRepository, plans } = await generate(goal, profile);
    const sessions = allSessions(plans).filter((s) => s.type !== 'rest');

    expect(allCoachNotes(planRepository)).toContain('base conservadora');
    expect(allCoachNotes(planRepository)).not.toContain('teste de 3 km');
    expect(sessions.length).toBeGreaterThan(0);
    const interval = sessions.find((s) => s.type === 'interval');
    // Fallback conservador de intermediate (295 s/km) + ajuste do treino.
    expect(interval?.plannedPace).toBeGreaterThanOrEqual(285);
  });

  it('aplica foco, notas do plano e dicas sem mudar distância, pace, dia, tipo ou conclusão', async () => {
    const mocks = createMocks(makeProfile());
    let resolveReview!: (review: PlanReview | null) => void;
    mocks.aiService.generatePlanReview.mockReturnValue(
      new Promise<PlanReview | null>((resolve) => {
        resolveReview = resolve;
      }),
    );

    const { plans } = await mocks.service.regenerateFromGoal(makeGoal(), {
      startDate: START,
    });
    const before = planState(plans);
    const plan = plans[0];
    const session = (plan.sessions ?? []).find((s) => s.type !== 'rest');

    resolveReview({
      overview: 'Estratégia da preparação.',
      weeks: [
        {
          weekStart: plan.weekStart.slice(0, 10),
          focus: 'Foco da semana',
          rationale: 'Justificativa da semana.',
          tips: [{ day: session!.day, text: 'Mantenha o pace leve.' }],
        },
      ],
    });
    await new Promise((resolve) => setImmediate(resolve));

    const planUpdates = planFocusUpdates(mocks.planRepository);
    expect(planUpdates).toEqual([
      [
        plan.id,
        {
          focus: 'Foco da semana',
          coachNotes: 'Estratégia da preparação.\n\nJustificativa da semana.',
        },
      ],
    ]);

    expect(mocks.sessionRepository.update).toHaveBeenCalledTimes(1);
    expect(mocks.sessionRepository.update).toHaveBeenCalledWith(session!.id, {
      notes: `${session!.notes ?? ''} Dica do Coach: Mantenha o pace leve.`,
    });
    expect(planState(plans)).toEqual(before);
  });

  it('gera a revisão com fornecedor configurado e sem OPENAI_API_KEY', async () => {
    delete process.env.OPENAI_API_KEY;

    const mocks = createMocks(makeProfile());
    await mocks.service.regenerateFromGoal(makeGoal(), { startDate: START });
    await new Promise((resolve) => setImmediate(resolve));

    expect(mocks.aiService.isConfigured).toHaveBeenCalled();
    expect(mocks.aiService.generatePlanReview).toHaveBeenCalledTimes(1);
  });

  it('não grava anotação quando a IA não devolve revisão', async () => {
    const withoutAi = createMocks(makeProfile());
    withoutAi.aiService.isConfigured.mockReturnValue(false);
    const { plans } = await withoutAi.service.regenerateFromGoal(makeGoal(), {
      startDate: START,
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(withoutAi.aiService.generatePlanReview).not.toHaveBeenCalled();
    expect(withoutAi.sessionRepository.update).not.toHaveBeenCalled();
    expect(planFocusUpdates(withoutAi.planRepository)).toHaveLength(0);
    expect(plans.length).toBeGreaterThan(0);

    const withNullReview = createMocks(makeProfile());
    let resolveReview!: (review: PlanReview | null) => void;
    withNullReview.aiService.generatePlanReview.mockReturnValue(
      new Promise<PlanReview | null>((resolve) => {
        resolveReview = resolve;
      }),
    );

    const second = await withNullReview.service.regenerateFromGoal(makeGoal(), {
      startDate: START,
    });
    const before = planState(second.plans);

    resolveReview(null);
    await new Promise((resolve) => setImmediate(resolve));

    expect(withNullReview.aiService.generatePlanReview).toHaveBeenCalledTimes(
      1,
    );
    expect(withNullReview.sessionRepository.update).not.toHaveBeenCalled();
    expect(planFocusUpdates(withNullReview.planRepository)).toHaveLength(0);
    expect(planState(second.plans)).toEqual(before);
  });

  it('usa os Melhores tempos recentes na geração e ignora o Benchmark declarado', async () => {
    const profile = makeProfile({
      level: 'intermediate',
      recentWeeklyKm: 30,
      peakWeeklyKm: 35,
      longestRunKm: 12,
      recentBestEfforts: [
        {
          distanceKm: 5,
          timeSeconds: 1300,
          paceSecondsPerKm: 260,
          source: 'laps',
          achievedAt: '2026-09-08T12:00:00.000Z',
        },
      ],
    });
    const declaredSlow = await generate(
      makeGoal({ targetDistance: 10000, threeKmTime: 1800 }),
      profile,
    );
    const declaredFast = await generate(
      makeGoal({ targetDistance: 10000, threeKmTime: 600 }),
      profile,
    );

    const easyOf = (plans: TrainingPlan[]) =>
      allSessions(plans).find((session) => session.type === 'easy')!
        .plannedPace;
    const raceOf = (plans: TrainingPlan[]) => raceSession(plans)!.plannedPace;

    expect(easyOf(declaredSlow.plans)).toBe(easyOf(declaredFast.plans));
    expect(raceOf(declaredSlow.plans)).toBe(raceOf(declaredFast.plans));
    // VDOT de 5 km em 21:40 (260 s/km) puxa o pace de intervalo para bem
    // abaixo do fallback conservador de intermediate (295 s/km).
    const interval = allSessions(declaredSlow.plans).find(
      (session) =>
        session.type === 'interval' &&
        !(session.notes ?? '').includes('pace da prova'),
    );
    expect(interval?.plannedPace).toBeLessThan(295);
  });

  it('sem forma recente usa o fallback conservador do nível', async () => {
    const goal = makeGoal({ targetDistance: 21097, threeKmTime: 900 });
    const profile = makeProfile({
      level: 'intermediate',
      hasData: false,
      recentWeeklyKm: 0,
      peakWeeklyKm: 0,
      longestRunKm: 0,
      recentBestEfforts: [],
      threeKm: undefined,
    });

    const { plans } = await generate(goal, profile);
    const expected = fallbackPacesForLevel('intermediate', {
      targetDistanceMeters: goal.targetDistance,
      totalWeeks: 12,
    }).paces;
    const easy = allSessions(plans).find((session) => session.type === 'easy');
    const race = raceSession(plans);

    expect(easy?.plannedPace).toBe(expected.easy);
    expect(race?.plannedPace).toBe(expected.goal);
  });

  it('Benchmark inconsistente mantido por iniciante/novice força o fallback; intermediário usa o demonstrado', async () => {
    const recentBest = {
      distanceKm: 5,
      timeSeconds: 2100,
      paceSecondsPerKm: 420,
      source: 'laps' as const,
      achievedAt: '2026-09-08T12:00:00.000Z',
    };
    const equivalent = resolveThreeKmEquivalent(
      calculateVdot(recentBest.distanceKm, recentBest.timeSeconds),
    )!;
    const declaredInconsistent = Math.round(equivalent * 0.9);
    const makeEvidenceProfile = (level: 'novice' | 'intermediate') =>
      makeProfile({
        level,
        recentWeeklyKm: 18,
        peakWeeklyKm: 20,
        longestRunKm: 8,
        recentBestEfforts: [recentBest],
      });

    const novice = await generate(
      makeGoal({
        targetDistance: 10000,
        threeKmTime: declaredInconsistent,
      }),
      makeEvidenceProfile('novice'),
    );
    const noviceFallback = fallbackPacesForLevel('novice', {
      targetDistanceMeters: 10000,
      totalWeeks: 12,
    }).paces;
    expect(
      allSessions(novice.plans).find((session) => session.type === 'easy')
        ?.plannedPace,
    ).toBe(noviceFallback.easy);

    const intermediate = await generate(
      makeGoal({
        targetDistance: 10000,
        threeKmTime: declaredInconsistent,
      }),
      makeEvidenceProfile('intermediate'),
    );
    const intermediateFallback = fallbackPacesForLevel('intermediate', {
      targetDistanceMeters: 10000,
      totalWeeks: 12,
    }).paces;
    expect(
      allSessions(intermediate.plans).find((session) => session.type === 'easy')
        ?.plannedPace,
    ).not.toBe(intermediateFallback.easy);
  });

  it('aplica política de idade e guarda de sessão única na geração', async () => {
    const goal = makeGoal({
      targetDistance: 10000,
      targetDate: '2026-12-06T15:00:00.000Z',
    });
    const profile = makeProfile({
      level: 'intermediate',
      age: 12,
      recentWeeklyKm: 18,
      peakWeeklyKm: 20,
      longestRunKm: 10,
      recentLongest90dKm: 10,
      referenceLongestKm: 10,
    });

    const { plans } = await generate(goal, profile);
    const nonRaceSessions = allSessions(plans).filter(
      (session) => session.type !== 'race' && session.type !== 'rest',
    );

    expect(nonRaceSessions.length).toBeGreaterThan(0);
    for (const session of nonRaceSessions) {
      expect(session.plannedDistance).toBeLessThanOrEqual(6000);
    }
    const interval = plans[0].sessions?.find(
      (session) => session.type === 'interval',
    );
    if (interval) expect(interval.plannedDistance).toBeLessThanOrEqual(6000);

    for (const plan of plans) {
      expect(countQualitySessions(plan.sessions ?? [])).toBeLessThanOrEqual(1);
      const nonRaceVolume = weekVolume(plan);
      expect(nonRaceVolume).toBeLessThanOrEqual(20000 + 1);
    }
  });

  it('mantém a qualidade principal em até 20% da semana', async () => {
    const goal = makeGoal({ targetDistance: 21097 });
    const profile = makeProfile({
      recentWeeklyKm: 40,
      peakWeeklyKm: 45,
      longestRunKm: 18,
      pattern: makePattern({
        longRun: { km: 17, pace: 380 },
        easyKm: 8,
        typicalQuality: {
          interval: {
            count: 12,
            km: 20,
            pace: 345,
            repPace: 300,
            reps: ['1km'],
            repSets: [{ count: 10, size: '1km', sizeKm: 1 }],
          },
        },
      }),
    });
    const { plans } = await generate(goal, profile);
    const taperStart = plans.length - 2;

    for (let index = 0; index < taperStart; index++) {
      const week = plans[index];
      const weekKm = weekVolume(week) / 1000;
      let hardKm = 0;
      for (const session of week.sessions ?? []) {
        if (session.type !== 'interval') continue;
        const match = (session.notes ?? '').match(
          /(\d+) repetições de ([\d.,]+)(km|m)/,
        );
        if (!match) continue;
        const reps = Number(match[1]);
        const size = Number(match[2].replace(',', '.'));
        hardKm += match[3] === 'km' ? reps * size : (reps * size) / 1000;
      }
      expect(hardKm).toBeLessThanOrEqual(weekKm * 0.2 + 0.6);
    }
  });

  it('gera benchmark na semana 1 no lugar da qualidade principal sem sessão extra', async () => {
    const goal = makeGoal({ targetDistance: 10000, threeKmTime: 1200 });
    const profile = makeProfile({
      level: 'beginner',
      hasData: false,
      recentWeeklyKm: 0,
      peakWeeklyKm: 0,
      longestRunKm: 0,
      recentBestEfforts: [],
      bestShortPace: undefined,
      bestMediumPace: undefined,
      bestLongPace: undefined,
      runsPerWeek: 0,
    });

    const { plans } = await generate(goal, profile);
    const firstWeek = plans[0].sessions ?? [];
    const benchmarks = firstWeek.filter(
      (session) => session.type === 'benchmark',
    );

    expect(benchmarks).toHaveLength(1);
    expect(benchmarks[0].plannedDistance).toBe(6500);
    expect(benchmarks[0].plannedPace).toBe(340);
    expect(benchmarks[0].notes).toContain('2 km de aquecimento leve');
    expect(benchmarks[0].notes).toContain('3 km fortes');
    expect(benchmarks[0].notes).toContain('1,5 km de desaquecimento leve');
    expect(benchmarks[0].notes).toContain('Pace alvo: 5:40/km');
    expect(benchmarks[0].notes).toContain('Z4');
    expect(
      firstWeek.filter((session) =>
        ['interval', 'tempo', 'fartlek'].includes(session.type),
      ),
    ).toHaveLength(0);
    expect(plans[0].plannedWeeklyKm).toBe(
      firstWeek
        .filter((session) => session.type !== 'rest')
        .reduce((sum, session) => sum + session.plannedDistance, 0),
    );
    expect(plans[0].plannedWeeklyKm).toBeGreaterThanOrEqual(6500);
    expect(
      (plans[1].sessions ?? []).some((session) =>
        ['interval', 'tempo', 'fartlek'].includes(session.type),
      ),
    ).toBe(true);
  });

  it('compõe benchmark com 4,5 km para 12–13 anos e omite abaixo de 12', async () => {
    const goal = makeGoal({ targetDistance: 10000 });

    const short = await generate(
      goal,
      makeProfile({
        level: 'beginner',
        hasData: false,
        recentWeeklyKm: 0,
        peakWeeklyKm: 0,
        longestRunKm: 0,
        recentBestEfforts: [],
        age: 12,
      }),
    );
    const shortBenchmark = (short.plans[0].sessions ?? []).find(
      (session) => session.type === 'benchmark',
    );
    expect(shortBenchmark?.plannedDistance).toBe(4500);
    expect(shortBenchmark?.notes).toContain('1 km de aquecimento leve');
    expect(shortBenchmark?.notes).toContain('0,5 km de desaquecimento leve');

    const omitted = await generate(
      goal,
      makeProfile({
        level: 'beginner',
        hasData: false,
        recentWeeklyKm: 0,
        peakWeeklyKm: 0,
        longestRunKm: 0,
        recentBestEfforts: [],
        age: 11,
      }),
    );
    expect(
      (omitted.plans[0].sessions ?? []).some(
        (session) => session.type === 'benchmark',
      ),
    ).toBe(false);
    expect(
      (omitted.plans[0].sessions ?? []).some((session) =>
        ['interval', 'tempo', 'fartlek'].includes(session.type),
      ),
    ).toBe(true);
  });

  it('gera benchmark só para iniciante/novice com Benchmark inconsistente mantido', async () => {
    const recentBest = {
      distanceKm: 5,
      timeSeconds: 2100,
      paceSecondsPerKm: 420,
      source: 'laps' as const,
      achievedAt: '2026-09-08T12:00:00.000Z',
    };
    const equivalent = resolveThreeKmEquivalent(
      calculateVdot(recentBest.distanceKm, recentBest.timeSeconds),
    )!;
    const declaredInconsistent = Math.round(equivalent * 0.9);
    const makeProfileWithEvidence = (level: 'novice' | 'intermediate') =>
      makeProfile({
        level,
        recentWeeklyKm: 18,
        peakWeeklyKm: 20,
        longestRunKm: 8,
        recentBestEfforts: [recentBest],
      });

    const novice = await generate(
      makeGoal({ targetDistance: 10000, threeKmTime: declaredInconsistent }),
      makeProfileWithEvidence('novice'),
    );
    expect(
      (novice.plans[0].sessions ?? []).filter(
        (session) => session.type === 'benchmark',
      ),
    ).toHaveLength(1);

    const intermediate = await generate(
      makeGoal({ targetDistance: 10000, threeKmTime: declaredInconsistent }),
      makeProfileWithEvidence('intermediate'),
    );
    expect(
      (intermediate.plans[0].sessions ?? []).some(
        (session) => session.type === 'benchmark',
      ),
    ).toBe(false);
  });

  it('mantém a qualidade secundária quando o benchmark substitui a principal', async () => {
    const profile = makeProfile({
      level: 'intermediate',
      hasData: false,
      recentWeeklyKm: 0,
      peakWeeklyKm: 0,
      longestRunKm: 0,
      recentBestEfforts: [],
      pattern: makePattern({ qualityPerWeek: 2 }),
    });

    const { plans } = await generate(
      makeGoal({ targetDistance: 21097 }),
      profile,
    );
    const firstWeek = plans[0].sessions ?? [];
    expect(
      firstWeek.filter((session) => session.type === 'benchmark'),
    ).toHaveLength(1);
    expect(
      firstWeek.filter((session) =>
        ['interval', 'tempo', 'fartlek'].includes(session.type),
      ),
    ).toHaveLength(1);
  });

  it('aceita o tipo benchmark no DTO de edição', () => {
    expect(TRAINING_SESSION_TYPES).toContain('benchmark');
  });
});

describe('updateSessionsBatch', () => {
  async function rejectionOf(
    promise: Promise<unknown>,
  ): Promise<{ code?: string; message?: string }> {
    try {
      await promise;
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      return (error as BadRequestException).getResponse() as {
        code?: string;
        message?: string;
      };
    }
    throw new Error('esperava uma recusa');
  }

  interface BatchRow {
    id: string;
    day: string;
    dayOrder: number;
    type: string;
    plannedDistance: number;
    plannedPace: number;
    planId?: string;
    completed?: boolean;
    activityId?: string | null;
    actualDistance?: number | null;
    actualPace?: number | null;
    actualMovingTime?: number | null;
    matchScore?: number | null;
    matchMethod?: string | null;
    matchedAt?: Date | null;
  }

  function batchMocks(
    initial: BatchRow[],
    options: {
      age?: number;
      plannedWeeklyKm?: number;
      kind?: 'plan' | 'benchmark';
      weekStart?: string;
      goal?: Goal;
    } = {},
  ) {
    const store = new Map<string, BatchRow>(
      initial.map((s) => [s.id, { ...s, planId: 'plan-1' }]),
    );
    const initialVolume = initial
      .filter((s) => s.type !== 'rest')
      .reduce((sum, s) => sum + (s.plannedDistance ?? 0), 0);
    const plan = {
      id: 'plan-1',
      userId: 'user-1',
      plannedWeeklyKm: options.plannedWeeklyKm ?? initialVolume,
      ...(options.kind ? { kind: options.kind } : {}),
      ...(options.weekStart ? { weekStart: options.weekStart } : {}),
      ...(options.goal ? { goalId: options.goal.id } : {}),
    };
    const planRepository = {
      findOne: jest.fn(
        ({
          where,
        }: {
          where: { id?: string; userId?: string };
        }): Promise<typeof plan | null> =>
          Promise.resolve(
            where?.id === plan.id && where?.userId === plan.userId
              ? plan
              : null,
          ),
      ),
      save: jest.fn((item: typeof plan) => {
        Object.assign(plan, item);
        return Promise.resolve(item);
      }),
    };
    const sessionRepository = {
      find: jest.fn(
        (): Promise<BatchRow[]> => Promise.resolve([...store.values()]),
      ),
      findOne: jest.fn(
        ({
          where,
        }: {
          where: { id?: string; day?: string };
        }): Promise<BatchRow | null> =>
          Promise.resolve(
            where?.id
              ? (store.get(where.id) ?? null)
              : ([...store.values()].find((s) => s.day === where?.day) ?? null),
          ),
      ),
      save: jest.fn(
        (s: BatchRow | BatchRow[]): Promise<BatchRow | BatchRow[]> => {
          const items = Array.isArray(s) ? s : [s];
          for (const item of items) store.set(item.id, { ...item });
          return Promise.resolve(Array.isArray(s) ? items : { ...s });
        },
      ),
    };
    const goal = options.goal ?? null;
    const goalRepository = {
      findOne: jest.fn(
        ({
          where,
        }: {
          where: { id?: string; userId?: string };
        }): Promise<Goal | null> =>
          Promise.resolve(
            goal && where?.id === goal.id && where?.userId === goal.userId
              ? goal
              : null,
          ),
      ),
      update: jest.fn(
        (
          criteria: { id?: string; userId?: string },
          patch: Partial<Goal>,
        ): Promise<undefined> => {
          if (
            goal &&
            criteria.id === goal.id &&
            criteria.userId === goal.userId
          ) {
            Object.assign(goal, patch);
          }
          return Promise.resolve(undefined);
        },
      ),
    };
    const athleteProfileService = {
      getAge: jest.fn(
        (): Promise<number | undefined> => Promise.resolve(options.age),
      ),
    };
    const manager = {
      getRepository: (entity: unknown) =>
        entity === Goal
          ? goalRepository
          : entity === TrainingPlan
            ? planRepository
            : sessionRepository,
    };
    // Serializa as transações como a trava `pessimistic_write` do Postgres: a
    // segunda só lê o estado depois de a primeira terminar.
    let queue: Promise<unknown> = Promise.resolve();
    const dataSource = {
      transaction: jest.fn(
        <T>(fn: (manager: typeof manager) => Promise<T>): Promise<T> => {
          const run = queue.then(() => fn(manager));
          queue = run.then(
            () => undefined,
            () => undefined,
          );
          return run;
        },
      ),
    };
    const service = new TrainingPlansService(
      planRepository as any,
      sessionRepository as any,
      {} as any,
      {} as any,
      athleteProfileService as any,
      {} as any,
      new AiProviderStateService(fakeRedis() as any),
      {} as any,
      dataSource as any,
      {} as any,
      fakeRedis() as any,
    );
    return {
      service,
      store,
      plan,
      sessionRepository,
      planRepository,
      goalRepository,
      dataSource,
      athleteProfileService,
    };
  }

  it('aplica swap de dias em lote de forma atômica', async () => {
    const { service, store } = batchMocks([
      {
        id: 'a',
        day: 'Ter',
        dayOrder: 1,
        type: 'easy',
        plannedDistance: 8000,
        plannedPace: 360,
      },
      {
        id: 'b',
        day: 'Qui',
        dayOrder: 3,
        type: 'tempo',
        plannedDistance: 6000,
        plannedPace: 340,
      },
    ]);

    const updated = await service.updateSessionsBatch('plan-1', 'user-1', [
      { sessionId: 'a', day: 'Qui' },
      { sessionId: 'b', day: 'Ter' },
    ]);

    expect(updated).toHaveLength(2);
    expect(store.get('a')?.day).toBe('Qui');
    expect(store.get('a')?.dayOrder).toBe(3);
    expect(store.get('b')?.day).toBe('Ter');
  });

  it('rejeita lote que criaria dia duplicado sem aplicar nada', async () => {
    const { service, store, sessionRepository } = batchMocks([
      {
        id: 'a',
        day: 'Ter',
        dayOrder: 1,
        type: 'easy',
        plannedDistance: 8000,
        plannedPace: 360,
      },
      {
        id: 'b',
        day: 'Qui',
        dayOrder: 3,
        type: 'tempo',
        plannedDistance: 6000,
        plannedPace: 340,
      },
    ]);

    const promise = service.updateSessionsBatch('plan-1', 'user-1', [
      { sessionId: 'a', day: 'Qui' },
    ]);

    await expect(promise).rejects.toBeInstanceOf(BadRequestException);
    await expect(promise).rejects.toMatchObject({
      response: { code: 'DAY_COLLISION' },
    });
    expect(sessionRepository.save).not.toHaveBeenCalled();
    expect(store.get('a')?.day).toBe('Ter');
  });

  function completedRow(): BatchRow {
    return {
      id: 'a',
      day: 'Ter',
      dayOrder: 1,
      type: 'easy',
      plannedDistance: 8000,
      plannedPace: 360,
      completed: true,
      activityId: 'activity-9',
      actualDistance: 8100,
      actualPace: 358,
      actualMovingTime: 2900,
      matchScore: 0.93,
      matchMethod: 'auto',
      matchedAt: new Date('2026-09-15T10:00:00.000Z'),
    };
  }

  function expectRestCleared(saved?: BatchRow): void {
    expect(saved?.type).toBe('rest');
    expect(saved?.completed).toBe(false);
    expect(saved?.activityId).toBeNull();
    expect(saved?.actualDistance).toBeNull();
    expect(saved?.actualPace).toBeNull();
    expect(saved?.actualMovingTime).toBeNull();
    expect(saved?.matchScore).toBeNull();
    expect(saved?.matchMethod).toBeNull();
    expect(saved?.matchedAt).toBeNull();
    expect(saved?.plannedDistance).toBe(0);
    expect(saved?.plannedPace).toBe(0);
  }

  it('converte sessão concluída em descanso limpando conclusão, vínculo e realizados', async () => {
    const { service, store } = batchMocks([completedRow()]);

    await service.updateSession('plan-1', 'a', 'user-1', { type: 'rest' });

    expectRestCleared(store.get('a'));
  });

  it('lote converte sessão concluída em descanso limpando conclusão e realizados', async () => {
    const { service, store } = batchMocks([completedRow()]);

    await service.updateSessionsBatch('plan-1', 'user-1', [
      { sessionId: 'a', type: 'rest' },
    ]);

    expectRestCleared(store.get('a'));
  });

  it('converter descanso em treino devolve a sessão planejada, sem conclusão', async () => {
    const { service, store } = batchMocks([
      {
        id: 'a',
        day: 'Qua',
        dayOrder: 2,
        type: 'rest',
        plannedDistance: 0,
        plannedPace: 0,
        completed: false,
        activityId: null,
        actualDistance: null,
        actualPace: null,
      },
    ]);

    await service.updateSession('plan-1', 'a', 'user-1', {
      type: 'easy',
      plannedDistance: 5000,
      plannedPace: 360,
    });

    const saved = store.get('a');
    expect(saved?.type).toBe('easy');
    expect(saved?.plannedDistance).toBe(5000);
    expect(saved?.plannedPace).toBe(360);
    expect(saved?.completed).toBe(false);
    expect(saved?.actualDistance).toBeNull();
    expect(saved?.activityId).toBeNull();
  });

  it('converter descanso legado em treino pelo lote não devolve conclusão', async () => {
    const { service, store } = batchMocks([
      {
        id: 'a',
        day: 'Qua',
        dayOrder: 2,
        type: 'rest',
        plannedDistance: 0,
        plannedPace: 0,
        completed: true,
        activityId: 'activity-9',
        actualDistance: 9000,
        actualPace: 380,
        actualMovingTime: 3420,
        matchScore: 0.91,
        matchMethod: 'auto',
        matchedAt: new Date('2026-09-16T10:00:00.000Z'),
      },
    ]);

    await service.updateSessionsBatch('plan-1', 'user-1', [
      {
        sessionId: 'a',
        type: 'easy',
        plannedDistance: 5000,
        plannedPace: 360,
      },
    ]);

    const saved = store.get('a');
    expect(saved?.type).toBe('easy');
    expect(saved?.plannedDistance).toBe(5000);
    expect(saved?.plannedPace).toBe(360);
    expect(saved?.completed).toBe(false);
    expect(saved?.activityId).toBeNull();
    expect(saved?.actualDistance).toBeNull();
    expect(saved?.matchScore).toBeNull();
    expect(saved?.matchedAt).toBeNull();
  });

  it('rejeita dia duplicado no PUT individual', async () => {
    const { service } = batchMocks([
      {
        id: 'a',
        day: 'Ter',
        dayOrder: 1,
        type: 'easy',
        plannedDistance: 8000,
        plannedPace: 360,
      },
      {
        id: 'b',
        day: 'Qui',
        dayOrder: 3,
        type: 'tempo',
        plannedDistance: 6000,
        plannedPace: 340,
      },
    ]);

    const promise = service.updateSession('plan-1', 'a', 'user-1', {
      day: 'Qui',
    });

    await expect(promise).rejects.toBeInstanceOf(BadRequestException);
    await expect(promise).rejects.toMatchObject({
      response: { code: 'DAY_COLLISION' },
    });
  });

  it('recusa edição individual que estoura o volume semanal da idade sem gravar nada', async () => {
    const { service, store, plan, sessionRepository, planRepository } =
      batchMocks(
        [
          {
            id: 'rest',
            day: 'Seg',
            dayOrder: 0,
            type: 'rest',
            plannedDistance: 0,
            plannedPace: 0,
          },
          {
            id: 'a',
            day: 'Ter',
            dayOrder: 1,
            type: 'easy',
            plannedDistance: 6000,
            plannedPace: 360,
          },
          {
            id: 'b',
            day: 'Qui',
            dayOrder: 3,
            type: 'long_run',
            plannedDistance: 6000,
            plannedPace: 380,
          },
          {
            id: 'c',
            day: 'Sáb',
            dayOrder: 5,
            type: 'easy',
            plannedDistance: 6000,
            plannedPace: 360,
          },
        ],
        { age: 12, plannedWeeklyKm: 18000 },
      );

    const promise = service.updateSession('plan-1', 'rest', 'user-1', {
      type: 'easy',
      plannedDistance: 5000,
      plannedPace: 400,
    });

    const response = await rejectionOf(promise);
    expect(response.code).toBe('AGE_POLICY');
    expect(response.message).toContain('23,0 km de volume planejado');
    expect(response.message).toContain('limite é 20 km');

    expect(sessionRepository.save).not.toHaveBeenCalled();
    expect(planRepository.save).not.toHaveBeenCalled();
    expect(plan.plannedWeeklyKm).toBe(18000);
    expect(store.get('rest')?.type).toBe('rest');
    expect(store.get('rest')?.plannedDistance).toBe(0);
  });

  it('conta benchmark como qualidade no limite de idade', async () => {
    const { service, store } = batchMocks(
      [
        {
          id: 'bench',
          day: 'Ter',
          dayOrder: 1,
          type: 'benchmark',
          plannedDistance: 4500,
          plannedPace: 340,
        },
        {
          id: 'a',
          day: 'Qui',
          dayOrder: 3,
          type: 'easy',
          plannedDistance: 4000,
          plannedPace: 380,
        },
        {
          id: 'b',
          day: 'Sáb',
          dayOrder: 5,
          type: 'easy',
          plannedDistance: 4000,
          plannedPace: 380,
        },
      ],
      { age: 15 },
    );

    const promise = service.updateSessionsBatch('plan-1', 'user-1', [
      { sessionId: 'a', type: 'interval' },
    ]);

    const response = await rejectionOf(promise);
    expect(response.code).toBe('AGE_POLICY');
    expect(response.message).toContain('2 sessões de qualidade');
    expect(response.message).toContain('limite é 1');
    expect(store.get('a')?.type).toBe('easy');
  });

  it('lote recusa qualidade acima do limite da idade sem gravar nada', async () => {
    const { service, store, sessionRepository, planRepository } = batchMocks(
      [
        {
          id: 'a',
          day: 'Ter',
          dayOrder: 1,
          type: 'tempo',
          plannedDistance: 5000,
          plannedPace: 340,
        },
        {
          id: 'b',
          day: 'Qui',
          dayOrder: 3,
          type: 'easy',
          plannedDistance: 4000,
          plannedPace: 380,
        },
        {
          id: 'c',
          day: 'Sáb',
          dayOrder: 5,
          type: 'easy',
          plannedDistance: 4000,
          plannedPace: 380,
        },
      ],
      { age: 15 },
    );

    const promise = service.updateSessionsBatch('plan-1', 'user-1', [
      { sessionId: 'b', type: 'interval' },
      { sessionId: 'c', type: 'fartlek' },
    ]);

    const response = await rejectionOf(promise);
    expect(response.code).toBe('AGE_POLICY');
    expect(response.message).toContain('3 sessões de qualidade');
    expect(response.message).toContain('limite é 1');

    expect(sessionRepository.save).not.toHaveBeenCalled();
    expect(planRepository.save).not.toHaveBeenCalled();
    expect(store.get('b')?.type).toBe('easy');
    expect(store.get('c')?.type).toBe('easy');
  });

  it('aceita distância acima do teto com acknowledgeAgePolicy', async () => {
    const { service, store, plan } = batchMocks(
      [
        {
          id: 'a',
          day: 'Ter',
          dayOrder: 1,
          type: 'easy',
          plannedDistance: 5000,
          plannedPace: 380,
        },
      ],
      { age: 12 },
    );

    const saved = await service.updateSession('plan-1', 'a', 'user-1', {
      plannedDistance: 8000,
      acknowledgeAgePolicy: true,
    });

    expect(saved?.plannedDistance).toBe(8000);
    expect(store.get('a')?.plannedDistance).toBe(8000);
    expect(plan.plannedWeeklyKm).toBe(8000);
  });

  it('mantém as recusas de volume e qualidade mesmo com acknowledgeAgePolicy', async () => {
    const volume = batchMocks(
      [
        {
          id: 'rest',
          day: 'Seg',
          dayOrder: 0,
          type: 'rest',
          plannedDistance: 0,
          plannedPace: 0,
        },
        {
          id: 'a',
          day: 'Ter',
          dayOrder: 1,
          type: 'easy',
          plannedDistance: 6000,
          plannedPace: 360,
        },
        {
          id: 'b',
          day: 'Qui',
          dayOrder: 3,
          type: 'long_run',
          plannedDistance: 6000,
          plannedPace: 380,
        },
        {
          id: 'c',
          day: 'Sáb',
          dayOrder: 5,
          type: 'easy',
          plannedDistance: 6000,
          plannedPace: 360,
        },
      ],
      { age: 12, plannedWeeklyKm: 18000 },
    );

    const volumeResponse = await rejectionOf(
      volume.service.updateSession('plan-1', 'rest', 'user-1', {
        type: 'easy',
        plannedDistance: 5000,
        plannedPace: 400,
        acknowledgeAgePolicy: true,
      }),
    );
    expect(volumeResponse.code).toBe('AGE_POLICY');
    expect(volumeResponse.message).toContain('volume planejado');
    expect(volume.sessionRepository.save).not.toHaveBeenCalled();

    const quality = batchMocks(
      [
        {
          id: 'a',
          day: 'Ter',
          dayOrder: 1,
          type: 'tempo',
          plannedDistance: 5000,
          plannedPace: 340,
        },
        {
          id: 'b',
          day: 'Qui',
          dayOrder: 3,
          type: 'easy',
          plannedDistance: 4000,
          plannedPace: 380,
        },
        {
          id: 'c',
          day: 'Sáb',
          dayOrder: 5,
          type: 'easy',
          plannedDistance: 4000,
          plannedPace: 380,
        },
      ],
      { age: 15 },
    );

    const qualityResponse = await rejectionOf(
      quality.service.updateSessionsBatch('plan-1', 'user-1', [
        { sessionId: 'b', type: 'interval', acknowledgeAgePolicy: true },
        { sessionId: 'c', type: 'fartlek', acknowledgeAgePolicy: true },
      ]),
    );
    expect(qualityResponse.code).toBe('AGE_POLICY');
    expect(qualityResponse.message).toContain('sessões de qualidade');
    expect(quality.sessionRepository.save).not.toHaveBeenCalled();
  });

  it('serializa duas edições concorrentes no mesmo plano e a segunda vê o estado da primeira', async () => {
    const { service, store } = batchMocks(
      [
        {
          id: 'a',
          day: 'Ter',
          dayOrder: 1,
          type: 'easy',
          plannedDistance: 8000,
          plannedPace: 360,
        },
        {
          id: 'b',
          day: 'Qui',
          dayOrder: 3,
          type: 'easy',
          plannedDistance: 6000,
          plannedPace: 360,
        },
      ],
      { plannedWeeklyKm: 14000 },
    );

    const results = await Promise.allSettled([
      service.updateSession('plan-1', 'a', 'user-1', { day: 'Sáb' }),
      service.updateSession('plan-1', 'b', 'user-1', { day: 'Sáb' }),
    ]);

    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({
      response: { code: 'DAY_COLLISION' },
    });

    expect(store.get('a')?.day).toBe('Sáb');
    expect(store.get('b')?.day).toBe('Qui');
  });

  it('grava plannedWeeklyKm com o volume do estado final após edição individual e após lote', async () => {
    const { service, plan } = batchMocks(
      [
        {
          id: 'a',
          day: 'Ter',
          dayOrder: 1,
          type: 'easy',
          plannedDistance: 8000,
          plannedPace: 360,
        },
        {
          id: 'b',
          day: 'Qui',
          dayOrder: 3,
          type: 'easy',
          plannedDistance: 6000,
          plannedPace: 360,
        },
      ],
      { plannedWeeklyKm: 999 },
    );

    await service.updateSession('plan-1', 'a', 'user-1', {
      plannedDistance: 9000,
    });
    expect(plan.plannedWeeklyKm).toBe(15000);

    await service.updateSessionsBatch('plan-1', 'user-1', [
      { sessionId: 'b', plannedDistance: 5000 },
    ]);
    expect(plan.plannedWeeklyKm).toBe(14000);
  });

  it('mantém dia, tipo e volume quando o corpo traz campos omitidos como undefined', async () => {
    const { service, store, plan } = batchMocks([
      {
        id: 'a',
        day: 'Ter',
        dayOrder: 1,
        type: 'easy',
        plannedDistance: 8000,
        plannedPace: 360,
      },
      {
        id: 'b',
        day: 'Qui',
        dayOrder: 3,
        type: 'easy',
        plannedDistance: 6000,
        plannedPace: 360,
      },
    ]);

    await service.updateSession('plan-1', 'a', 'user-1', {
      plannedPace: 400,
      day: undefined,
      type: undefined,
      plannedDistance: undefined,
      notes: undefined,
    });

    expect(store.get('a')).toMatchObject({
      day: 'Ter',
      type: 'easy',
      plannedDistance: 8000,
      plannedPace: 400,
    });
    expect(plan.plannedWeeklyKm).toBe(14000);
  });

  it('lote ignora campos omitidos como undefined e não inventa colisão de dia', async () => {
    const { service, store, plan } = batchMocks([
      {
        id: 'a',
        day: 'Ter',
        dayOrder: 1,
        type: 'easy',
        plannedDistance: 8000,
        plannedPace: 360,
      },
      {
        id: 'b',
        day: 'Qui',
        dayOrder: 3,
        type: 'easy',
        plannedDistance: 6000,
        plannedPace: 360,
      },
    ]);

    await service.updateSessionsBatch('plan-1', 'user-1', [
      {
        sessionId: 'a',
        plannedDistance: 9000,
        day: undefined,
        type: undefined,
        notes: undefined,
      },
    ]);

    expect(store.get('a')).toMatchObject({
      day: 'Ter',
      type: 'easy',
      plannedDistance: 9000,
    });
    expect(plan.plannedWeeklyKm).toBe(15000);
  });

  it('não aplica limites de idade na edição sem birthDate', async () => {
    const { service, store } = batchMocks([
      {
        id: 'a',
        day: 'Ter',
        dayOrder: 1,
        type: 'easy',
        plannedDistance: 30000,
        plannedPace: 360,
      },
      {
        id: 'b',
        day: 'Qui',
        dayOrder: 3,
        type: 'easy',
        plannedDistance: 20000,
        plannedPace: 360,
      },
    ]);

    const updated = await service.updateSessionsBatch('plan-1', 'user-1', [
      { sessionId: 'a', type: 'interval' },
      { sessionId: 'b', type: 'fartlek' },
    ]);

    expect(updated).toHaveLength(2);
    expect(store.get('a')?.type).toBe('interval');
    expect(store.get('b')?.type).toBe('fartlek');
  });

  it('edita uma sessão para o tipo benchmark mantendo dia único e volume', async () => {
    const { service, store, plan } = batchMocks([
      {
        id: 'bench',
        day: 'Ter',
        dayOrder: 1,
        type: 'easy',
        plannedDistance: 6500,
        plannedPace: 340,
      },
      {
        id: 'other',
        day: 'Qui',
        dayOrder: 3,
        type: 'easy',
        plannedDistance: 5000,
        plannedPace: 360,
      },
    ]);

    const updated = await service.updateSessionsBatch('plan-1', 'user-1', [
      { sessionId: 'bench', type: 'benchmark' },
    ]);

    expect(updated[0]?.type).toBe('benchmark');
    expect(store.get('bench')?.type).toBe('benchmark');
    expect(plan.plannedWeeklyKm).toBe(11500);
  });

  function localWeekStart(date: Date): Date {
    const start = new Date(date);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    return start;
  }

  function pendingBenchmarkGoal(overrides: Partial<Goal> = {}): Goal {
    return makeGoal({
      id: 'goal-1',
      userId: 'user-1',
      status: 'pending_benchmark',
      benchmarkDate: '2027-01-11',
      benchmarkBeforePlan: true,
      targetDate: '2027-02-20T12:00:00.000Z',
      ...overrides,
    });
  }

  it('edita o dia da sessão pendente remarcando benchmarkDate com a mesma validação', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2027, 0, 11, 12, 0, 0));
    try {
      const weekStart = localWeekStart(new Date(2027, 0, 11)).toISOString();
      const goal = pendingBenchmarkGoal({ benchmarkDate: '2027-01-11' });
      const {
        service,
        store,
        plan,
        sessionRepository,
        planRepository,
        goalRepository,
      } = batchMocks(
        [
          {
            id: 's-pending',
            day: 'Seg',
            dayOrder: 0,
            type: 'benchmark',
            plannedDistance: 6500,
            plannedPace: 0,
            notes: 'Sessão de benchmark.',
          },
        ],
        { age: 30, kind: 'benchmark', weekStart, goal },
      );

      const updated = await service.updateSession(
        'plan-1',
        's-pending',
        'user-1',
        { day: 'Qua' },
      );

      expect(updated?.id).toBe('s-pending');
      expect(updated?.planId).toBe('plan-1');
      expect(updated?.day).toBe('Qua');
      expect(updated?.dayOrder).toBe(2);
      expect(store.get('s-pending')?.day).toBe('Qua');
      expect(store.get('s-pending')?.dayOrder).toBe(2);
      expect(goal.benchmarkDate).toBe('2027-01-13');
      expect(goalRepository.update).toHaveBeenCalledWith(
        { id: 'goal-1', userId: 'user-1' },
        { benchmarkDate: '2027-01-13' },
      );
      expect(plan.weekStart).toBe(weekStart);
      expect(sessionRepository.save).toHaveBeenCalledTimes(1);
      expect(planRepository.save).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('recusa dia inválido na sessão pendente com INVALID_BENCHMARK_DATE sem alterar Meta, plano ou sessão', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2027, 0, 13, 12, 0, 0));
    try {
      const weekStart = localWeekStart(new Date(2027, 0, 11)).toISOString();
      const cases = [
        { goal: pendingBenchmarkGoal(), day: 'Ter' },
        {
          goal: pendingBenchmarkGoal({
            targetDate: '2027-01-14T12:00:00.000Z',
          }),
          day: 'Qui',
        },
      ];

      for (const { goal, day } of cases) {
        const {
          service,
          store,
          plan,
          sessionRepository,
          planRepository,
          goalRepository,
        } = batchMocks(
          [
            {
              id: 's-pending',
              day: 'Qua',
              dayOrder: 2,
              type: 'benchmark',
              plannedDistance: 6500,
              plannedPace: 0,
              notes: 'Sessão de benchmark.',
            },
          ],
          { age: 30, kind: 'benchmark', weekStart, goal },
        );

        const error: unknown = await service
          .updateSession('plan-1', 's-pending', 'user-1', { day })
          .catch((caught: unknown) => caught);

        expect((error as { getStatus: () => number }).getStatus()).toBe(400);
        expect(
          (error as { getResponse: () => { code?: string } }).getResponse()
            .code,
        ).toBe('INVALID_BENCHMARK_DATE');
        expect(sessionRepository.save).not.toHaveBeenCalled();
        expect(planRepository.save).not.toHaveBeenCalled();
        expect(goalRepository.update).not.toHaveBeenCalled();
        expect(store.get('s-pending')?.day).toBe('Qua');
        expect(plan.weekStart).toBe(weekStart);
        expect(goal.benchmarkDate).toBe('2027-01-11');
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it('edita outros campos da sessão pendente sem revalidar o dia já escolhido', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2027, 0, 20, 12, 0, 0));
    try {
      const weekStart = localWeekStart(new Date(2027, 0, 11)).toISOString();
      const goal = pendingBenchmarkGoal({ benchmarkDate: '2027-01-11' });
      const { service, store, plan, goalRepository } = batchMocks(
        [
          {
            id: 's-pending',
            day: 'Seg',
            dayOrder: 0,
            type: 'benchmark',
            plannedDistance: 6500,
            plannedPace: 0,
            notes: 'Notas antigas',
          },
        ],
        { age: 30, kind: 'benchmark', weekStart, goal },
      );

      await service.updateSession('plan-1', 's-pending', 'user-1', {
        notes: 'Novas notas',
      });
      expect(store.get('s-pending')?.notes).toBe('Novas notas');
      expect(store.get('s-pending')?.day).toBe('Seg');
      expect(goalRepository.update).not.toHaveBeenCalled();

      await service.updateSession('plan-1', 's-pending', 'user-1', {
        day: 'Seg',
        notes: 'Outras notas',
      });
      expect(store.get('s-pending')?.notes).toBe('Outras notas');
      expect(goalRepository.update).not.toHaveBeenCalled();
      expect(plan.weekStart).toBe(weekStart);
      expect(goal.benchmarkDate).toBe('2027-01-11');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('leitura de plano', () => {
  const weekStart = (() => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    return start;
  })();

  function readMocks() {
    const legacyRest = {
      id: 'rest-1',
      planId: 'plan-1',
      day: 'Qua',
      dayOrder: 2,
      type: 'rest',
      plannedDistance: 0,
      plannedPace: 0,
      completed: true,
      activityId: 'activity-9',
      actualDistance: 9000,
      actualPace: 380,
      actualMovingTime: 3420,
      matchScore: 0.91,
      matchMethod: 'auto',
      matchedAt: new Date('2026-09-16T10:00:00.000Z'),
    } as TrainingSession;
    const sessions = [
      legacyRest,
      {
        id: 'easy-1',
        planId: 'plan-1',
        day: 'Ter',
        dayOrder: 1,
        type: 'easy',
        plannedDistance: 8000,
        plannedPace: 360,
        completed: false,
      },
      {
        id: 'tempo-1',
        planId: 'plan-1',
        day: 'Qui',
        dayOrder: 3,
        type: 'tempo',
        plannedDistance: 5000,
        plannedPace: 340,
        completed: false,
      },
    ] as TrainingSession[];
    const plan = {
      id: 'plan-1',
      userId: 'user-1',
      goalId: 'goal-1',
      weekStart: weekStart.toISOString(),
      plannedWeeklyKm: 999,
      kind: 'plan',
      supersededAt: null,
      sessions,
    } as TrainingPlan;
    const planRepository = {
      findOne: jest.fn(() => Promise.resolve(plan)),
      find: jest.fn(() => Promise.resolve([plan])),
      save: jest.fn((item: TrainingPlan) => Promise.resolve(item)),
      update: jest.fn(() => Promise.resolve({ affected: 1 })),
    };
    const sessionRepository = {
      save: jest.fn((session: TrainingSession) => Promise.resolve(session)),
    };
    const goalRepository = {
      findOne: jest.fn(
        (options: { where: { userId: string; status: unknown } }) =>
          Promise.resolve(
            options.where?.userId === 'user-1' &&
              matchesFindValue('active', options.where?.status)
              ? makeGoal({ id: 'goal-1', userId: 'user-1' })
              : null,
          ),
      ),
    };
    const aiService = {
      isConfigured: jest.fn(() => false),
      generatePlanReview: jest.fn(),
    };
    const redis = fakeRedis();
    const service = new TrainingPlansService(
      planRepository as any,
      sessionRepository as any,
      goalRepository as any,
      {} as any,
      {} as any,
      aiService as any,
      new AiProviderStateService(redis as any),
      {} as any,
      {} as any,
      {} as any,
      redis as any,
    );
    return {
      service,
      planRepository,
      sessionRepository,
      goalRepository,
      aiService,
      redis,
    };
  }

  function readByPath(
    service: TrainingPlansService,
    path: 'current' | 'list' | 'week',
  ): Promise<TrainingPlan | null | undefined> {
    if (path === 'current') return service.findCurrent('user-1');
    if (path === 'list') {
      return service.findAll('user-1').then((plans) => plans[0]);
    }
    return service.findByWeek('user-1', weekStart.toISOString());
  }

  it('normaliza descanso legado nos três caminhos de leitura', async () => {
    for (const path of ['current', 'list', 'week'] as const) {
      const { service, planRepository, sessionRepository } = readMocks();

      const plan = await readByPath(service, path);
      const rest = plan?.sessions.find((session) => session.id === 'rest-1');

      expect(rest?.completed).toBe(false);
      expect(rest?.activityId).toBeNull();
      expect(rest?.actualDistance).toBeNull();
      expect(rest?.actualPace).toBeNull();
      expect(rest?.actualMovingTime).toBeNull();
      expect(rest?.matchScore).toBeNull();
      expect(rest?.matchMethod).toBeNull();
      expect(rest?.matchedAt).toBeNull();
      expect(rest?.plannedDistance).toBe(0);
      expect(rest?.plannedPace).toBe(0);
      expect(sessionRepository.save).not.toHaveBeenCalled();
      expect(planRepository.save).not.toHaveBeenCalled();
      expect(planRepository.update).not.toHaveBeenCalled();
    }
  });

  it('devolve plannedWeeklyKm como a soma das distâncias planejadas não-descanso, em metros', async () => {
    for (const path of ['current', 'list', 'week'] as const) {
      const { service } = readMocks();

      const plan = await readByPath(service, path);

      expect(plan?.plannedWeeklyKm).toBe(13000);
    }
  });

  function offsetWeek(weeks: number): string {
    const date = new Date(weekStart);
    date.setDate(date.getDate() + weeks * 7);
    return date.toISOString();
  }

  it('devolve em findAll só planos da meta ativa mais recente', async () => {
    const { service, planRepository, goalRepository } = readMocks();
    const base = {
      userId: 'user-1',
      weekStart: weekStart.toISOString(),
      sessions: [],
    };
    const active = {
      ...base,
      id: 'plan-active',
      goalId: 'goal-active',
    } as TrainingPlan;
    const oldGoal = { ...base, id: 'plan-old', goalId: 'goal-old' };
    const nullGoal = { ...base, id: 'plan-null', goalId: null };
    const inactive = { ...base, id: 'plan-inactive', goalId: 'goal-inactive' };
    const otherUser = {
      ...base,
      id: 'plan-other-user',
      userId: 'user-2',
      goalId: 'goal-active',
    };
    goalRepository.findOne.mockResolvedValue(
      makeGoal({ id: 'goal-active', userId: 'user-1', status: 'active' }),
    );
    planRepository.find.mockImplementation(
      (options: { where: Partial<TrainingPlan> }) =>
        Promise.resolve(
          [active, oldGoal, nullGoal, inactive, otherUser].filter((plan) =>
            matchesWhere(plan, options.where),
          ),
        ),
    );

    const result = await service.findAll('user-1');

    expect(result.map((plan) => plan.id)).toEqual(['plan-active']);
    expect(goalRepository.findOne).toHaveBeenCalledWith({
      where: { userId: 'user-1', status: Not('superseded') },
      order: { createdAt: 'DESC' },
    });
  });

  it('devolve lista vazia em findAll quando não há meta ativa', async () => {
    const { service, planRepository, goalRepository } = readMocks();
    goalRepository.findOne.mockResolvedValue(null);

    await expect(service.findAll('user-1')).resolves.toEqual([]);
    expect(planRepository.find).not.toHaveBeenCalled();
  });

  it('mantém semanas passadas do plano vigente e omite outra meta e outro atleta em findAll', async () => {
    const { service, planRepository, goalRepository } = readMocks();
    const base = { userId: 'user-1', sessions: [] };
    const pastActive = {
      ...base,
      id: 'plan-past-active',
      goalId: 'goal-active',
      weekStart: offsetWeek(-2),
    } as TrainingPlan;
    const currentActive = {
      ...base,
      id: 'plan-current-active',
      goalId: 'goal-active',
      weekStart: offsetWeek(0),
    };
    const futureActive = {
      ...base,
      id: 'plan-future-active',
      goalId: 'goal-active',
      weekStart: offsetWeek(1),
    };
    const otherGoal = {
      ...base,
      id: 'plan-other-goal',
      goalId: 'goal-other',
      weekStart: offsetWeek(-2),
    };
    const otherUser = {
      ...base,
      id: 'plan-other-user',
      userId: 'user-2',
      goalId: 'goal-active',
      weekStart: offsetWeek(0),
    };
    goalRepository.findOne.mockResolvedValue(
      makeGoal({ id: 'goal-active', userId: 'user-1', status: 'active' }),
    );
    planRepository.find.mockImplementation(
      (options: { where: Partial<TrainingPlan> }) =>
        Promise.resolve(
          [
            pastActive,
            currentActive,
            futureActive,
            otherGoal,
            otherUser,
          ].filter((plan) => matchesWhere(plan, options.where)),
        ),
    );

    const result = await service.findAll('user-1');

    expect(result.map((plan) => plan.id)).toEqual([
      'plan-past-active',
      'plan-current-active',
      'plan-future-active',
    ]);
  });

  it('findCurrent e findByWeek devolvem somente plano do plano vigente', async () => {
    const { service, planRepository, goalRepository } = readMocks();
    goalRepository.findOne.mockResolvedValue(
      makeGoal({ id: 'goal-active', userId: 'user-1', status: 'active' }),
    );
    const base = { userId: 'user-1', sessions: [] };
    const currentActive = {
      ...base,
      id: 'plan-current-active',
      goalId: 'goal-active',
      weekStart: offsetWeek(0),
    } as TrainingPlan;
    const currentOld = {
      ...base,
      id: 'plan-current-old',
      goalId: 'goal-old',
      weekStart: offsetWeek(0),
    };
    const pastActive = {
      ...base,
      id: 'plan-past-active',
      goalId: 'goal-active',
      weekStart: offsetWeek(-1),
    };
    const pastOld = {
      ...base,
      id: 'plan-past-old',
      goalId: 'goal-old',
      weekStart: offsetWeek(-2),
    };
    const plans = [currentActive, currentOld, pastActive, pastOld];
    planRepository.findOne.mockImplementation(
      (options: { where: Partial<TrainingPlan> }) =>
        Promise.resolve(
          plans.find((plan) => matchesWhere(plan, options.where)) ?? null,
        ),
    );

    expect(await service.findCurrent('user-1')).toBe(currentActive);
    expect(await service.findByWeek('user-1', offsetWeek(-1))).toBe(pastActive);
    expect(await service.findByWeek('user-1', offsetWeek(-2))).toBeNull();

    goalRepository.findOne.mockResolvedValue(null);
    planRepository.findOne.mockClear();
    expect(await service.findCurrent('user-1')).toBeNull();
    expect(await service.findByWeek('user-1', offsetWeek(-1))).toBeNull();
    expect(planRepository.findOne).not.toHaveBeenCalled();
  });

  it('não recalcula paces de planos existentes na leitura', async () => {
    const { service } = readMocks();

    const plan = await service.findByWeek('user-1', weekStart.toISOString());

    expect(
      plan?.sessions?.find((session) => session.id === 'easy-1')?.plannedPace,
    ).toBe(360);
    expect(
      plan?.sessions?.find((session) => session.id === 'tempo-1')?.plannedPace,
    ).toBe(340);
  });
});

describe('backfill da anotação do plano', () => {
  const currentWeekStart = (() => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    return start;
  })();

  const flush = () =>
    new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

  interface PlanReviewContextPayload {
    resumoRicoDeCorridasRecentes: {
      corridas: Array<Record<string, unknown>>;
      melhoresTemposRecentes: unknown[];
    };
    semanas: Array<{
      semana: string;
      fase: string | null;
      volumeKm: number;
      longaoKm: number;
      treinosDeQualidade: string[];
      sessoes: Array<{
        dia: string;
        tipo: string;
        km: number;
        paceSegKm: number;
      }>;
    }>;
  }

  function readContext(mocks: {
    aiService: {
      generatePlanReview: jest.Mock<Promise<PlanReview | null>, [string]>;
    };
  }): PlanReviewContextPayload {
    return JSON.parse(
      mocks.aiService.generatePlanReview.mock.calls[0][0],
    ) as PlanReviewContextPayload;
  }

  function shiftWeeks(date: Date, weeks: number): string {
    const shifted = new Date(date);
    shifted.setDate(shifted.getDate() + weeks * 7);
    return shifted.toISOString();
  }

  function readSessions(planId: string): TrainingSession[] {
    return [
      {
        id: `${planId}-easy`,
        planId,
        day: 'Ter',
        dayOrder: 1,
        type: 'easy',
        plannedDistance: 8000,
        plannedPace: 360,
        completed: false,
        notes: 'Rodagem leve.',
      },
      {
        id: `${planId}-rest`,
        planId,
        day: 'Qua',
        dayOrder: 2,
        type: 'rest',
        plannedDistance: 0,
        plannedPace: 0,
        completed: true,
        activityId: 'activity-9',
      },
      {
        id: `${planId}-tempo`,
        planId,
        day: 'Qui',
        dayOrder: 3,
        type: 'tempo',
        plannedDistance: 5000,
        plannedPace: 340,
        completed: false,
      },
      {
        id: `${planId}-long`,
        planId,
        day: 'Sáb',
        dayOrder: 5,
        type: 'long_run',
        plannedDistance: 12000,
        plannedPace: 380,
        completed: false,
      },
    ] as TrainingSession[];
  }

  function readPlan(overrides: Partial<TrainingPlan> = {}): TrainingPlan {
    const id = overrides.id ?? 'plan-1';
    return {
      id,
      userId: 'user-1',
      goalId: 'goal-1',
      weekStart: currentWeekStart.toISOString(),
      kind: 'plan',
      supersededAt: null,
      sessions: readSessions(id),
      ...overrides,
    } as TrainingPlan;
  }

  function backfillService(
    plans: TrainingPlan[],
    options: {
      aiConfigured?: boolean;
      review?: () => Promise<PlanReview | null>;
    } = {},
  ) {
    const goal = makeGoal({ id: 'goal-1' });
    const planRepository = {
      findOne: jest.fn((query: { where: Partial<TrainingPlan> }) =>
        Promise.resolve(
          plans.find(
            (plan) =>
              plan.userId === query.where.userId &&
              plan.weekStart === query.where.weekStart &&
              matchesWhere(plan, query.where),
          ) ?? null,
        ),
      ),
      find: jest.fn(() => Promise.resolve(plans)),
      save: jest.fn((plan: TrainingPlan) => Promise.resolve(plan)),
      update: jest.fn(() => Promise.resolve({ affected: 1 })),
    };
    const sessionRepository = {
      save: jest.fn((session: TrainingSession) => Promise.resolve(session)),
      update: jest.fn(() => Promise.resolve({ affected: 1 })),
    };
    const goalRepository = {
      findOne: jest.fn(() => Promise.resolve(goal)),
    };
    const activityRepository = {
      find: jest.fn(() => Promise.resolve([] as Activity[])),
    };
    const athleteProfileService = {
      build: jest.fn(() => Promise.resolve(makeProfile())),
    };
    const aiService = {
      isConfigured: jest.fn(() => options.aiConfigured ?? true),
      generatePlanReview: jest.fn(
        (context: string): Promise<PlanReview | null> => {
          void context;
          return (
            options.review ?? (() => new Promise<PlanReview | null>(() => {}))
          )();
        },
      ),
    };
    const redis = fakeRedis();
    const service = new TrainingPlansService(
      planRepository as any,
      sessionRepository as any,
      goalRepository as any,
      activityRepository as any,
      athleteProfileService as any,
      aiService as any,
      new AiProviderStateService(redis as any),
      {} as any,
      {} as any,
      {} as any,
      redis as any,
    );

    return {
      service,
      goal,
      planRepository,
      sessionRepository,
      goalRepository,
      activityRepository,
      athleteProfileService,
      aiService,
      redis,
    };
  }

  it('inclui o resumo rico no contexto da revisão na geração e no backfill', async () => {
    const recentDate = new Date();
    recentDate.setDate(recentDate.getDate() - 1);
    const recentRun = {
      id: 'activity-rich',
      name: 'Corrida rica',
      type: 'Run',
      sport_type: 'Run',
      distance: 10000,
      moving_time: 3300,
      average_heartrate: 150,
      suffer_score: 120,
      start_date: recentDate,
      start_date_local: recentDate,
      laps: [],
    } as Activity;

    const generation = createMocks(makeProfile());
    generation.activityRepository.find.mockImplementation(
      (query: { take?: number } | undefined) =>
        Promise.resolve(query?.take === 10 ? [recentRun] : []),
    );
    await generation.service.regenerateFromGoal(makeGoal(), {
      startDate: START,
    });
    await flush();

    const generationContext = readContext(generation);
    expect(
      generationContext.resumoRicoDeCorridasRecentes.corridas[0],
    ).toMatchObject({
      nome: 'Corrida rica',
      esforcoRelativo: 120,
    });

    const plan = readPlan();
    const backfill = backfillService([plan]);
    backfill.activityRepository.find.mockResolvedValue([recentRun]);
    await backfill.service.findCurrent('user-1');
    await flush();

    const backfillContext = readContext(backfill);
    expect(
      backfillContext.resumoRicoDeCorridasRecentes.corridas[0],
    ).toMatchObject({
      nome: 'Corrida rica',
      esforcoRelativo: 120,
    });
  });

  it('dispara a revisão da semana atual em background sem esperar a IA', async () => {
    const plan = readPlan();
    const mocks = backfillService([plan]);

    const response = await mocks.service.findCurrent('user-1');
    await flush();

    expect(response).toBe(plan);
    expect(mocks.aiService.generatePlanReview).toHaveBeenCalledTimes(1);
    expect(mocks.goalRepository.findOne).toHaveBeenCalledWith({
      where: { id: 'goal-1', userId: 'user-1' },
    });
    expect(mocks.athleteProfileService.build).toHaveBeenCalledWith(
      'user-1',
      mocks.goal,
      expect.any(Date),
      { recentOnly: true },
    );

    const context = readContext(mocks);
    expect(context.semanas).toEqual([
      {
        semana: plan.weekStart.slice(0, 10),
        fase: null,
        volumeKm: 25,
        longaoKm: 12,
        treinosDeQualidade: [],
        sessoes: [
          { dia: 'Ter', tipo: 'easy', km: 8, paceSegKm: 360 },
          { dia: 'Qua', tipo: 'rest', km: 0, paceSegKm: 0 },
          { dia: 'Qui', tipo: 'tempo', km: 5, paceSegKm: 340 },
          { dia: 'Sáb', tipo: 'long_run', km: 12, paceSegKm: 380 },
        ],
      },
    ]);
    expect(mocks.planRepository.update).not.toHaveBeenCalled();
  });

  it('não dispara backfill quando o plano já tem foco ou notas', async () => {
    for (const existing of [
      { focus: 'Foco da semana' },
      { coachNotes: 'Notas' },
    ]) {
      const mocks = backfillService([readPlan(existing)]);

      await mocks.service.findCurrent('user-1');
      await flush();

      expect(mocks.aiService.generatePlanReview).not.toHaveBeenCalled();
      expect(mocks.redis.setNx).not.toHaveBeenCalled();
    }

    for (const empty of [{ focus: '' }, { coachNotes: '' }]) {
      const mocks = backfillService([readPlan(empty)]);

      await mocks.service.findCurrent('user-1');
      await flush();

      expect(mocks.aiService.generatePlanReview).toHaveBeenCalledTimes(1);
    }
  });

  it('avalia só o plano da semana atual na lista e não bloqueia a resposta', async () => {
    const previous = readPlan({
      id: 'plan-previous',
      weekStart: shiftWeeks(currentWeekStart, -1),
    });
    const current = readPlan({ id: 'plan-current' });
    const next = readPlan({
      id: 'plan-next',
      weekStart: shiftWeeks(currentWeekStart, 1),
    });
    const mocks = backfillService([previous, current, next]);

    const response = await mocks.service.findAll('user-1');
    await flush();

    expect(response).toHaveLength(3);
    expect(mocks.aiService.generatePlanReview).toHaveBeenCalledTimes(1);
    expect(mocks.planRepository.update).not.toHaveBeenCalled();

    const context = readContext(mocks);
    expect(context.semanas).toHaveLength(1);
    expect(context.semanas[0].semana).toBe(
      currentWeekStart.toISOString().slice(0, 10),
    );

    await mocks.service.findByWeek('user-1', currentWeekStart.toISOString());
    await flush();

    expect(mocks.aiService.generatePlanReview).toHaveBeenCalledTimes(1);
  });

  it('limita a tentativa por plano a uma a cada 60 segundos', async () => {
    const plan = readPlan();
    const mocks = backfillService([plan], {
      review: () => Promise.resolve(null),
    });

    await mocks.service.findCurrent('user-1');
    await flush();

    expect(mocks.aiService.generatePlanReview).toHaveBeenCalledTimes(1);
    const key = `ai:plan-review:attempt:${plan.id}`;
    expect(mocks.redis.setNx).toHaveBeenCalledWith(key, expect.any(String), 60);
    expect(mocks.redis.ttlMs(key)).toBe(60000);

    await mocks.service.findCurrent('user-1');
    await flush();

    expect(mocks.aiService.generatePlanReview).toHaveBeenCalledTimes(1);

    mocks.redis.advance(60000);
    await mocks.service.findCurrent('user-1');
    await flush();

    expect(mocks.aiService.generatePlanReview).toHaveBeenCalledTimes(2);
  });

  it('grava só foco, notas do plano e dicas no backfill', async () => {
    const plan = readPlan();
    const review: PlanReview = {
      overview: 'Estratégia da semana.',
      weeks: [
        {
          weekStart: plan.weekStart.slice(0, 10),
          focus: 'Base consistente',
          rationale: 'Justificativa da semana.',
          tips: [{ day: 'Ter', text: 'Mantenha o pace leve.' }],
        },
      ],
    };
    const mocks = backfillService([plan], {
      review: () => Promise.resolve(review),
    });

    await mocks.service.findCurrent('user-1');
    const before = (plan.sessions ?? []).map((session) => ({ ...session }));
    await flush();

    expect(mocks.planRepository.update).toHaveBeenCalledTimes(1);
    expect(mocks.planRepository.update).toHaveBeenCalledWith(plan.id, {
      focus: 'Base consistente',
      coachNotes: 'Estratégia da semana.\n\nJustificativa da semana.',
    });
    expect(mocks.sessionRepository.update).toHaveBeenCalledTimes(1);
    expect(mocks.sessionRepository.update).toHaveBeenCalledWith('plan-1-easy', {
      notes: 'Rodagem leve. Dica do Coach: Mantenha o pace leve.',
    });
    expect(mocks.planRepository.save).not.toHaveBeenCalled();
    expect(mocks.sessionRepository.save).not.toHaveBeenCalled();
    expect(plan.sessions).toEqual(before);
  });

  it('não chama a IA na leitura sem fornecedor configurado', async () => {
    const plan = readPlan();
    const mocks = backfillService([plan], { aiConfigured: false });

    const response = await mocks.service.findCurrent('user-1');
    await flush();

    expect(response).toBe(plan);
    expect(mocks.aiService.generatePlanReview).not.toHaveBeenCalled();
    expect(mocks.redis.setNx).not.toHaveBeenCalled();
    expect(mocks.goalRepository.findOne).toHaveBeenCalledTimes(1);
    expect(mocks.goalRepository.findOne).toHaveBeenCalledWith({
      where: { userId: 'user-1', status: Not('superseded') },
      order: { createdAt: 'DESC' },
    });
  });

  it('mantém a leitura quando a revisão falha e tenta de novo depois da trava', async () => {
    const plan = readPlan();
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const mocks = backfillService([plan], {
      review: () => Promise.reject(new Error('IA fora')),
    });

    const response = await mocks.service.findCurrent('user-1');
    await flush();

    expect(response).toBe(plan);
    expect(consoleError).toHaveBeenCalled();

    await mocks.service.findCurrent('user-1');
    await flush();

    expect(mocks.aiService.generatePlanReview).toHaveBeenCalledTimes(1);

    mocks.redis.advance(60000);
    await mocks.service.findCurrent('user-1');
    await flush();

    expect(mocks.aiService.generatePlanReview).toHaveBeenCalledTimes(2);

    consoleError.mockRestore();
  });
});

describe('exclusão de planos da meta', () => {
  interface CascadeState {
    plans: TrainingPlan[];
    sessions: TrainingSession[];
    reviews: WeeklyReview[];
  }

  function seedPlan(
    id: string,
    userId: string,
    goalId: string,
    weekStart: string,
  ): { plan: TrainingPlan; session: TrainingSession; review: WeeklyReview } {
    const session = {
      id: `session-${id}`,
      planId: id,
      day: 'Seg',
      dayOrder: 0,
      type: 'easy',
      plannedDistance: 5000,
      plannedPace: 360,
      completed: false,
    } as TrainingSession;
    const review = {
      id: `review-${id}`,
      userId,
      planId: id,
      weekStart,
      status: 'final',
    } as WeeklyReview;
    return {
      plan: { id, userId, goalId, weekStart } as TrainingPlan,
      session,
      review,
    };
  }

  function createCascadeMocks(seed: CascadeState) {
    const state: CascadeState = structuredClone(seed);

    const withSessions = (item: TrainingPlan): TrainingPlan => ({
      ...item,
      sessions: state.sessions
        .filter((session) => session.planId === item.id)
        .sort((a, b) => a.dayOrder - b.dayOrder),
    });

    const planRepository = {
      find: jest.fn((options: { where: Partial<TrainingPlan> }) =>
        Promise.resolve(
          state.plans
            .filter((item) => matchesWhere(item, options.where ?? {}))
            .map(withSessions),
        ),
      ),
      findOne: jest.fn((options: { where: Partial<TrainingPlan> }) => {
        const found = state.plans.find((item) =>
          matchesWhere(item, options.where ?? {}),
        );
        return Promise.resolve(found ? withSessions(found) : null);
      }),
      save: jest.fn((item: TrainingPlan) => Promise.resolve(item)),
      update: jest.fn(() => Promise.resolve({ affected: 1 })),
    };

    const manager = {
      getRepository: jest.fn((entity: unknown) => {
        if (entity !== TrainingPlan) {
          throw new Error('repositório inesperado');
        }
        return {
          delete: jest.fn((criteria: { userId: string; goalId: string }) => {
            const removedIds = new Set(
              state.plans
                .filter(
                  (item) =>
                    item.userId === criteria.userId &&
                    item.goalId === criteria.goalId,
                )
                .map((item) => item.id),
            );
            state.plans = state.plans.filter(
              (item) => !removedIds.has(item.id),
            );
            state.sessions = state.sessions.filter(
              (session) => !removedIds.has(session.planId),
            );
            state.reviews = state.reviews.filter(
              (review) => !removedIds.has(review.planId),
            );
            return Promise.resolve({ affected: removedIds.size });
          }),
        };
      }),
    };

    const sessionRepository = {
      find: jest.fn(() => Promise.resolve(state.sessions)),
      save: jest.fn((sessions: TrainingSession[]) => Promise.resolve(sessions)),
    };

    const goalRepository = {
      findOne: jest.fn(
        (options: { where: { userId: string; status: unknown } }) =>
          Promise.resolve(
            options.where?.userId === 'user-1' &&
              matchesFindValue('active', options.where?.status)
              ? { id: 'goal-1', userId: 'user-1', status: 'active' }
              : null,
          ),
      ),
    };

    const service = new TrainingPlansService(
      planRepository as any,
      sessionRepository as any,
      goalRepository as any,
      {} as any,
      {} as any,
      { isConfigured: () => false } as any,
      new AiProviderStateService(fakeRedis() as any),
      {} as any,
      {} as any,
      {} as any,
      fakeRedis() as any,
    );

    return {
      service,
      planRepository,
      goalRepository,
      manager,
      get state() {
        return state;
      },
    };
  }

  const PAST_WEEK = '2026-09-07T00:00:00.000Z';
  const NEXT_WEEK = '2026-09-14T00:00:00.000Z';

  it('remove todos os planos da meta com sessões e revisões em cascata', async () => {
    const past = seedPlan('plan-past', 'user-1', 'goal-1', PAST_WEEK);
    const future = seedPlan('plan-future', 'user-1', 'goal-1', NEXT_WEEK);
    const mocks = createCascadeMocks({
      plans: [past.plan, future.plan],
      sessions: [past.session, future.session],
      reviews: [past.review, future.review],
    });

    await mocks.service.deletePlansForGoal(
      'user-1',
      'goal-1',
      mocks.manager as any,
    );

    expect(mocks.manager.getRepository).toHaveBeenCalledWith(TrainingPlan);
    expect(mocks.state).toEqual({ plans: [], sessions: [], reviews: [] });
  });

  it('não devolve plano removido em findAll nem em findByWeek', async () => {
    const past = seedPlan('plan-past', 'user-1', 'goal-1', PAST_WEEK);
    const future = seedPlan('plan-future', 'user-1', 'goal-1', NEXT_WEEK);
    const mocks = createCascadeMocks({
      plans: [past.plan, future.plan],
      sessions: [past.session, future.session],
      reviews: [past.review, future.review],
    });

    expect(await mocks.service.findAll('user-1')).toHaveLength(2);
    expect(await mocks.service.findByWeek('user-1', PAST_WEEK)).not.toBeNull();

    await mocks.service.deletePlansForGoal(
      'user-1',
      'goal-1',
      mocks.manager as any,
    );

    await expect(mocks.service.findAll('user-1')).resolves.toEqual([]);
    await expect(
      mocks.service.findByWeek('user-1', PAST_WEEK),
    ).resolves.toBeNull();
  });

  it('remove só planos do usuário e da meta informados', async () => {
    const targetPast = seedPlan(
      'plan-target-past',
      'user-1',
      'goal-1',
      PAST_WEEK,
    );
    const targetNext = seedPlan(
      'plan-target-next',
      'user-1',
      'goal-1',
      NEXT_WEEK,
    );
    const otherGoal = seedPlan(
      'plan-other-goal',
      'user-1',
      'goal-2',
      PAST_WEEK,
    );
    const otherUser = seedPlan(
      'plan-other-user',
      'user-2',
      'goal-1',
      PAST_WEEK,
    );
    const mocks = createCascadeMocks({
      plans: [targetPast.plan, targetNext.plan, otherGoal.plan, otherUser.plan],
      sessions: [
        targetPast.session,
        targetNext.session,
        otherGoal.session,
        otherUser.session,
      ],
      reviews: [
        targetPast.review,
        targetNext.review,
        otherGoal.review,
        otherUser.review,
      ],
    });

    await mocks.service.deletePlansForGoal(
      'user-1',
      'goal-1',
      mocks.manager as any,
    );

    expect(mocks.state.plans.map((item) => item.id)).toEqual([
      'plan-other-goal',
      'plan-other-user',
    ]);
    expect(mocks.state.sessions.map((item) => item.id)).toEqual([
      'session-plan-other-goal',
      'session-plan-other-user',
    ]);
    expect(mocks.state.reviews.map((item) => item.id)).toEqual([
      'review-plan-other-goal',
      'review-plan-other-user',
    ]);
  });
});

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await */
describe('TrainingPlansService — Calibração do plano (F07-T05)', () => {
  const WEEK1_DATE = new Date(2026, 8, 7, 0, 0, 0); // seg 07/09/2026
  const WEEK2_DATE = new Date(2026, 8, 14, 0, 0, 0); // seg 14/09/2026
  const NOW_OPEN = new Date(2026, 8, 10, 12, 0, 0); // qui na semana 1
  const NOW_AFTER_WEEK1 = new Date(2026, 8, 15, 12, 0, 0); // ter após domingo
  const PACES = {
    easy: 380,
    recovery: 420,
    threshold: 350,
    interval: 330,
    rep: 310,
    goal: 345,
  };

  function calSession(
    id: string,
    planId: string,
    day: string,
    dayOrder: number,
    type: string,
    plannedDistance: number,
    plannedPace: number,
    extra: Partial<TrainingSession> = {},
  ): TrainingSession {
    return {
      id,
      planId,
      day,
      dayOrder,
      type,
      plannedDistance,
      plannedPace,
      notes: `nota ${id}`,
      completed: false,
      ...extra,
    } as TrainingSession;
  }

  function defaultWeek1Sessions(planId = 'plan-cal-week1'): TrainingSession[] {
    return [
      calSession('w1-seg', planId, 'Seg', 0, 'easy', 5000, 380, {
        completed: true,
      }),
      calSession('w1-ter', planId, 'Ter', 1, 'tempo', 6000, 400, {
        completed: true,
      }),
      calSession('w1-qua', planId, 'Qua', 2, 'rest', 0, 0),
      calSession('w1-qui', planId, 'Qui', 3, 'easy', 5000, 380),
      calSession('w1-sex', planId, 'Sex', 4, 'rest', 0, 0),
      calSession('w1-sab', planId, 'Sáb', 5, 'long_run', 9000, 400),
      calSession('w1-dom', planId, 'Dom', 6, 'rest', 0, 0),
    ];
  }

  function defaultWeek2Sessions(planId = 'plan-cal-week2'): TrainingSession[] {
    return [
      calSession('w2-seg', planId, 'Seg', 0, 'easy', 4000, 420, {
        notes: 'fácil antigo',
      }),
      calSession('w2-ter', planId, 'Ter', 1, 'interval', 5000, 400, {
        notes: 'intervalado antigo',
      }),
      calSession('w2-qua', planId, 'Qua', 2, 'rest', 0, 0, {
        notes: 'descanso antigo',
      }),
      calSession('w2-qui', planId, 'Qui', 3, 'easy', 3000, 420, {
        notes: 'fácil antigo',
      }),
      calSession('w2-sex', planId, 'Sex', 4, 'tempo', 4500, 395, {
        notes: 'tempo antigo',
      }),
      calSession('w2-sab', planId, 'Sáb', 5, 'long_run', 8000, 430, {
        notes: 'longão antigo',
      }),
      calSession('w2-dom', planId, 'Dom', 6, 'recovery', 2500, 440, {
        notes: 'recuperação antiga',
      }),
    ];
  }

  function makeCalibrationGoal(overrides: Partial<Goal> = {}): Goal {
    return {
      id: 'goal-cal-1',
      userId: 'user-1',
      title: '10 km de teste',
      targetDistance: 10000,
      targetDate: new Date(2026, 11, 6, 15, 0, 0).toISOString(),
      discipline: 'Corrida de rua',
      currentProgress: 0,
      status: 'active',
      runDays: ['Seg', 'Ter', 'Qui', 'Sáb'],
      longRunDay: 'Sáb',
      daysPerWeek: 4,
      threeKmTime: 1080,
      threeKmVerifiedAt: new Date(2026, 8, 8, 10, 0, 0),
      targetTime: 3000,
      milestones: [],
      ...overrides,
    } as Goal;
  }

  function makeCalibrationProfile(
    overrides: Partial<AthleteProfile> = {},
  ): AthleteProfile {
    return makeProfile({
      level: 'intermediate',
      hasData: false,
      recentWeeklyKm: 0,
      peakWeeklyKm: 0,
      longestRunKm: 0,
      runsPerWeek: 0,
      pattern: emptyTrainingPattern(),
      recentBestEfforts: [],
      recentLongest90dKm: 0,
      referenceLongestKm: 0,
      recentForm: {
        windowStart: '2026-08-17T03:00:00.000Z',
        windowEnd: '2026-09-07T03:00:00.000Z',
        weeks: 3,
        hasData: false,
        runs: 0,
        weeklyKm: 0,
        peakWeeklyKm: 0,
        runsPerWeek: 0,
        longestKm: 0,
      },
      ...overrides,
    });
  }

  function makeCalibrationPlans(
    opts: {
      week1Sessions?: TrainingSession[];
      week2Sessions?: TrainingSession[];
      week2FrozenAt?: Date | null;
      week1Id?: string;
    } = {},
  ): TrainingPlan[] {
    const week1Id = opts.week1Id ?? 'plan-cal-week1';
    const week1 = {
      id: week1Id,
      userId: 'user-1',
      goalId: 'goal-cal-1',
      weekStart: WEEK1_DATE.toISOString(),
      plannedWeeklyKm: 15000,
      frozenAt: null,
      sessions: opts.week1Sessions ?? defaultWeek1Sessions(week1Id),
    } as TrainingPlan;
    const week2 = {
      id: 'plan-cal-week2',
      userId: 'user-1',
      goalId: 'goal-cal-1',
      weekStart: WEEK2_DATE.toISOString(),
      plannedWeeklyKm: 30000,
      frozenAt: opts.week2FrozenAt ?? null,
      sessions: opts.week2Sessions ?? defaultWeek2Sessions('plan-cal-week2'),
    } as TrainingPlan;
    return [week1, week2];
  }

  function calibrationRow(
    id: string,
    planId: string,
    overrides: Partial<PlanCalibration> = {},
  ): PlanCalibration {
    return {
      id,
      userId: 'user-1',
      planId,
      weekStart: WEEK1_DATE.toISOString(),
      status: 'partial',
      content: {
        summary: 'proposta',
        changes: {
          paces: { before: PACES, after: PACES },
          weeks: [],
        },
      },
      inputHash: 'hash-antigo',
      generatedAt: new Date(2026, 8, 9, 12, 0, 0),
      finalizedAt: null,
      decidedAt: null,
      decisionReason: null,
      ...overrides,
    } as PlanCalibration;
  }

  interface HarnessOptions {
    goal?: Goal | null;
    plans?: TrainingPlan[];
    calibrations?: PlanCalibration[];
    profile?: AthleteProfile;
    linkedActivities?: Activity[];
    now?: Date;
    redis?: ReturnType<typeof fakeRedis>;
  }

  function calibrationHarness(options: HarnessOptions = {}) {
    const goal =
      options.goal === undefined ? makeCalibrationGoal() : options.goal;
    const plans = options.plans ?? makeCalibrationPlans();
    const profile = options.profile ?? makeCalibrationProfile();
    const redis = options.redis ?? fakeRedis();
    const rows = (options.calibrations ?? []).map((row) => ({ ...row }));
    let rowCounter = 0;
    let sessionCounter = 0;

    const calibrationRepository: any = {
      rows,
      create: jest.fn((data: Partial<PlanCalibration>) => ({
        ...data,
        id:
          data.id ??
          `01900000-0000-7000-8000-${String(++rowCounter).padStart(12, '0')}`,
      })),
      save: jest.fn(async (row: PlanCalibration) => {
        const index = rows.findIndex(
          (item) => item.id === row.id && item.userId === row.userId,
        );
        if (index >= 0) rows[index] = { ...row };
        else rows.push({ ...row });
        return row;
      }),
      findOne: jest.fn(async (query: any) => {
        const where = query?.where ?? {};
        return (
          rows.find((row) =>
            Object.entries(where).every(
              ([key, value]) =>
                (row as unknown as Record<string, unknown>)[key] === value,
            ),
          ) ?? null
        );
      }),
    };

    const withoutSessions = (plan: TrainingPlan): TrainingPlan => {
      const copy = { ...plan };
      delete (copy as Partial<TrainingPlan>).sessions;
      return copy;
    };
    const transactionPlanRepository: any = {
      find: jest.fn(async (query: any = {}) => {
        const where = query.where ?? {};
        return plans
          .filter(
            (plan) =>
              (!where.userId || plan.userId === where.userId) &&
              (!where.goalId || plan.goalId === where.goalId) &&
              (!where.id || plan.id === where.id),
          )
          .map(withoutSessions);
      }),
      findOne: jest.fn(async (query: any = {}) => {
        const where = query.where ?? {};
        const found = plans.find(
          (plan) =>
            (!where.id || plan.id === where.id) &&
            (!where.userId || plan.userId === where.userId) &&
            (!where.goalId || plan.goalId === where.goalId),
        );
        return found ? withoutSessions(found) : null;
      }),
      save: jest.fn(async (plan: TrainingPlan) => {
        const index = plans.findIndex((item) => item.id === plan.id);
        if (index >= 0) {
          const current = plans[index];
          const next = { ...current, ...plan, sessions: current.sessions };
          plans[index] = next;
          return next;
        }
        plans.push(plan);
        return plan;
      }),
    };
    const transactionSessionRepository: any = {
      find: jest.fn(async (query: any = {}) => {
        const planId = query.where?.planId;
        const plan = plans.find((item) => item.id === planId);
        return (plan?.sessions ?? []).map((session) => ({ ...session }));
      }),
      save: jest.fn(async (sessions: TrainingSession | TrainingSession[]) => {
        const list = Array.isArray(sessions) ? sessions : [sessions];
        for (const session of list) {
          const plan = plans.find((item) => item.id === session.planId);
          if (!plan) continue;
          plan.sessions = (plan.sessions ?? []).map((item) =>
            item.id === session.id ? { ...item, ...session } : item,
          );
        }
        return sessions;
      }),
    };

    const manager = {
      getRepository: jest.fn((entity: unknown) => {
        if (entity === PlanCalibration) return calibrationRepository;
        if (entity === TrainingPlan) return transactionPlanRepository;
        if (entity === TrainingSession) return transactionSessionRepository;
        throw new Error('repositório inesperado na transação');
      }),
      transaction: jest.fn(
        async <T>(callback: (entityManager: typeof manager) => Promise<T>) => {
          const rowsSnapshot = rows.map((row) => ({ ...row }));
          const plansSnapshot = plans.map((plan) => ({
            ...plan,
            sessions: (plan.sessions ?? []).map((session) => ({
              ...session,
            })),
          }));
          try {
            return await callback(manager);
          } catch (err) {
            rows.splice(0, rows.length, ...rowsSnapshot);
            plans.splice(0, plans.length, ...plansSnapshot);
            throw err;
          }
        },
      ),
    };
    calibrationRepository.manager = manager;

    const planRepository = {
      find: jest.fn(async (query: any = {}) => {
        const where = query.where ?? {};
        return plans.filter(
          (plan) =>
            (!where.userId || plan.userId === where.userId) &&
            (!where.goalId || plan.goalId === where.goalId),
        );
      }),
      findOne: jest.fn(async (query: any = {}) => {
        const where = query.where ?? {};
        return (
          plans.find(
            (plan) =>
              (!where.id || plan.id === where.id) &&
              (!where.userId || plan.userId === where.userId) &&
              (!where.goalId || plan.goalId === where.goalId) &&
              matchesWhere(plan, where),
          ) ?? null
        );
      }),
      create: jest.fn((data: Partial<TrainingPlan>) => ({ ...data })),
      save: jest.fn(async (plan: TrainingPlan) => plan),
      update: jest.fn(async () => undefined),
      delete: jest.fn(async () => undefined),
    };

    const sessionRepository = {
      create: jest.fn((data: Partial<TrainingSession>) => ({
        ...data,
        id: `gen-session-${++sessionCounter}`,
      })),
      save: jest.fn(
        async (sessions: TrainingSession | TrainingSession[]) => sessions,
      ),
      find: jest.fn(async () => [] as TrainingSession[]),
      findOne: jest.fn(async () => null),
      update: jest.fn(async () => undefined),
      delete: jest.fn(async () => undefined),
    };

    const goalRepository = {
      findOne: jest.fn(async (query: any = {}) => {
        if (!goal) return null;
        const where = query.where ?? {};
        if (where.id && where.id !== goal.id) return null;
        if (where.userId && where.userId !== goal.userId) return null;
        if (where.status && !matchesFindValue(goal.status, where.status))
          return null;
        return goal;
      }),
      find: jest.fn(async () => (goal ? [goal] : [])),
      update: jest.fn(async () => undefined),
      delete: jest.fn(async () => undefined),
    };

    const activityRepository = {
      find: jest.fn(async () => options.linkedActivities ?? []),
      findOne: jest.fn(async () => null),
    };

    const athleteProfileService = {
      build: jest.fn(async () => profile),
      getAge: jest.fn(async () => profile.age),
    };

    const aiService = {
      isConfigured: jest.fn(() => true),
      generatePlanReview: jest.fn(async () => null),
      generateWeeklyReview: jest.fn(async () => null),
    };

    const service = new TrainingPlansService(
      planRepository as any,
      sessionRepository as any,
      goalRepository as any,
      activityRepository as any,
      athleteProfileService as any,
      aiService as any,
      new AiProviderStateService(redis as any),
      {} as any,
      {} as any,
      calibrationRepository,
      redis as any,
    );

    return {
      service,
      goal,
      plans,
      profile,
      redis,
      rows,
      calibrationRepository,
      manager,
      transactionPlanRepository,
      transactionSessionRepository,
      planRepository,
      sessionRepository,
      goalRepository,
      activityRepository,
      athleteProfileService,
      aiService,
      now: options.now ?? NOW_OPEN,
    };
  }

  async function catchError(action: () => Promise<unknown>) {
    try {
      await action();
    } catch (err) {
      return err;
    }
    throw new Error('expected an error');
  }

  it('devolve no_plan sem meta ativa ou sem plano da semana 1', async () => {
    const withoutGoal = calibrationHarness({ goal: null });
    const noGoalView = await withoutGoal.service.getCalibration(
      'user-1',
      NOW_OPEN,
    );
    expect(noGoalView).toEqual({
      state: 'no_plan',
      weekStart: null,
      missingEvidence: null,
      applicable: false,
      calibration: null,
    });
    expect(withoutGoal.calibrationRepository.findOne).not.toHaveBeenCalled();

    const withoutPlans = calibrationHarness({ plans: [] });
    const noPlanView = await withoutPlans.service.getCalibration(
      'user-1',
      NOW_OPEN,
    );
    expect(noPlanView).toEqual({
      state: 'no_plan',
      weekStart: null,
      missingEvidence: null,
      applicable: false,
      calibration: null,
    });
    expect(withoutPlans.calibrationRepository.create).not.toHaveBeenCalled();
  });

  it('devolve not_started antes do início da semana 1', async () => {
    const harness = calibrationHarness();
    const view = await harness.service.getCalibration(
      'user-1',
      new Date(2026, 8, 1, 12, 0, 0),
    );

    expect(view).toEqual({
      state: 'not_started',
      weekStart: '2026-09-07',
      missingEvidence: null,
      applicable: false,
      calibration: null,
    });
    expect(harness.calibrationRepository.create).not.toHaveBeenCalled();
    expect(harness.calibrationRepository.save).not.toHaveBeenCalled();
  });

  it('devolve not_enough_evidence sem criar linha', async () => {
    const week1Sessions = [
      calSession('w1-seg', 'plan-cal-week1', 'Seg', 0, 'easy', 5000, 380, {
        completed: true,
      }),
      calSession('w1-ter', 'plan-cal-week1', 'Ter', 1, 'easy', 5000, 380),
      calSession('w1-qua', 'plan-cal-week1', 'Qua', 2, 'rest', 0, 0),
    ];
    const harness = calibrationHarness({
      plans: makeCalibrationPlans({ week1Sessions }),
    });

    const view = await harness.service.getCalibration('user-1', NOW_OPEN);

    expect(view).toEqual({
      state: 'not_enough_evidence',
      weekStart: '2026-09-07',
      missingEvidence: {
        benchmarkCompleted: false,
        completedSessions: 1,
        requiredSessions: 2,
      },
      applicable: false,
      calibration: null,
    });
    expect(harness.calibrationRepository.create).not.toHaveBeenCalled();
    expect(harness.calibrationRepository.save).not.toHaveBeenCalled();
    expect(harness.rows).toHaveLength(0);
  });

  it('devolve not_enough_evidence com benchmarkCompleted verdadeiro para Meta benchmarkBeforePlan verdadeira com menos de duas sessões concluídas', async () => {
    const week1Sessions = [
      calSession('w1-seg', 'plan-cal-week1', 'Seg', 0, 'easy', 5000, 380, {
        completed: true,
      }),
      calSession('w1-ter', 'plan-cal-week1', 'Ter', 1, 'easy', 5000, 380),
      calSession('w1-qua', 'plan-cal-week1', 'Qua', 2, 'rest', 0, 0),
    ];
    const harness = calibrationHarness({
      goal: makeCalibrationGoal({ benchmarkBeforePlan: true }),
      plans: makeCalibrationPlans({ week1Sessions }),
    });

    const view = await harness.service.getCalibration('user-1', NOW_OPEN);
    const retried = await harness.service.retryCalibration('user-1', NOW_OPEN);

    expect(view).toEqual({
      state: 'not_enough_evidence',
      weekStart: '2026-09-07',
      missingEvidence: {
        benchmarkCompleted: true,
        completedSessions: 1,
        requiredSessions: 2,
      },
      applicable: false,
      calibration: null,
    });
    expect(retried).toEqual(view);
    expect(harness.calibrationRepository.create).not.toHaveBeenCalled();
    expect(harness.calibrationRepository.save).not.toHaveBeenCalled();
  });

  it('não conta a Sessão de benchmark pré-Plano na Calibração do Plano novo', async () => {
    const prePlanBenchmark = {
      id: 'plan-pre-benchmark',
      userId: 'user-1',
      goalId: 'goal-cal-1',
      weekStart: '2026-08-31T00:00:00.000Z',
      kind: 'benchmark',
      supersededAt: new Date(2026, 8, 6, 12, 0, 0),
      plannedWeeklyKm: 4500,
      frozenAt: null,
      sessions: [
        calSession(
          'pre-bench',
          'plan-pre-benchmark',
          'Qua',
          2,
          'benchmark',
          4500,
          0,
          {
            completed: true,
          },
        ),
      ],
    } as TrainingPlan;
    const week1Sessions = [
      calSession('w1-seg', 'plan-cal-week1', 'Seg', 0, 'easy', 5000, 380, {
        completed: true,
      }),
      calSession('w1-ter', 'plan-cal-week1', 'Ter', 1, 'easy', 5000, 380),
      calSession('w1-qua', 'plan-cal-week1', 'Qua', 2, 'rest', 0, 0),
    ];
    const plans = [
      prePlanBenchmark,
      ...makeCalibrationPlans({ week1Sessions }),
    ];
    const harness = calibrationHarness({
      goal: makeCalibrationGoal({ benchmarkBeforePlan: true }),
      plans,
    });

    const view = await harness.service.getCalibration('user-1', NOW_OPEN);

    expect(view.state).toBe('not_enough_evidence');
    expect(view.weekStart).toBe('2026-09-07');
    expect(view.missingEvidence).toEqual({
      benchmarkCompleted: true,
      completedSessions: 1,
      requiredSessions: 2,
    });
    expect(harness.calibrationRepository.create).not.toHaveBeenCalled();
  });

  it('gera Calibração com duas sessões não-descanso concluídas na semana 1 do Plano novo', async () => {
    const week1Sessions = [
      calSession('w1-seg', 'plan-cal-week1', 'Seg', 0, 'easy', 5000, 380, {
        completed: true,
      }),
      calSession('w1-ter', 'plan-cal-week1', 'Ter', 1, 'interval', 5000, 330, {
        completed: true,
      }),
      calSession('w1-qua', 'plan-cal-week1', 'Qua', 2, 'rest', 0, 0),
    ];
    const harness = calibrationHarness({
      goal: makeCalibrationGoal({ benchmarkBeforePlan: true }),
      plans: makeCalibrationPlans({ week1Sessions }),
      profile: makeCalibrationProfile({ level: 'beginner' }),
    });

    const view = await harness.service.getCalibration('user-1', NOW_OPEN);

    expect(view.state).toBe('partial');
    expect(view.missingEvidence).toBeNull();
    expect(view.calibration).not.toBeNull();
    expect(harness.rows).toHaveLength(1);
  });

  it('preserva a Calibração legada para Meta benchmarkBeforePlan falsa', async () => {
    const benchmarkOnly = [
      calSession('w1-seg', 'plan-cal-week1', 'Seg', 0, 'benchmark', 6500, 330, {
        completed: true,
      }),
      calSession('w1-ter', 'plan-cal-week1', 'Ter', 1, 'easy', 5000, 380),
      calSession('w1-qua', 'plan-cal-week1', 'Qua', 2, 'rest', 0, 0),
    ];
    const legacyHarness = calibrationHarness({
      goal: makeCalibrationGoal({ benchmarkBeforePlan: false }),
      plans: makeCalibrationPlans({ week1Sessions: benchmarkOnly }),
    });
    const legacyView = await legacyHarness.service.getCalibration(
      'user-1',
      NOW_OPEN,
    );
    expect(legacyView.state).toBe('partial');
    expect(legacyHarness.rows).toHaveLength(1);

    const oneSession = [
      calSession('w1-seg', 'plan-cal-week1', 'Seg', 0, 'easy', 5000, 380, {
        completed: true,
      }),
      calSession('w1-ter', 'plan-cal-week1', 'Ter', 1, 'easy', 5000, 380),
      calSession('w1-qua', 'plan-cal-week1', 'Qua', 2, 'rest', 0, 0),
    ];
    const insufficient = calibrationHarness({
      goal: makeCalibrationGoal({ benchmarkBeforePlan: false }),
      plans: makeCalibrationPlans({ week1Sessions: oneSession }),
    });
    const insufficientView = await insufficient.service.getCalibration(
      'user-1',
      NOW_OPEN,
    );
    expect(insufficientView.state).toBe('not_enough_evidence');
    expect(insufficientView.missingEvidence).toEqual({
      benchmarkCompleted: false,
      completedSessions: 1,
      requiredSessions: 2,
    });
    expect(insufficient.calibrationRepository.create).not.toHaveBeenCalled();
  });

  it('cria Calibração com Benchmark concluído ou duas sessões concluídas independente do nível', async () => {
    const benchmarkOnly = [
      calSession('w1-seg', 'plan-cal-week1', 'Seg', 0, 'benchmark', 6500, 330, {
        completed: true,
      }),
      calSession('w1-ter', 'plan-cal-week1', 'Ter', 1, 'easy', 5000, 380),
      calSession('w1-qua', 'plan-cal-week1', 'Qua', 2, 'rest', 0, 0),
    ];

    for (const level of ['beginner', 'novice'] as const) {
      const harness = calibrationHarness({
        plans: makeCalibrationPlans({ week1Sessions: benchmarkOnly }),
        profile: makeCalibrationProfile({ level }),
      });
      const view = await harness.service.getCalibration('user-1', NOW_OPEN);
      expect(view.state).toBe('partial');
      expect(view.calibration).not.toBeNull();
      expect(harness.rows).toHaveLength(1);
      expect(harness.rows[0]).toMatchObject({
        userId: 'user-1',
        planId: 'plan-cal-week1',
        status: 'partial',
      });
    }

    for (const level of ['intermediate', 'advanced'] as const) {
      const harness = calibrationHarness({
        profile: makeCalibrationProfile({ level }),
      });
      const view = await harness.service.getCalibration('user-1', NOW_OPEN);
      expect(view.state).toBe('partial');
      expect(harness.rows).toHaveLength(1);
      expect(harness.rows[0].status).toBe('partial');
    }
  });

  it('gera Calibração determinística sem chamar IA usando a metodologia atual e o Benchmark verificado', async () => {
    const first = calibrationHarness();
    const firstView = await first.service.getCalibration('user-1', NOW_OPEN);
    const second = calibrationHarness();
    const secondView = await second.service.getCalibration('user-1', NOW_OPEN);

    expect(firstView.state).toBe('partial');
    expect(firstView.applicable).toBe(true);
    expect(firstView.calibration?.content).not.toBeNull();
    expect(firstView.calibration?.content).toEqual(
      secondView.calibration?.content,
    );

    const content = firstView.calibration!.content!;
    expect(content.summary).toContain('Sua Calibração do plano está pronta');
    expect(
      content.changes.weeks.every(
        (week) => week.weekStart !== WEEK1_DATE.toISOString(),
      ),
    ).toBe(true);
    expect(Object.keys(content.changes.paces.before).sort()).toEqual([
      'easy',
      'goal',
      'interval',
      'recovery',
      'rep',
      'threshold',
    ]);
    expect(content.changes.weeks.length).toBeGreaterThan(0);
    expect(
      content.changes.weeks[0].sessions.some(
        (item) =>
          Object.keys(item.changes).length > 0 && item.before && item.after,
      ),
    ).toBe(true);

    const startWeek = new Date(WEEK1_DATE.getTime());
    const totalWeeks = Math.max(
      Math.ceil(
        (new Date(first.goal.targetDate).getTime() - startWeek.getTime()) /
          (7 * 24 * 60 * 60 * 1000),
      ),
      1,
    );
    const expectedPaces = resolvePlanPaces({
      level: first.profile.level,
      targetDistanceMeters: first.goal.targetDistance,
      targetTime: first.goal.targetTime,
      totalWeeks,
      recentFormHasData: false,
      runBestEfforts: [],
      verifiedBenchmark: {
        timeSeconds: first.goal.threeKmTime,
        verifiedAt: (first.goal.threeKmVerifiedAt as Date).toISOString(),
      },
      benchmarkInconsistentMaintained: false,
      easyPaceDemonstrated: first.profile.pattern?.easyPace,
    }).paces;
    expect(content.changes.paces.after).toEqual(expectedPaces);

    expect(first.aiService.isConfigured).not.toHaveBeenCalled();
    expect(first.aiService.generatePlanReview).not.toHaveBeenCalled();
    expect(first.aiService.generateWeeklyReview).not.toHaveBeenCalled();
  });

  it('preserva semanas com frozenAt fora da proposta', async () => {
    const harness = calibrationHarness({
      plans: makeCalibrationPlans({
        week2FrozenAt: new Date(2026, 8, 10, 10, 0, 0),
      }),
    });

    const view = await harness.service.getCalibration('user-1', NOW_OPEN);

    expect(view.state).toBe('partial');
    expect(view.calibration!.content).not.toBeNull();
    expect(view.calibration!.content!.changes.weeks).toEqual([]);
    expect(view.applicable).toBe(false);
    expect(harness.planRepository.save).not.toHaveBeenCalled();
    expect(harness.sessionRepository.save).not.toHaveBeenCalled();
  });

  it('não altera plano nem Meta ao gerar a proposta', async () => {
    const harness = calibrationHarness();
    const plansSnapshot = JSON.stringify(harness.plans);
    const goalSnapshot = JSON.stringify(harness.goal);

    const view = await harness.service.getCalibration('user-1', NOW_OPEN);

    expect(view.state).toBe('partial');
    expect(JSON.stringify(harness.plans)).toBe(plansSnapshot);
    expect(JSON.stringify(harness.goal)).toBe(goalSnapshot);
    expect(harness.planRepository.save).not.toHaveBeenCalled();
    expect(harness.planRepository.update).not.toHaveBeenCalled();
    expect(harness.sessionRepository.save).not.toHaveBeenCalled();
    expect(harness.sessionRepository.update).not.toHaveBeenCalled();
    expect(harness.goalRepository.update).not.toHaveBeenCalled();
  });

  it('atualiza a mesma linha partial quando o hash muda e não recalcula com hash igual', async () => {
    const harness = calibrationHarness();
    const firstView = await harness.service.getCalibration('user-1', NOW_OPEN);
    const rowId = firstView.calibration!.id;
    const firstGeneratedAt = firstView.calibration!.generatedAt;
    const firstContent = JSON.stringify(firstView.calibration!.content);
    expect(harness.rows).toHaveLength(1);
    expect(harness.calibrationRepository.save).toHaveBeenCalledTimes(1);

    harness.calibrationRepository.save.mockClear();
    const sameView = await harness.service.getCalibration('user-1', NOW_OPEN);
    expect(sameView.calibration!.id).toBe(rowId);
    expect(sameView.calibration!.generatedAt).toBe(firstGeneratedAt);
    expect(JSON.stringify(sameView.calibration!.content)).toBe(firstContent);
    expect(harness.calibrationRepository.save).not.toHaveBeenCalled();
    expect(harness.rows).toHaveLength(1);

    harness.plans[1].sessions[0].plannedDistance = 3500;
    const nextNow = new Date(NOW_OPEN.getTime() + 60 * 60 * 1000);
    const changedView = await harness.service.getCalibration('user-1', nextNow);
    expect(changedView.calibration!.id).toBe(rowId);
    expect(changedView.calibration!.status).toBe('partial');
    expect(changedView.calibration!.generatedAt).toBe(nextNow.toISOString());
    expect(harness.calibrationRepository.save).toHaveBeenCalledTimes(1);
    expect(harness.rows).toHaveLength(1);
    expect(harness.rows[0].id).toBe(rowId);
  });

  it('finaliza uma vez na primeira leitura após o domingo e não atualiza mais', async () => {
    const harness = calibrationHarness();
    const partial = await harness.service.getCalibration('user-1', NOW_OPEN);
    const rowId = partial.calibration!.id;
    harness.calibrationRepository.save.mockClear();

    const finalView = await harness.service.getCalibration(
      'user-1',
      NOW_AFTER_WEEK1,
    );
    expect(finalView.state).toBe('final');
    expect(finalView.calibration!.id).toBe(rowId);
    expect(finalView.calibration!.status).toBe('final');
    expect(finalView.calibration!.finalizedAt).toBe(
      NOW_AFTER_WEEK1.toISOString(),
    );
    expect(harness.calibrationRepository.save).toHaveBeenCalledTimes(1);
    const finalizedContent = JSON.stringify(finalView.calibration!.content);
    const finalizedAt = finalView.calibration!.finalizedAt;

    harness.calibrationRepository.save.mockClear();
    harness.plans[1].sessions[0].plannedDistance = 9000;
    harness.goal.targetTime = 2800;
    const later = new Date(NOW_AFTER_WEEK1.getTime() + 24 * 60 * 60 * 1000);
    const laterView = await harness.service.getCalibration('user-1', later);
    expect(laterView.state).toBe('final');
    expect(laterView.calibration!.id).toBe(rowId);
    expect(laterView.calibration!.finalizedAt).toBe(finalizedAt);
    expect(JSON.stringify(laterView.calibration!.content)).toBe(
      finalizedContent,
    );
    expect(harness.calibrationRepository.save).not.toHaveBeenCalled();

    // Primeira leitura já depois do domingo cria direto o retrato final.
    const fresh = calibrationHarness();
    const directFinal = await fresh.service.getCalibration(
      'user-1',
      NOW_AFTER_WEEK1,
    );
    expect(directFinal.state).toBe('final');
    expect(directFinal.calibration!.finalizedAt).toBe(
      NOW_AFTER_WEEK1.toISOString(),
    );
    expect(fresh.rows[0].status).toBe('final');
  });

  it('grava failed com content nulo quando a geração falha', async () => {
    const harness = calibrationHarness();
    harness.athleteProfileService.build.mockRejectedValueOnce(
      new Error('falha na geração'),
    );

    const failedView = await harness.service.getCalibration('user-1', NOW_OPEN);

    expect(failedView.state).toBe('failed');
    expect(failedView.applicable).toBe(false);
    expect(failedView.calibration).not.toBeNull();
    expect(failedView.calibration!.status).toBe('failed');
    expect(failedView.calibration!.content).toBeNull();
    expect(harness.rows).toHaveLength(1);
    expect(harness.rows[0]).toMatchObject({
      status: 'failed',
      content: null,
      inputHash: null,
    });

    harness.calibrationRepository.save.mockClear();
    harness.athleteProfileService.build.mockClear();
    const again = await harness.service.getCalibration('user-1', NOW_OPEN);
    expect(again.state).toBe('failed');
    expect(again.calibration!.content).toBeNull();
    expect(harness.calibrationRepository.save).not.toHaveBeenCalled();
  });

  it('retry rejeita trava ocupada, tolera Redis fora e libera a trava ao fim', async () => {
    const noRowBusy = calibrationHarness();
    await noRowBusy.redis.setNx(
      'plan-calibration:attempt:plan-cal-week1',
      'ocupada',
      60,
    );
    const noRowBusyView = await noRowBusy.service.getCalibration(
      'user-1',
      NOW_OPEN,
    );
    expect(noRowBusyView.state).toBe('failed');
    expect(noRowBusyView.missingEvidence).toBeNull();
    expect(noRowBusyView.calibration).toBeNull();
    expect(noRowBusy.calibrationRepository.save).not.toHaveBeenCalled();

    const failedRow = calibrationRow(
      '01900000-0000-7000-8000-000000000021',
      'plan-cal-week1',
      {
        status: 'failed',
        content: null,
        inputHash: null,
        generatedAt: null,
        finalizedAt: null,
      },
    );

    // Trava ocupada: devolve a visão atual sem gerar.
    const busyHarness = calibrationHarness({ calibrations: [failedRow] });
    await busyHarness.redis.setNx(
      'plan-calibration:attempt:plan-cal-week1',
      'ocupada',
      60,
    );
    const busyView = await busyHarness.service.retryCalibration(
      'user-1',
      NOW_OPEN,
    );
    expect(busyView.state).toBe('failed');
    expect(busyView.calibration!.id).toBe(failedRow.id);
    expect(busyHarness.athleteProfileService.build).not.toHaveBeenCalled();
    expect(busyHarness.calibrationRepository.save).not.toHaveBeenCalled();

    // Redis fora: tolera e gera mesmo assim, sem falhar ao liberar.
    const redisDownHarness = calibrationHarness({ calibrations: [failedRow] });
    redisDownHarness.redis.setNx.mockRejectedValueOnce(new Error('redis fora'));
    redisDownHarness.redis.del.mockRejectedValueOnce(new Error('redis fora'));
    const retried = await redisDownHarness.service.retryCalibration(
      'user-1',
      NOW_OPEN,
    );
    expect(retried.state).toBe('partial');
    expect(retried.calibration!.id).toBe(failedRow.id);
    expect(retried.calibration!.content).not.toBeNull();
    expect(redisDownHarness.redis.setNx).toHaveBeenCalledWith(
      'plan-calibration:attempt:plan-cal-week1',
      expect.any(String),
      60,
    );
    expect(redisDownHarness.redis.del).toHaveBeenCalledWith(
      'plan-calibration:attempt:plan-cal-week1',
    );
    expect(redisDownHarness.rows).toHaveLength(1);
    expect(redisDownHarness.rows[0].status).toBe('partial');

    // Caminho normal: a trava é liberada ao fim.
    const normalHarness = calibrationHarness({ calibrations: [failedRow] });
    const done = await normalHarness.service.retryCalibration(
      'user-1',
      NOW_OPEN,
    );
    expect(done.state).toBe('partial');
    expect(normalHarness.redis.setNx).toHaveBeenCalledWith(
      'plan-calibration:attempt:plan-cal-week1',
      expect.any(String),
      60,
    );
    expect(normalHarness.redis.del).toHaveBeenCalledWith(
      'plan-calibration:attempt:plan-cal-week1',
    );
    expect(
      await normalHarness.redis.get('plan-calibration:attempt:plan-cal-week1'),
    ).toBeNull();
  });

  it('rejeita Calibração com motivo opcional e grava rejected/decidedAt sem tocar sessões', async () => {
    const row = calibrationRow(
      '01900000-0000-7000-8000-000000000031',
      'plan-cal-week1',
    );
    const harness = calibrationHarness({ calibrations: [row] });
    const contentSnapshot = JSON.stringify(row.content);

    const view = await harness.service.decideCalibration(
      'user-1',
      row.id,
      'rejected',
      '  Lesão no joelho  ',
      NOW_OPEN,
    );

    expect(view.state).toBe('rejected');
    expect(view.weekStart).toBe('2026-09-07');
    expect(view.applicable).toBe(false);
    expect(view.calibration).toMatchObject({
      id: row.id,
      status: 'rejected',
      content: row.content,
      decision: {
        decision: 'rejected',
        reason: 'Lesão no joelho',
        decidedAt: NOW_OPEN.toISOString(),
      },
    });
    expect(harness.rows[0]).toMatchObject({
      status: 'rejected',
      decisionReason: 'Lesão no joelho',
      decidedAt: NOW_OPEN,
    });
    expect(JSON.stringify(harness.rows[0].content)).toBe(contentSnapshot);
    expect(harness.manager.transaction).toHaveBeenCalledTimes(1);
    expect(harness.calibrationRepository.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: row.id, userId: 'user-1' },
        lock: { mode: 'pessimistic_write' },
      }),
    );
    expect(harness.planRepository.save).not.toHaveBeenCalled();
    expect(harness.planRepository.update).not.toHaveBeenCalled();
    expect(harness.sessionRepository.save).not.toHaveBeenCalled();
    expect(harness.sessionRepository.update).not.toHaveBeenCalled();

    for (const reason of [undefined, '   ']) {
      const optionalHarness = calibrationHarness({
        calibrations: [
          {
            ...row,
            id: `01900000-0000-7000-8000-00000000003${reason === undefined ? '2' : '3'}`,
            status: 'partial',
            decidedAt: null,
            decisionReason: null,
          },
        ],
      });
      const optionalRow = optionalHarness.rows[0];
      const optionalView = await optionalHarness.service.decideCalibration(
        'user-1',
        optionalRow.id,
        'rejected',
        reason,
        NOW_OPEN,
      );
      expect(optionalView.calibration!.decision).toEqual({
        decision: 'rejected',
        reason: null,
        decidedAt: NOW_OPEN.toISOString(),
      });
      expect(optionalHarness.rows[0].decisionReason).toBeNull();
    }
  });

  it('escopa decisão por id e userId e devolve CALIBRATION_NOT_FOUND', async () => {
    const otherUserRow = calibrationRow(
      '01900000-0000-7000-8000-000000000041',
      'plan-cal-week1',
      { userId: 'user-2' },
    );
    const harness = calibrationHarness({ calibrations: [otherUserRow] });

    for (const calibrationId of [
      otherUserRow.id,
      '01900000-0000-7000-8000-000000000099',
      'nao-uuid',
    ]) {
      for (const decision of ['rejected', 'applied']) {
        const err = await catchError(() =>
          harness.service.decideCalibration(
            'user-1',
            calibrationId,
            decision,
            undefined,
            NOW_OPEN,
          ),
        );
        expect(err.getStatus()).toBe(404);
        expect(err.getResponse()).toMatchObject({
          code: 'CALIBRATION_NOT_FOUND',
        });
      }
    }
    expect(harness.rows[0].status).toBe('partial');
    expect(harness.calibrationRepository.save).not.toHaveBeenCalled();

    const invalidOtherUser = await catchError(() =>
      harness.service.decideCalibration(
        'user-1',
        otherUserRow.id,
        'applied',
        123,
        NOW_OPEN,
      ),
    );
    expect(invalidOtherUser.getStatus()).toBe(404);
    expect(invalidOtherUser.getResponse()).toMatchObject({
      code: 'CALIBRATION_NOT_FOUND',
    });
  });

  it('recusa decisão repetida com CALIBRATION_DECIDED e estado sem proposta com CALIBRATION_NOT_READY', async () => {
    const decidedRow = calibrationRow(
      '01900000-0000-7000-8000-000000000051',
      'plan-cal-week1',
      {
        status: 'rejected',
        decidedAt: new Date(2026, 8, 9, 12, 0, 0),
        decisionReason: 'já recusada',
      },
    );
    const decidedHarness = calibrationHarness({ calibrations: [decidedRow] });
    const decidedErr = await catchError(() =>
      decidedHarness.service.decideCalibration(
        'user-1',
        decidedRow.id,
        'rejected',
        undefined,
        NOW_OPEN,
      ),
    );
    expect(decidedErr.getStatus()).toBe(400);
    expect(decidedErr.getResponse()).toMatchObject({
      code: 'CALIBRATION_DECIDED',
    });

    const appliedRow = calibrationRow(
      '01900000-0000-7000-8000-000000000052',
      'plan-cal-week1',
      { status: 'applied' },
    );
    const appliedHarness = calibrationHarness({ calibrations: [appliedRow] });
    const appliedErr = await catchError(() =>
      appliedHarness.service.decideCalibration(
        'user-1',
        appliedRow.id,
        'rejected',
        undefined,
        NOW_OPEN,
      ),
    );
    expect(appliedErr.getResponse()).toMatchObject({
      code: 'CALIBRATION_DECIDED',
    });

    for (const row of [
      calibrationRow('01900000-0000-7000-8000-000000000053', 'plan-cal-week1', {
        status: 'failed',
        content: null,
      }),
      calibrationRow('01900000-0000-7000-8000-000000000054', 'plan-cal-week1', {
        status: 'partial',
        content: null,
      }),
    ]) {
      const harness = calibrationHarness({ calibrations: [row] });
      const err = await catchError(() =>
        harness.service.decideCalibration(
          'user-1',
          row.id,
          'rejected',
          undefined,
          NOW_OPEN,
        ),
      );
      expect(err.getStatus()).toBe(400);
      expect(err.getResponse()).toMatchObject({
        code: 'CALIBRATION_NOT_READY',
      });
      expect(harness.calibrationRepository.save).not.toHaveBeenCalled();
    }
  });

  it('recusa plano não vigente ou sem sessão futura com CALIBRATION_NOT_APPLICABLE', async () => {
    const row = calibrationRow(
      '01900000-0000-7000-8000-000000000061',
      'plan-cal-week1',
    );

    const noGoal = calibrationHarness({ calibrations: [row], goal: null });
    const noGoalErr = await catchError(() =>
      noGoal.service.decideCalibration(
        'user-1',
        row.id,
        'rejected',
        undefined,
        NOW_OPEN,
      ),
    );
    expect(noGoalErr.getStatus()).toBe(400);
    expect(noGoalErr.getResponse()).toMatchObject({
      code: 'CALIBRATION_NOT_APPLICABLE',
    });

    const oldPlanRow = calibrationRow(
      '01900000-0000-7000-8000-000000000062',
      'plan-velho',
    );
    const oldPlan = calibrationHarness({ calibrations: [oldPlanRow] });
    const oldPlanErr = await catchError(() =>
      oldPlan.service.decideCalibration(
        'user-1',
        oldPlanRow.id,
        'rejected',
        undefined,
        NOW_OPEN,
      ),
    );
    expect(oldPlanErr.getResponse()).toMatchObject({
      code: 'CALIBRATION_NOT_APPLICABLE',
    });

    const noFuture = calibrationHarness({ calibrations: [row] });
    const noFutureErr = await catchError(() =>
      noFuture.service.decideCalibration(
        'user-1',
        row.id,
        'rejected',
        undefined,
        new Date(2027, 0, 10, 12, 0, 0),
      ),
    );
    expect(noFutureErr.getStatus()).toBe(400);
    expect(noFutureErr.getResponse()).toMatchObject({
      code: 'CALIBRATION_NOT_APPLICABLE',
    });
    expect(noFuture.rows[0].status).toBe('partial');
  });

  it('aplica a Calibração em transação com trava plano → sessões e só em sessões alvo', async () => {
    const row = calibrationRow(
      '01900000-0000-7000-8000-000000000081',
      'plan-cal-week1',
    );
    const week2Sessions = defaultWeek2Sessions().map((session) =>
      session.id === 'w2-sex'
        ? { ...session, completed: true, notes: 'feito' }
        : session,
    );
    const harness = calibrationHarness({
      calibrations: [row],
      plans: makeCalibrationPlans({ week2Sessions }),
    });
    const week1Snapshot = JSON.stringify(harness.plans[0].sessions);
    const restSnapshot = JSON.stringify(
      harness.plans[1].sessions.find((session) => session.id === 'w2-qua'),
    );
    const completedSnapshot = JSON.stringify(
      harness.plans[1].sessions.find((session) => session.id === 'w2-sex'),
    );
    const beforeTarget = harness.plans[1].sessions.find(
      (session) => session.id === 'w2-seg',
    )!;
    const beforeTargetSnapshot = JSON.stringify(beforeTarget);

    const view = await harness.service.decideCalibration(
      'user-1',
      row.id,
      'applied',
      undefined,
      NOW_OPEN,
    );

    expect(view.state).toBe('applied');
    expect(view.applicable).toBe(false);
    expect(view.calibration!.status).toBe('applied');
    expect(view.calibration!.decision).toEqual({
      decision: 'applied',
      reason: null,
      decidedAt: NOW_OPEN.toISOString(),
    });
    expect(harness.manager.transaction).toHaveBeenCalledTimes(1);
    expect(harness.calibrationRepository.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: row.id, userId: 'user-1' },
        lock: { mode: 'pessimistic_write' },
      }),
    );
    const planLocks =
      harness.transactionPlanRepository.findOne.mock.calls.filter(
        ([query]) => query?.lock?.mode === 'pessimistic_write',
      );
    expect(planLocks).toHaveLength(2);
    expect(planLocks[0][0]).toMatchObject({
      where: { id: 'plan-cal-week1', userId: 'user-1' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(planLocks[0][0].relations).toBeUndefined();
    expect(planLocks[1][0]).toMatchObject({
      where: { id: 'plan-cal-week2', userId: 'user-1' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(planLocks[1][0].relations).toBeUndefined();
    const calOrder =
      harness.calibrationRepository.findOne.mock.invocationCallOrder[0];
    const planLockOrder =
      harness.transactionPlanRepository.findOne.mock.invocationCallOrder;
    const sessionOrder =
      harness.transactionSessionRepository.find.mock.invocationCallOrder[0];
    expect(calOrder).toBeLessThan(planLockOrder[0]);
    expect(planLockOrder[0]).toBeLessThan(planLockOrder[1]);
    expect(planLockOrder[1]).toBeLessThan(sessionOrder);

    expect(JSON.stringify(harness.plans[0].sessions)).toBe(week1Snapshot);
    expect(
      JSON.stringify(
        harness.plans[1].sessions.find((session) => session.id === 'w2-qua'),
      ),
    ).toBe(restSnapshot);
    expect(
      JSON.stringify(
        harness.plans[1].sessions.find((session) => session.id === 'w2-sex'),
      ),
    ).toBe(completedSnapshot);
    expect(
      JSON.stringify(
        harness.plans[1].sessions.find((session) => session.id === 'w2-seg'),
      ),
    ).not.toBe(beforeTargetSnapshot);
    const saved = harness.transactionSessionRepository.save.mock.calls.flatMap(
      ([arg]: [TrainingSession | TrainingSession[]]) =>
        Array.isArray(arg) ? arg : [arg],
    );
    expect(saved.length).toBeGreaterThan(0);
    expect(
      saved.every(
        (session: TrainingSession) =>
          !['w1-seg', 'w1-ter', 'w2-qua', 'w2-sex'].includes(session.id),
      ),
    ).toBe(true);
  });

  it('preserva dia, tipo, conclusão, vínculo e campos realizados ao aplicar o diff', async () => {
    const matchedAt = new Date(2026, 8, 9, 10, 0, 0);
    const week2Sessions = defaultWeek2Sessions().map((session) =>
      session.id === 'w2-seg'
        ? {
            ...session,
            activityId: 'act-x',
            actualDistance: 4100,
            actualPace: 410,
            actualMovingTime: 1681,
            matchScore: 0.8,
            matchMethod: 'auto',
            matchedAt,
          }
        : session,
    );
    const row = calibrationRow(
      '01900000-0000-7000-8000-000000000082',
      'plan-cal-week1',
    );
    const harness = calibrationHarness({
      calibrations: [row],
      plans: makeCalibrationPlans({ week2Sessions }),
    });
    const before = harness.plans[1].sessions.find(
      (session) => session.id === 'w2-seg',
    )!;
    const beforeSnapshot = JSON.stringify(before);

    await harness.service.decideCalibration(
      'user-1',
      row.id,
      'applied',
      undefined,
      NOW_OPEN,
    );

    const after = harness.plans[1].sessions.find(
      (session) => session.id === 'w2-seg',
    )!;
    expect(JSON.stringify(after)).not.toBe(beforeSnapshot);
    expect(after).toMatchObject({
      id: 'w2-seg',
      planId: 'plan-cal-week2',
      day: 'Seg',
      dayOrder: 0,
      type: 'easy',
      completed: false,
      activityId: 'act-x',
      actualDistance: 4100,
      actualPace: 410,
      actualMovingTime: 1681,
      matchScore: 0.8,
      matchMethod: 'auto',
      matchedAt,
    });
  });

  it('recalcula o pacote no estado atual antes de aplicar', async () => {
    const expectedHarness = calibrationHarness();
    const expectedView = await expectedHarness.service.getCalibration(
      'user-1',
      NOW_OPEN,
    );
    const expectedWeeks = expectedView.calibration!.content!.changes.weeks;
    expect(expectedWeeks.length).toBeGreaterThan(0);

    const staleContent = {
      summary: 'proposta antiga',
      changes: {
        paces: { before: PACES, after: PACES },
        weeks: [
          {
            weekStart: WEEK2_DATE.toISOString(),
            plannedKmBefore: 30,
            plannedKmAfter: 99,
            longRunKmBefore: 8,
            longRunKmAfter: 99,
            sessions: [
              {
                sessionId: 'w2-seg',
                day: 'Seg',
                type: 'easy',
                before: {
                  type: 'easy',
                  day: 'Seg',
                  plannedDistance: 4000,
                  plannedPace: 420,
                  notes: 'fácil antigo',
                },
                after: {
                  type: 'easy',
                  day: 'Seg',
                  plannedDistance: 99999,
                  plannedPace: 420,
                  notes: 'fácil antigo',
                },
                changes: { plannedDistance: 99999 },
              },
            ],
          },
        ],
      },
    };
    const row = calibrationRow(
      '01900000-0000-7000-8000-000000000083',
      'plan-cal-week1',
      { content: staleContent },
    );
    const harness = calibrationHarness({ calibrations: [row] });

    await harness.service.decideCalibration(
      'user-1',
      row.id,
      'applied',
      undefined,
      NOW_OPEN,
    );

    expect(harness.athleteProfileService.build).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ id: 'goal-cal-1' }),
      NOW_OPEN,
      { recentOnly: true },
    );
    for (const week of expectedWeeks) {
      const plan = harness.plans.find(
        (item) => item.weekStart === week.weekStart,
      )!;
      for (const diff of week.sessions) {
        const applied = plan.sessions.find(
          (session) => session.id === diff.sessionId,
        )!;
        expect(applied.plannedDistance).toBe(diff.after.plannedDistance);
        expect(applied.plannedPace).toBe(diff.after.plannedPace);
        expect(applied.notes ?? null).toBe(diff.after.notes);
      }
    }
    expect(
      harness.plans[1].sessions.find((session) => session.id === 'w2-seg')
        ?.plannedDistance,
    ).not.toBe(99999);
  });

  it('recalcula paces, volume, longão e qualidade nas semanas futuras com idade e guarda', async () => {
    const ageProfile = makeCalibrationProfile({ age: 13 });
    const makeAgePlans = () =>
      makeCalibrationPlans({
        week2Sessions: defaultWeek2Sessions().map((session) =>
          session.id === 'w2-sex'
            ? { ...session, type: 'rest', plannedDistance: 0, plannedPace: 0 }
            : session,
        ),
      });
    const expectedHarness = calibrationHarness({
      profile: ageProfile,
      plans: makeAgePlans(),
    });
    const expectedView = await expectedHarness.service.getCalibration(
      'user-1',
      NOW_OPEN,
    );
    const expectedWeeks = expectedView.calibration!.content!.changes.weeks;
    expect(expectedWeeks.length).toBeGreaterThan(0);

    const row = calibrationRow(
      '01900000-0000-7000-8000-000000000084',
      'plan-cal-week1',
    );
    const harness = calibrationHarness({
      calibrations: [row],
      profile: ageProfile,
      plans: makeAgePlans(),
    });

    await harness.service.decideCalibration(
      'user-1',
      row.id,
      'applied',
      undefined,
      NOW_OPEN,
    );

    for (const week of expectedWeeks) {
      const plan = harness.plans.find(
        (item) => item.weekStart === week.weekStart,
      )!;
      for (const diff of week.sessions) {
        const applied = plan.sessions.find(
          (session) => session.id === diff.sessionId,
        )!;
        expect(applied.plannedDistance).toBe(diff.after.plannedDistance);
        expect(applied.plannedPace).toBe(diff.after.plannedPace);
        expect(applied.notes ?? null).toBe(diff.after.notes);
      }
    }

    const week2 = harness.plans[1].sessions;
    const weeklyVolume = week2
      .filter((session) => session.type !== 'rest')
      .reduce((sum, session) => sum + session.plannedDistance, 0);
    expect(weeklyVolume).toBeLessThanOrEqual(20000);
    const longRun = week2.find((session) => session.type === 'long_run')!;
    expect(longRun.plannedDistance).toBeLessThanOrEqual(6000);
    const qualityCount = week2.filter((session) =>
      ['interval', 'tempo', 'fartlek'].includes(session.type),
    ).length;
    expect(qualityCount).toBeLessThanOrEqual(1);
  });

  it('preserva Semana 1, passado, concluídas, race, frozenAt e os campos da Meta', async () => {
    const wednesday = new Date(2026, 8, 16, 12, 0, 0); // qua, 16/09/2026
    const week2Sessions = [
      calSession('w2-past', 'plan-cal-week2', 'Seg', 0, 'easy', 4000, 420, {
        notes: 'passado',
      }),
      calSession(
        'w2-completed',
        'plan-cal-week2',
        'Ter',
        1,
        'interval',
        5000,
        400,
        {
          completed: true,
          activityId: 'act-1',
          actualDistance: 5100,
          actualPace: 395,
          notes: 'concluída',
        },
      ),
      calSession('w2-today', 'plan-cal-week2', 'Qua', 2, 'easy', 3000, 420, {
        notes: 'hoje',
      }),
      calSession('w2-rest', 'plan-cal-week2', 'Qui', 3, 'rest', 0, 0, {
        notes: 'descanso',
      }),
      calSession('w2-tempo', 'plan-cal-week2', 'Sex', 4, 'tempo', 4500, 395, {
        notes: 'tempo',
      }),
      calSession('w2-long', 'plan-cal-week2', 'Sáb', 5, 'long_run', 8000, 430, {
        notes: 'longão',
      }),
      calSession('w2-race', 'plan-cal-week2', 'Dom', 6, 'race', 21097, 300, {
        notes: 'prova',
      }),
    ];
    const basePlans = makeCalibrationPlans({ week2Sessions });
    const frozenWeek = {
      id: 'plan-cal-week3',
      userId: 'user-1',
      goalId: 'goal-cal-1',
      weekStart: new Date(2026, 8, 21, 0, 0, 0).toISOString(),
      plannedWeeklyKm: 10000,
      frozenAt: new Date(2026, 8, 18, 10, 0, 0),
      sessions: [
        calSession('w3-qui', 'plan-cal-week3', 'Qui', 3, 'easy', 5000, 380, {
          notes: 'congelada',
        }),
      ],
    } as TrainingPlan;
    const plans = [...basePlans, frozenWeek];
    const row = calibrationRow(
      '01900000-0000-7000-8000-000000000085',
      'plan-cal-week1',
    );
    const harness = calibrationHarness({ calibrations: [row], plans });
    const goalSnapshot = {
      targetDate: harness.goal.targetDate,
      targetDistance: harness.goal.targetDistance,
      targetTime: harness.goal.targetTime,
    };
    const week1Snapshot = JSON.stringify(harness.plans[0].sessions);
    const pastSnapshot = JSON.stringify(
      harness.plans[1].sessions.find((session) => session.id === 'w2-past'),
    );
    const completedSnapshot = JSON.stringify(
      harness.plans[1].sessions.find(
        (session) => session.id === 'w2-completed',
      ),
    );
    const raceSnapshot = JSON.stringify(
      harness.plans[1].sessions.find((session) => session.id === 'w2-race'),
    );
    const frozenSnapshot = JSON.stringify(harness.plans[2].sessions);
    const todayBefore = JSON.stringify(
      harness.plans[1].sessions.find((session) => session.id === 'w2-today'),
    );

    await harness.service.decideCalibration(
      'user-1',
      row.id,
      'applied',
      undefined,
      wednesday,
    );

    expect(JSON.stringify(harness.plans[0].sessions)).toBe(week1Snapshot);
    expect(
      JSON.stringify(
        harness.plans[1].sessions.find((session) => session.id === 'w2-past'),
      ),
    ).toBe(pastSnapshot);
    expect(
      JSON.stringify(
        harness.plans[1].sessions.find(
          (session) => session.id === 'w2-completed',
        ),
      ),
    ).toBe(completedSnapshot);
    expect(
      JSON.stringify(
        harness.plans[1].sessions.find((session) => session.id === 'w2-race'),
      ),
    ).toBe(raceSnapshot);
    expect(JSON.stringify(harness.plans[2].sessions)).toBe(frozenSnapshot);
    expect(
      JSON.stringify(
        harness.plans[1].sessions.find((session) => session.id === 'w2-today'),
      ),
    ).not.toBe(todayBefore);
    expect({
      targetDate: harness.goal.targetDate,
      targetDistance: harness.goal.targetDistance,
      targetTime: harness.goal.targetTime,
    }).toEqual(goalSnapshot);
  });

  it('grava o plannedWeeklyKm final das semanas tocadas e marca a Calibração como applied', async () => {
    const row = calibrationRow(
      '01900000-0000-7000-8000-000000000086',
      'plan-cal-week1',
    );
    const harness = calibrationHarness({ calibrations: [row] });
    const contentSnapshot = JSON.stringify(row.content);
    const week1Km = harness.plans[0].plannedWeeklyKm;

    const view = await harness.service.decideCalibration(
      'user-1',
      row.id,
      'applied',
      '  motivo não persistido  ',
      NOW_OPEN,
    );

    const expectedWeeklyKm = harness.plans[1].sessions
      .filter((session) => session.type !== 'rest')
      .reduce((sum, session) => sum + session.plannedDistance, 0);
    expect(harness.plans[1].plannedWeeklyKm).toBe(expectedWeeklyKm);
    expect(harness.plans[0].plannedWeeklyKm).toBe(week1Km);
    expect(harness.rows[0]).toMatchObject({
      status: 'applied',
      decidedAt: NOW_OPEN,
      decisionReason: null,
    });
    expect(JSON.stringify(harness.rows[0].content)).toBe(contentSnapshot);
    expect(view.state).toBe('applied');
    expect(view.applicable).toBe(false);
    expect(view.calibration!.decision).toEqual({
      decision: 'applied',
      reason: null,
      decidedAt: NOW_OPEN.toISOString(),
    });
  });

  it('recusa nova decisão com CALIBRATION_DECIDED e não cria outra Calibração para a mesma semana 1', async () => {
    const row = calibrationRow(
      '01900000-0000-7000-8000-000000000087',
      'plan-cal-week1',
    );
    const harness = calibrationHarness({ calibrations: [row] });

    await harness.service.decideCalibration(
      'user-1',
      row.id,
      'applied',
      undefined,
      NOW_OPEN,
    );
    harness.calibrationRepository.create.mockClear();

    for (const decision of ['applied', 'rejected']) {
      const err = await catchError(() =>
        harness.service.decideCalibration(
          'user-1',
          row.id,
          decision,
          undefined,
          NOW_OPEN,
        ),
      );
      expect(err.getStatus()).toBe(400);
      expect(err.getResponse()).toMatchObject({
        code: 'CALIBRATION_DECIDED',
      });
    }

    const view = await harness.service.getCalibration('user-1', NOW_OPEN);
    expect(view.state).toBe('applied');
    expect(view.calibration!.id).toBe(row.id);
    expect(harness.rows).toHaveLength(1);
    expect(harness.calibrationRepository.create).not.toHaveBeenCalled();
  });

  it('persiste applied/decidedAt como aceite da métrica e rejected como rejeição', async () => {
    const appliedRow = calibrationRow(
      '01900000-0000-7000-8000-000000000088',
      'plan-cal-week1',
    );
    const appliedHarness = calibrationHarness({ calibrations: [appliedRow] });
    await appliedHarness.service.decideCalibration(
      'user-1',
      appliedRow.id,
      'applied',
      undefined,
      NOW_OPEN,
    );
    expect(appliedHarness.rows[0]).toMatchObject({
      status: 'applied',
      decidedAt: NOW_OPEN,
      decisionReason: null,
    });

    const rejectedRow = calibrationRow(
      '01900000-0000-7000-8000-000000000089',
      'plan-cal-week1',
    );
    const rejectedHarness = calibrationHarness({
      calibrations: [rejectedRow],
    });
    await rejectedHarness.service.decideCalibration(
      'user-1',
      rejectedRow.id,
      'rejected',
      'motivo da recusa',
      NOW_OPEN,
    );
    expect(rejectedHarness.rows[0]).toMatchObject({
      status: 'rejected',
      decidedAt: NOW_OPEN,
      decisionReason: 'motivo da recusa',
    });
  });

  it('aborta a aplicação sem alterar sessões nem gravar decisão em erro de regra', async () => {
    const ageProfile = makeCalibrationProfile({ age: 13 });
    const week2Sessions = defaultWeek2Sessions().map((session) =>
      session.id === 'w2-dom'
        ? {
            ...session,
            type: 'recovery',
            plannedDistance: 15000,
            completed: true,
            notes: 'concluída volumosa',
          }
        : session,
    );
    const row = calibrationRow(
      '01900000-0000-7000-8000-000000000090',
      'plan-cal-week1',
    );
    const harness = calibrationHarness({
      calibrations: [row],
      plans: makeCalibrationPlans({ week2Sessions }),
      profile: ageProfile,
    });
    const plansSnapshot = JSON.stringify(harness.plans);

    const err = await catchError(() =>
      harness.service.decideCalibration(
        'user-1',
        row.id,
        'applied',
        undefined,
        NOW_OPEN,
      ),
    );

    expect(err.getStatus()).toBe(400);
    expect(err.getResponse()).toMatchObject({ code: 'AGE_POLICY' });
    expect(typeof err.getResponse().message).toBe('string');
    expect(err.getResponse().message.length).toBeGreaterThan(0);
    expect(JSON.stringify(harness.plans)).toBe(plansSnapshot);
    expect(harness.rows[0]).toMatchObject({
      status: 'partial',
      decidedAt: null,
      decisionReason: null,
    });
    expect(harness.transactionSessionRepository.save).not.toHaveBeenCalled();
    expect(harness.transactionPlanRepository.save).not.toHaveBeenCalled();

    const notReadyRow = calibrationRow(
      '01900000-0000-7000-8000-000000000091',
      'plan-cal-week1',
      { status: 'failed', content: null, inputHash: null },
    );
    const notReadyHarness = calibrationHarness({
      calibrations: [notReadyRow],
    });
    const notReadySnapshot = JSON.stringify(notReadyHarness.plans);
    const notReadyErr = await catchError(() =>
      notReadyHarness.service.decideCalibration(
        'user-1',
        notReadyRow.id,
        'applied',
        undefined,
        NOW_OPEN,
      ),
    );
    expect(notReadyErr.getResponse()).toMatchObject({
      code: 'CALIBRATION_NOT_READY',
    });
    expect(JSON.stringify(notReadyHarness.plans)).toBe(notReadySnapshot);
    expect(notReadyHarness.rows[0].status).toBe('failed');
  });

  it('devolve CALIBRATION_NOT_APPLICABLE para plano ou sessão alvo concorrente/inexistente', async () => {
    const row = calibrationRow(
      '01900000-0000-7000-8000-000000000092',
      'plan-cal-week1',
    );

    const onlyWeek1 = calibrationHarness({
      calibrations: [row],
      plans: makeCalibrationPlans().slice(0, 1),
    });
    const onlyWeek1Err = await catchError(() =>
      onlyWeek1.service.decideCalibration(
        'user-1',
        row.id,
        'applied',
        undefined,
        NOW_OPEN,
      ),
    );
    expect(onlyWeek1Err.getStatus()).toBe(400);
    expect(onlyWeek1Err.getResponse()).toMatchObject({
      code: 'CALIBRATION_NOT_APPLICABLE',
    });
    expect(onlyWeek1.rows[0].status).toBe('partial');

    const concurrent = calibrationHarness({ calibrations: [row] });
    const originalFindOne =
      concurrent.transactionPlanRepository.findOne.getMockImplementation()!;
    concurrent.transactionPlanRepository.findOne.mockImplementation(
      async (query: any) => {
        if (query?.where?.id === 'plan-cal-week2') return null;
        return originalFindOne(query);
      },
    );
    const concurrentSnapshot = JSON.stringify(concurrent.plans);
    const concurrentErr = await catchError(() =>
      concurrent.service.decideCalibration(
        'user-1',
        row.id,
        'applied',
        undefined,
        NOW_OPEN,
      ),
    );
    expect(concurrentErr.getResponse()).toMatchObject({
      code: 'CALIBRATION_NOT_APPLICABLE',
    });
    expect(JSON.stringify(concurrent.plans)).toBe(concurrentSnapshot);
    expect(concurrent.rows[0].status).toBe('partial');

    const vanishedSessionRow = calibrationRow(
      '01900000-0000-7000-8000-000000000093',
      'plan-cal-week1',
      {
        content: {
          summary: 'proposta antiga',
          changes: {
            paces: { before: PACES, after: PACES },
            weeks: [
              {
                weekStart: WEEK2_DATE.toISOString(),
                plannedKmBefore: 30,
                plannedKmAfter: 31,
                longRunKmBefore: 8,
                longRunKmAfter: 8,
                sessions: [
                  {
                    sessionId: 'sessao-que-sumiu',
                    day: 'Seg',
                    type: 'easy',
                    before: {
                      type: 'easy',
                      day: 'Seg',
                      plannedDistance: 4000,
                      plannedPace: 420,
                      notes: 'antiga',
                    },
                    after: {
                      type: 'easy',
                      day: 'Seg',
                      plannedDistance: 5000,
                      plannedPace: 410,
                      notes: 'nova',
                    },
                    changes: { plannedDistance: 5000 },
                  },
                ],
              },
            ],
          },
        },
      },
    );
    const vanished = calibrationHarness({
      calibrations: [vanishedSessionRow],
    });
    const vanishedSnapshot = JSON.stringify(vanished.plans);
    const vanishedErr = await catchError(() =>
      vanished.service.decideCalibration(
        'user-1',
        vanishedSessionRow.id,
        'applied',
        undefined,
        NOW_OPEN,
      ),
    );
    expect(vanishedErr.getResponse()).toMatchObject({
      code: 'CALIBRATION_NOT_APPLICABLE',
    });
    expect(JSON.stringify(vanished.plans)).toBe(vanishedSnapshot);
    expect(vanished.rows[0].status).toBe('partial');

    const noTargetsSessions = defaultWeek2Sessions().map((session) => ({
      ...session,
      completed: session.type !== 'rest',
    }));
    const noTargets = calibrationHarness({
      calibrations: [row],
      plans: makeCalibrationPlans({ week2Sessions: noTargetsSessions }),
    });
    const noTargetsErr = await catchError(() =>
      noTargets.service.decideCalibration(
        'user-1',
        row.id,
        'applied',
        undefined,
        NOW_OPEN,
      ),
    );
    expect(noTargetsErr.getResponse()).toMatchObject({
      code: 'CALIBRATION_NOT_APPLICABLE',
    });
    expect(noTargets.rows[0].status).toBe('partial');
  });

  it('rejeita decision/reason inválidos com INVALID_CALIBRATION_DECISION', async () => {
    const row = calibrationRow(
      '01900000-0000-7000-8000-000000000071',
      'plan-cal-week1',
    );

    const invalidCases: Array<[unknown, unknown]> = [
      ['outra', undefined],
      [undefined, undefined],
      ['applied', 123],
      ['applied', null],
      ['applied', 'x'.repeat(501)],
      ['rejected', 123],
      ['rejected', null],
      ['rejected', 'x'.repeat(501)],
    ];

    for (const [decision, reason] of invalidCases) {
      const harness = calibrationHarness({
        calibrations: [{ ...row, decidedAt: null, decisionReason: null }],
      });
      const err = await catchError(() =>
        harness.service.decideCalibration(
          'user-1',
          row.id,
          decision,
          reason,
          NOW_OPEN,
        ),
      );
      expect(err.getStatus()).toBe(400);
      expect(err.getResponse()).toMatchObject({
        code: 'INVALID_CALIBRATION_DECISION',
      });
      expect(harness.rows[0].status).toBe('partial');
      expect(harness.calibrationRepository.save).not.toHaveBeenCalled();
    }
  });
});

describe('ciclo de benchmark pendente (F08-T01)', () => {
  function localWeekStart(date: Date): Date {
    const start = new Date(date);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    return start;
  }

  it('cria plano pendente de uma única sessão benchmark de 6,5 km com plannedPace 0 e notas por esforço', async () => {
    const mocks = createMocks(makeProfile());
    const goal = makeGoal({ id: 'goal-new', userId: 'user-1' });

    const plan = await mocks.service.startBenchmarkCycle(goal, '2027-01-13');

    const expectedWeekStart = new Date(2027, 0, 11).toISOString();
    expect(mocks.planRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        goalId: 'goal-new',
        weekStart: expectedWeekStart,
        kind: 'benchmark',
        plannedWeeklyKm: 6500,
        supersededAt: null,
      }),
    );
    expect(mocks.sessionRepository.create).toHaveBeenCalledTimes(1);
    expect(mocks.sessionRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        day: 'Qua',
        dayOrder: 2,
        type: 'benchmark',
        plannedDistance: 6500,
        plannedPace: 0,
        completed: false,
      }),
    );
    const createdSession = mocks.sessionRepository.create.mock.calls[0][0] as {
      notes: string;
    };
    expect(createdSession.notes).toContain('2 km de aquecimento leve');
    expect(createdSession.notes).toContain('3 km fortes');
    expect(createdSession.notes).toContain('1,5 km de desaquecimento leve');
    expect(createdSession.notes).toContain(
      'ritmo forte, mas sustentável, sem pace prescrito',
    );
    expect(createdSession.notes).toContain(
      'Seu resultado define os paces do Plano',
    );
    expect(createdSession.notes).not.toMatch(/\d+:\d{2}/);
    expect(createdSession.notes.toLowerCase()).not.toContain('bpm');
    expect(mocks.sessionRepository.save).toHaveBeenCalledTimes(1);
    const savedSessions = mocks.sessionRepository.save.mock
      .calls[0][0] as TrainingSession[];
    expect(savedSessions).toHaveLength(1);
    expect(plan?.kind).toBe('benchmark');
    expect(plan?.sessions).toHaveLength(1);
  });

  it('não marca nem remove planos anteriores ao iniciar ciclo de Meta nova', async () => {
    const mocks = createMocks(makeProfile());
    const previousPlan = {
      id: 'plan-previous',
      userId: 'user-1',
      goalId: 'goal-previous',
      weekStart: new Date(2027, 0, 11).toISOString(),
      kind: 'plan',
      supersededAt: null,
      sessions: [],
    } as TrainingPlan;
    mocks.planRepository.find.mockResolvedValue([previousPlan]);
    const regenerateSpy = jest.spyOn(mocks.service, 'regenerateFromGoal');

    await mocks.service.startBenchmarkCycle(
      makeGoal({ id: 'goal-new', userId: 'user-1' }),
      '2027-01-14',
    );

    expect(mocks.planRepository.update).not.toHaveBeenCalled();
    expect(mocks.planRepository.delete).not.toHaveBeenCalled();
    expect(mocks.sessionRepository.delete).not.toHaveBeenCalled();
    expect(mocks.sessionRepository.update).not.toHaveBeenCalled();
    expect(regenerateSpy).not.toHaveBeenCalled();
    expect(previousPlan.supersededAt).toBeNull();
    expect(previousPlan.kind).toBe('plan');
  });

  it('adquire e libera plan-cycle:attempt:<goalId> com TTL 60 s, tolera Redis fora e respeita trava ocupada', async () => {
    const acquired = createMocks(makeProfile());
    await acquired.service.startBenchmarkCycle(
      makeGoal({ id: 'goal-lock' }),
      '2027-01-13',
    );
    expect(acquired.redis.setNx).toHaveBeenCalledWith(
      'plan-cycle:attempt:goal-lock',
      expect.any(String),
      60,
    );
    expect(acquired.redis.del).toHaveBeenCalledWith(
      'plan-cycle:attempt:goal-lock',
    );

    const failed = createMocks(makeProfile());
    failed.sessionRepository.save.mockRejectedValueOnce(new Error('falha'));
    await expect(
      failed.service.startBenchmarkCycle(
        makeGoal({ id: 'goal-lock-fail' }),
        '2027-01-13',
      ),
    ).rejects.toThrow('falha');
    expect(failed.redis.del).toHaveBeenCalledWith(
      'plan-cycle:attempt:goal-lock-fail',
    );

    const noRedis = createMocks(makeProfile());
    noRedis.redis.setNx.mockRejectedValueOnce(new Error('Redis fora'));
    const created = await noRedis.service.startBenchmarkCycle(
      makeGoal({ id: 'goal-no-redis' }),
      '2027-01-13',
    );
    expect(created?.kind).toBe('benchmark');
    expect(noRedis.planRepository.create).toHaveBeenCalledTimes(1);
    expect(noRedis.redis.del).not.toHaveBeenCalled();

    const busy = createMocks(makeProfile());
    busy.redis.setNx.mockResolvedValueOnce(false);
    const existingPlan = {
      id: 'plan-existing',
      kind: 'benchmark',
      supersededAt: null,
    } as TrainingPlan;
    busy.planRepository.findOne.mockResolvedValueOnce(existingPlan);
    const busyResult = await busy.service.startBenchmarkCycle(
      makeGoal({ id: 'goal-busy' }),
      '2027-01-13',
    );
    expect(busyResult).toBe(existingPlan);
    expect(busy.planRepository.create).not.toHaveBeenCalled();
    expect(busy.sessionRepository.save).not.toHaveBeenCalled();
    expect(busy.redis.del).not.toHaveBeenCalled();
  });

  it('devolve só o plano pendente nas três leituras enquanto a Meta corrente aguarda o teste', async () => {
    const mocks = createMocks(makeProfile());
    mocks.aiService.isConfigured.mockReturnValue(false);
    const weekStart = localWeekStart(new Date());
    const expectedWeekStart = weekStart.toISOString();
    const currentGoal = makeGoal({
      id: 'goal-current',
      userId: 'user-1',
      status: 'pending_benchmark',
      benchmarkDate: '2027-01-13',
      benchmarkBeforePlan: true,
    });
    const pendingPlan = {
      id: 'plan-pending',
      userId: 'user-1',
      goalId: 'goal-current',
      weekStart: expectedWeekStart,
      kind: 'benchmark',
      supersededAt: null,
      plannedWeeklyKm: 6500,
      sessions: [
        {
          id: 'session-bench',
          planId: 'plan-pending',
          day: 'Qua',
          dayOrder: 2,
          type: 'benchmark',
          plannedDistance: 6500,
          plannedPace: 0,
          notes: 'Sessão de benchmark.',
          completed: false,
        },
      ],
    } as TrainingPlan;
    const previousPlan = {
      id: 'plan-previous',
      userId: 'user-1',
      goalId: 'goal-previous',
      weekStart: expectedWeekStart,
      kind: 'plan',
      supersededAt: null,
      plannedWeeklyKm: 10000,
      sessions: [],
    } as TrainingPlan;
    const supersededPlan = {
      id: 'plan-superseded',
      userId: 'user-1',
      goalId: 'goal-current',
      weekStart: expectedWeekStart,
      kind: 'plan',
      supersededAt: new Date('2027-01-10T12:00:00.000Z'),
      plannedWeeklyKm: 10000,
      sessions: [],
    } as TrainingPlan;
    const plans = [pendingPlan, previousPlan, supersededPlan];

    mocks.goalRepository.findOne.mockImplementation(
      (query: { where: Partial<Goal> }) =>
        Promise.resolve(
          matchesWhere(currentGoal, query.where) ? currentGoal : null,
        ),
    );
    mocks.planRepository.findOne.mockImplementation(
      (query: { where: Partial<TrainingPlan> }) =>
        Promise.resolve(
          plans.find((plan) => matchesWhere(plan, query.where)) ?? null,
        ),
    );
    mocks.planRepository.find.mockImplementation(
      (query: { where: Partial<TrainingPlan> }) =>
        Promise.resolve(
          plans
            .filter((plan) => matchesWhere(plan, query.where))
            .map((plan) => structuredClone(plan)),
        ),
    );

    const current = await mocks.service.findCurrent('user-1');
    const byWeek = await mocks.service.findByWeek('user-1', expectedWeekStart);
    const all = await mocks.service.findAll('user-1');

    expect(current?.id).toBe('plan-pending');
    expect(byWeek?.id).toBe('plan-pending');
    expect(all.map((plan) => plan.id)).toEqual(['plan-pending']);
    expect(mocks.planRepository.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 'user-1',
          goalId: 'goal-current',
          kind: 'benchmark',
          supersededAt: expect.any(Object),
        }),
      }),
    );
    expect(previousPlan.supersededAt).toBeNull();
    expect(mocks.planRepository.update).not.toHaveBeenCalled();
    expect(mocks.goalRepository.update).not.toHaveBeenCalled();
  });

  it('oculta planos superseded nas leituras', async () => {
    const mocks = createMocks(makeProfile());
    mocks.aiService.isConfigured.mockReturnValue(false);
    const weekStart = localWeekStart(new Date());
    const expectedWeekStart = weekStart.toISOString();
    const activeGoal = makeGoal({
      id: 'goal-active',
      userId: 'user-1',
      status: 'active',
    });
    const activePlan = {
      id: 'plan-active',
      userId: 'user-1',
      goalId: 'goal-active',
      weekStart: expectedWeekStart,
      kind: 'plan',
      supersededAt: null,
      plannedWeeklyKm: 10000,
      sessions: [],
    } as TrainingPlan;
    const supersededPlan = {
      id: 'plan-superseded',
      userId: 'user-1',
      goalId: 'goal-active',
      weekStart: expectedWeekStart,
      kind: 'plan',
      supersededAt: new Date('2027-01-10T12:00:00.000Z'),
      plannedWeeklyKm: 10000,
      sessions: [],
    } as TrainingPlan;
    const plans = [supersededPlan, activePlan];

    mocks.goalRepository.findOne.mockImplementation(
      (query: { where: Partial<Goal> }) =>
        Promise.resolve(
          matchesWhere(activeGoal, query.where) ? activeGoal : null,
        ),
    );
    mocks.planRepository.findOne.mockImplementation(
      (query: { where: Partial<TrainingPlan> }) =>
        Promise.resolve(
          plans.find((plan) => matchesWhere(plan, query.where)) ?? null,
        ),
    );
    mocks.planRepository.find.mockImplementation(
      (query: { where: Partial<TrainingPlan> }) =>
        Promise.resolve(
          plans.filter((plan) => matchesWhere(plan, query.where)),
        ),
    );

    const current = await mocks.service.findCurrent('user-1');
    const byWeek = await mocks.service.findByWeek('user-1', expectedWeekStart);
    const all = await mocks.service.findAll('user-1');

    expect(current?.id).toBe('plan-active');
    expect(byWeek?.id).toBe('plan-active');
    expect(all.map((plan) => plan.id)).toEqual(['plan-active']);
  });
});

describe('geração do Plano após Benchmark verificado (F08-T02)', () => {
  const NOW = new Date(2026, 8, 16, 10, 0, 0);

  function localWeekStart(date: Date): Date {
    const start = new Date(date);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    return start;
  }

  function pendingBenchmarkPlan(overrides: Partial<TrainingPlan> = {}) {
    const session = {
      id: 'session-benchmark',
      planId: 'plan-pending',
      day: 'Ter',
      dayOrder: 1,
      type: 'benchmark',
      plannedDistance: 6500,
      plannedPace: 0,
      notes: 'Sessão de benchmark.',
      completed: true,
    } as TrainingSession;
    return {
      id: 'plan-pending',
      userId: 'user-1',
      goalId: 'goal-pending',
      weekStart: localWeekStart(NOW).toISOString(),
      kind: 'benchmark',
      supersededAt: null,
      createdAt: new Date('2026-09-15T10:00:00.000Z'),
      plannedWeeklyKm: 6500,
      sessions: [session],
      ...overrides,
    } as TrainingPlan;
  }

  function setup(options?: {
    goal?: Partial<Goal>;
    profile?: Partial<AthleteProfile>;
    previousPlans?: TrainingPlan[];
    completedWeekPlans?: TrainingPlan[];
    pendingPlan?: TrainingPlan | null;
  }) {
    const goal = makeGoal({
      id: 'goal-pending',
      status: 'pending_benchmark',
      benchmarkBeforePlan: true,
      benchmarkDate: '2026-09-15',
      threeKmTime: 900,
      threeKmVerifiedAt: new Date('2026-09-15T12:00:00.000Z'),
      targetDistance: 21097,
      targetDate: '2026-12-06T15:00:00.000Z',
      ...options?.goal,
    });
    const profileOverrides: Partial<AthleteProfile> = {
      ...(options?.profile ?? {}),
    };
    if (
      profileOverrides.verifiedBenchmark === undefined &&
      goal.threeKmTime > 0 &&
      goal.threeKmVerifiedAt
    ) {
      profileOverrides.verifiedBenchmark = {
        time: goal.threeKmTime,
        pace: Math.round(goal.threeKmTime / 3),
        level: 'intermediate',
        verifiedAt: new Date(goal.threeKmVerifiedAt).toISOString(),
      };
    }
    const profile = makeProfile(profileOverrides);
    const mocks = createMocks(profile);
    const pending = options?.pendingPlan ?? pendingBenchmarkPlan();
    const previousPlans = options?.previousPlans ?? [];

    mocks.goalRepository.findOne.mockResolvedValue(goal);
    mocks.planRepository.find.mockImplementation(
      (query?: { where?: { weekStart?: string; kind?: string } }) => {
        if (query?.where?.weekStart) {
          return Promise.resolve(options?.completedWeekPlans ?? []);
        }
        if (query?.where?.kind === 'plan') {
          return Promise.resolve(previousPlans);
        }
        return Promise.resolve([]);
      },
    );
    mocks.planRepository.findOne.mockImplementation(
      (query?: { where?: { kind?: string; id?: string } }) => {
        if (query?.where?.kind === 'benchmark') {
          return Promise.resolve(pending);
        }
        return Promise.resolve(null);
      },
    );

    return { ...mocks, goal, profile, pending, previousPlans };
  }

  it('gera Plano após Benchmark verificado com Melhores tempos e histórico sem Sessão de benchmark na semana 1', async () => {
    const {
      service,
      goal,
      planRepository,
      sessionRepository,
      athleteProfileService,
      dataSource,
    } = setup({
      profile: {
        recentBestEfforts: [
          {
            distanceKm: 5,
            timeSeconds: 1300,
            paceSecondsPerKm: 260,
            source: 'laps',
            achievedAt: '2026-09-08T12:00:00.000Z',
          },
        ],
      },
    });

    const result = await service.generatePlanAfterBenchmark(
      'goal-pending',
      'user-1',
      NOW,
    );

    expect(result?.status).toBe('active');
    expect(athleteProfileService.build).toHaveBeenCalledWith(
      'user-1',
      goal,
      NOW,
      { recentOnly: true },
    );
    const createdPlans = planRepository.create.mock.calls.map(
      (call) => call[0],
    );
    expect(createdPlans.length).toBeGreaterThan(0);
    expect(createdPlans.every((plan) => plan.kind === 'plan')).toBe(true);
    expect(createdPlans.every((plan) => plan.weekStart !== undefined)).toBe(
      true,
    );
    const sessionsSaved = (
      sessionRepository.save.mock.calls as Array<
        [TrainingSession | TrainingSession[]]
      >
    ).flatMap((call) => (Array.isArray(call[0]) ? call[0] : [call[0]]));
    expect(sessionsSaved.some((session) => session.type === 'benchmark')).toBe(
      false,
    );
    const interval = sessionsSaved.find(
      (session) => session.type === 'interval',
    );
    expect(interval?.plannedPace).toBeLessThan(295);
    expect(allCoachNotes(planRepository)).toContain(
      'Benchmark de 3 km verificado',
    );
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(goal.status).toBe('active');
  });

  it('sem forma recente usa o Benchmark verificado com fallback conservador', async () => {
    const { service, planRepository, sessionRepository } = setup({
      profile: {
        hasData: false,
        recentWeeklyKm: 0,
        peakWeeklyKm: 0,
        longestRunKm: 0,
        recentBestEfforts: [],
        recentLongest90dKm: 0,
        referenceLongestKm: 0,
        recentForm: {
          windowStart: '2026-08-23T03:00:00.000Z',
          windowEnd: '2026-09-13T03:00:00.000Z',
          weeks: 3,
          hasData: false,
          runs: 0,
          weeklyKm: 0,
          peakWeeklyKm: 0,
          runsPerWeek: 0,
          longestKm: 0,
        },
      },
    });

    const result = await service.generatePlanAfterBenchmark(
      'goal-pending',
      'user-1',
      NOW,
    );

    expect(result?.status).toBe('active');
    const sessionsSaved = (
      sessionRepository.save.mock.calls as Array<
        [TrainingSession | TrainingSession[]]
      >
    ).flatMap((call) => (Array.isArray(call[0]) ? call[0] : [call[0]]));
    expect(sessionsSaved.some((session) => session.type === 'benchmark')).toBe(
      false,
    );
    const notes = allCoachNotes(planRepository);
    expect(notes).toContain('Benchmark de 3 km verificado');
    expect(notes).not.toContain('Plano calibrado pelas suas últimas');
  });

  it('calcula o início por startDate futuro, próxima segunda com sessão concluída ou semana atual', async () => {
    const futureStart = new Date(2026, 9, 5, 12, 0, 0);
    const future = setup({
      goal: { startDate: futureStart.toISOString() },
    });
    await future.service.generatePlanAfterBenchmark(
      'goal-pending',
      'user-1',
      NOW,
    );
    const futureWeekStart =
      future.planRepository.create.mock.calls[0]?.[0]?.weekStart;
    expect(futureWeekStart).toBe(new Date(2026, 9, 5).toISOString());

    const completed = setup({
      completedWeekPlans: [
        pendingBenchmarkPlan({
          weekStart: localWeekStart(NOW).toISOString(),
          sessions: [
            {
              id: 'session-done',
              planId: 'plan-pending',
              day: 'Ter',
              dayOrder: 1,
              type: 'benchmark',
              plannedDistance: 6500,
              plannedPace: 0,
              completed: true,
            } as TrainingSession,
          ],
        }),
      ],
    });
    await completed.service.generatePlanAfterBenchmark(
      'goal-pending',
      'user-1',
      NOW,
    );
    const nextMondayWeekStart =
      completed.planRepository.create.mock.calls[0]?.[0]?.weekStart;
    expect(nextMondayWeekStart).toBe(new Date(2026, 8, 21).toISOString());

    const current = setup();
    await current.service.generatePlanAfterBenchmark(
      'goal-pending',
      'user-1',
      NOW,
    );
    const currentWeekStart =
      current.planRepository.create.mock.calls[0]?.[0]?.weekStart;
    expect(currentWeekStart).toBe(new Date(2026, 8, 14).toISOString());
  });

  it('remove o pendente, marca planos anteriores da Meta com supersededAt e Metas ativas anteriores como superseded', async () => {
    const previousPlan = {
      id: 'plan-previous',
      userId: 'user-1',
      goalId: 'goal-pending',
      weekStart: new Date(2026, 7, 31).toISOString(),
      kind: 'plan',
      supersededAt: null,
      sessions: [],
    } as TrainingPlan;
    const { service, goal, planRepository, sessionRepository, goalRepository } =
      setup({ previousPlans: [previousPlan] });
    const previousActiveGoal = makeGoal({
      id: 'goal-older',
      status: 'active',
      userId: 'user-1',
    });
    goalRepository.find.mockResolvedValue([previousActiveGoal]);

    const result = await service.generatePlanAfterBenchmark(
      'goal-pending',
      'user-1',
      NOW,
    );

    expect(result?.status).toBe('active');
    const supersededUpdate = (
      planRepository.update.mock.calls as Array<[unknown, unknown]>
    ).find(
      (call) =>
        typeof call[1] === 'object' &&
        call[1] !== null &&
        (call[1] as { supersededAt?: Date }).supersededAt instanceof Date,
    );
    expect(supersededUpdate?.[1]).toEqual({ supersededAt: NOW });

    expect(goalRepository.update).toHaveBeenCalledWith(
      {
        userId: 'user-1',
        status: 'active',
        id: expect.anything(),
      },
      { status: 'superseded' },
    );
    expect(goalRepository.update).toHaveBeenCalledWith(
      { id: 'goal-pending', userId: 'user-1' },
      { status: 'active' },
    );
    expect(sessionRepository.delete).toHaveBeenCalledWith({
      planId: 'plan-pending',
    });
    expect(planRepository.delete).toHaveBeenCalledWith({ id: 'plan-pending' });
    expect(goal.id).toBe('goal-pending');
  });

  it('falha da geração remove planos parciais e deixa plan_failed preservando Benchmark, pareamento e pendente', async () => {
    const {
      service,
      goal,
      planRepository,
      sessionRepository,
      goalRepository,
      redis,
      dataSource,
      pending,
    } = setup();
    const pendingBefore = structuredClone(goal);
    sessionRepository.save.mockRejectedValueOnce(new Error('falha ao gravar'));

    const result = await service.generatePlanAfterBenchmark(
      'goal-pending',
      'user-1',
      NOW,
    );

    expect(result?.status).toBe('plan_failed');
    expect(goal.status).toBe('plan_failed');
    const createdPlanId = (
      planRepository.save.mock.calls[0]?.[0] as Partial<TrainingPlan>
    )?.id;
    expect(createdPlanId).toBeDefined();
    expect(sessionRepository.delete).toHaveBeenCalledWith({
      planId: expect.objectContaining({
        value: expect.arrayContaining([createdPlanId]),
      }),
    });
    expect(planRepository.delete).toHaveBeenCalledWith({
      id: expect.objectContaining({
        value: expect.arrayContaining([createdPlanId]),
      }),
    });
    expect(planRepository.delete).not.toHaveBeenCalledWith({
      id: 'plan-pending',
    });
    expect(sessionRepository.delete).not.toHaveBeenCalledWith({
      planId: 'plan-pending',
    });
    expect(goalRepository.update).toHaveBeenCalledWith(
      { id: 'goal-pending', userId: 'user-1' },
      { status: 'plan_failed' },
    );
    expect(goal.threeKmTime).toBe(pendingBefore.threeKmTime);
    expect(goal.threeKmVerifiedAt).toEqual(pendingBefore.threeKmVerifiedAt);
    expect(goal.benchmarkRetryAt).toEqual(pendingBefore.benchmarkRetryAt);
    expect(pending.sessions?.[0]?.completed).toBe(true);
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(redis.del).toHaveBeenCalledWith('plan-cycle:attempt:goal-pending');
  });

  it('adquire e libera plan-cycle:attempt:<goalId> na geração e no retry, inclusive em falha', async () => {
    const generated = setup();
    await generated.service.generatePlanAfterBenchmark(
      'goal-pending',
      'user-1',
      NOW,
    );
    expect(generated.redis.setNx).toHaveBeenCalledWith(
      'plan-cycle:attempt:goal-pending',
      expect.any(String),
      60,
    );
    expect(generated.redis.del).toHaveBeenCalledWith(
      'plan-cycle:attempt:goal-pending',
    );

    const retried = setup({
      goal: { status: 'plan_failed' },
    });
    await retried.service.generatePlanAfterBenchmark(
      'goal-pending',
      'user-1',
      NOW,
    );
    expect(retried.redis.setNx).toHaveBeenCalledWith(
      'plan-cycle:attempt:goal-pending',
      expect.any(String),
      60,
    );
    expect(retried.redis.del).toHaveBeenCalledWith(
      'plan-cycle:attempt:goal-pending',
    );

    const failed = setup({
      goal: { status: 'plan_failed' },
    });
    failed.sessionRepository.save.mockRejectedValueOnce(new Error('falha'));
    await failed.service.generatePlanAfterBenchmark(
      'goal-pending',
      'user-1',
      NOW,
    );
    expect(failed.redis.del).toHaveBeenCalledWith(
      'plan-cycle:attempt:goal-pending',
    );
  });

  it('com a trava ocupada a geração e o retry não geram e devolvem o estado atual da Meta', async () => {
    for (const status of ['pending_benchmark', 'plan_failed'] as const) {
      const { service, goal, planRepository, sessionRepository, redis } = setup(
        { goal: { status } },
      );
      redis.setNx.mockResolvedValueOnce(false);

      const result = await service.generatePlanAfterBenchmark(
        'goal-pending',
        'user-1',
        NOW,
      );

      expect(result).toBe(goal);
      expect(result?.status).toBe(status);
      expect(planRepository.create).not.toHaveBeenCalled();
      expect(planRepository.save).not.toHaveBeenCalled();
      expect(sessionRepository.save).not.toHaveBeenCalled();
      expect(redis.del).not.toHaveBeenCalled();
    }
  });

  it('tolera Redis fora e evita duplicação sequencial pelo estado', async () => {
    const { service, goal, planRepository, athleteProfileService, redis } =
      setup();
    redis.setNx.mockRejectedValue(new Error('Redis fora'));

    const first = await service.generatePlanAfterBenchmark(
      'goal-pending',
      'user-1',
      NOW,
    );
    const createdWeeks = planRepository.create.mock.calls.length;
    const second = await service.generatePlanAfterBenchmark(
      'goal-pending',
      'user-1',
      NOW,
    );

    expect(first?.status).toBe('active');
    expect(goal.status).toBe('active');
    expect(second?.status).toBe('active');
    expect(planRepository.create).toHaveBeenCalledTimes(createdWeeks);
    expect(athleteProfileService.build).toHaveBeenCalledTimes(1);
    expect(redis.del).not.toHaveBeenCalled();
  });
});

describe('remarcação, regeneração e retry do ciclo de benchmark (F08-T03)', () => {
  const NOW = new Date(2027, 0, 10, 12, 0, 0);

  function pendingPlan(overrides: Partial<TrainingPlan> = {}): TrainingPlan {
    return {
      id: 'plan-pending',
      userId: 'user-1',
      goalId: 'goal-1',
      weekStart: new Date(2027, 0, 11).toISOString(),
      kind: 'benchmark',
      supersededAt: null,
      plannedWeeklyKm: 6500,
      createdAt: new Date('2027-01-10T12:00:00.000Z'),
      sessions: [
        {
          id: 'session-pending',
          planId: 'plan-pending',
          day: 'Seg',
          dayOrder: 0,
          type: 'benchmark',
          plannedDistance: 6500,
          plannedPace: 0,
          notes: 'Sessão de benchmark.',
          completed: false,
        } as TrainingSession,
      ],
      ...overrides,
    } as TrainingPlan;
  }

  function setup(options?: { goal?: Partial<Goal>; now?: Date }) {
    const goal = makeGoal({
      id: 'goal-1',
      userId: 'user-1',
      status: 'active',
      benchmarkBeforePlan: true,
      benchmarkDate: null,
      targetDate: '2027-02-20T12:00:00.000Z',
      ...options?.goal,
    });
    const mocks = createMocks(makeProfile());
    mocks.goalRepository.findOne.mockResolvedValue(goal);
    mocks.planRepository.find.mockResolvedValue([]);
    return { ...mocks, goal };
  }

  it('remarca o mesmo plano pendente para a nova semana e dia sem duplicar a sessão', async () => {
    const mocks = createMocks(makeProfile());
    const plan = pendingPlan();
    mocks.planRepository.findOne.mockResolvedValue(plan);
    const goal = makeGoal({
      id: 'goal-1',
      status: 'pending_benchmark',
      benchmarkDate: '2027-01-11',
    });

    await mocks.service.reschedulePendingBenchmark(goal, '2027-01-20');

    expect(plan.id).toBe('plan-pending');
    expect(plan.weekStart).toBe(new Date(2027, 0, 18).toISOString());
    expect(plan.sessions).toHaveLength(1);
    expect(plan.sessions?.[0]?.id).toBe('session-pending');
    expect(plan.sessions?.[0]?.planId).toBe('plan-pending');
    expect(plan.sessions?.[0]?.day).toBe('Qua');
    expect(plan.sessions?.[0]?.dayOrder).toBe(2);
    expect(mocks.planRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'plan-pending',
        weekStart: new Date(2027, 0, 18).toISOString(),
      }),
    );
    expect(mocks.sessionRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'session-pending',
        planId: 'plan-pending',
        day: 'Qua',
        dayOrder: 2,
      }),
    );
    expect(mocks.planRepository.create).not.toHaveBeenCalled();
    expect(mocks.sessionRepository.create).not.toHaveBeenCalled();
    expect(goal.benchmarkDate).toBe('2027-01-20');
    expect(mocks.goalRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'goal-1',
        benchmarkDate: '2027-01-20',
      }),
    );
  });

  it('inicia ciclo de regeneração marcando planos plan da mesma Meta com supersededAt preservando histórico', async () => {
    const { service, goal, planRepository, sessionRepository, goalRepository } =
      setup();
    const previousSame = {
      id: 'plan-same',
      userId: 'user-1',
      goalId: 'goal-1',
      weekStart: new Date(2027, 0, 4).toISOString(),
      kind: 'plan',
      supersededAt: null,
    } as TrainingPlan;
    const previousOther = {
      id: 'plan-other',
      userId: 'user-1',
      goalId: 'goal-other',
      weekStart: new Date(2027, 0, 4).toISOString(),
      kind: 'plan',
      supersededAt: null,
    } as TrainingPlan;
    const stalePending = pendingPlan({ id: 'plan-stale' });
    planRepository.find.mockImplementation(
      (query?: { where?: Partial<TrainingPlan> }) => {
        if (query?.where?.kind === 'plan') {
          return Promise.resolve(
            [previousSame, previousOther].filter((item) =>
              matchesWhere(item, query.where ?? {}),
            ),
          );
        }
        if (query?.where?.kind === 'benchmark') {
          return Promise.resolve(
            [stalePending].filter((item) =>
              matchesWhere(item, query.where ?? {}),
            ),
          );
        }
        return Promise.resolve([]);
      },
    );

    const result = await service.startBenchmarkRegeneration(
      goal,
      '2027-01-13',
      NOW,
    );

    expect(result.status).toBe('pending_benchmark');
    expect(result.benchmarkDate).toBe('2027-01-13');
    expect(result.benchmarkBeforePlan).toBe(true);
    const supersededCall = (
      planRepository.update.mock.calls as Array<
        [unknown, Partial<TrainingPlan>]
      >
    ).find((call) => call[1]?.supersededAt instanceof Date);
    expect(supersededCall?.[1]).toEqual({ supersededAt: NOW });
    expect(supersededCall?.[0]).toEqual({
      id: expect.objectContaining({ value: ['plan-same'] }),
      userId: 'user-1',
      goalId: 'goal-1',
    });
    expect(sessionRepository.delete).toHaveBeenCalledWith({
      planId: expect.objectContaining({ value: ['plan-stale'] }),
    });
    expect(planRepository.delete).toHaveBeenCalledWith({
      id: expect.objectContaining({ value: ['plan-stale'] }),
      userId: 'user-1',
      goalId: 'goal-1',
    });
    expect(planRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        goalId: 'goal-1',
        weekStart: new Date(2027, 0, 11).toISOString(),
        kind: 'benchmark',
        supersededAt: null,
        plannedWeeklyKm: 6500,
      }),
    );
    expect(sessionRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        day: 'Qua',
        dayOrder: 2,
        type: 'benchmark',
        plannedDistance: 6500,
        plannedPace: 0,
      }),
    );
    expect(goalRepository.update).toHaveBeenCalledWith(
      { id: 'goal-1', userId: 'user-1' },
      {
        status: 'pending_benchmark',
        benchmarkDate: '2027-01-13',
        benchmarkBeforePlan: true,
      },
    );
  });

  it('não marca planos de outra Meta ao iniciar ciclo de regeneração', async () => {
    const { service, goal, planRepository, goalRepository } = setup();
    const otherPlan = {
      id: 'plan-other',
      userId: 'user-1',
      goalId: 'goal-other',
      weekStart: new Date(2027, 0, 4).toISOString(),
      kind: 'plan',
      supersededAt: null,
    } as TrainingPlan;
    planRepository.find.mockImplementation(
      (query?: { where?: Partial<TrainingPlan> }) =>
        Promise.resolve(
          [otherPlan].filter((item) => matchesWhere(item, query?.where ?? {})),
        ),
    );

    await service.startBenchmarkRegeneration(goal, '2027-01-13', NOW);

    expect(
      (
        planRepository.update.mock.calls as Array<
          [unknown, Partial<TrainingPlan>]
        >
      ).some((call) => call[1]?.supersededAt instanceof Date),
    ).toBe(false);
    expect(otherPlan.supersededAt).toBeNull();
    expect(goalRepository.update).toHaveBeenCalledWith(
      { id: 'goal-1', userId: 'user-1' },
      expect.objectContaining({ status: 'pending_benchmark' }),
    );
  });

  it('edita Meta benchmark_failed/plan_failed iniciando novo ciclo pendente e caindo para benchmark_failed em falha', async () => {
    for (const status of ['benchmark_failed', 'plan_failed'] as const) {
      const success = setup({ goal: { status } });
      const result = await success.service.startBenchmarkRegeneration(
        success.goal,
        '2027-01-13',
        NOW,
      );
      expect(result.status).toBe('pending_benchmark');
      expect(success.planRepository.create).toHaveBeenCalledTimes(1);

      const failed = setup({ goal: { status } });
      failed.sessionRepository.save.mockRejectedValueOnce(
        new Error('falha ao gravar sessão'),
      );
      const failedResult = await failed.service.startBenchmarkRegeneration(
        failed.goal,
        '2027-01-13',
        NOW,
      );
      expect(failedResult.status).toBe('benchmark_failed');
      expect(failedResult.benchmarkDate).toBe('2027-01-13');
      expect(failed.goalRepository.update).toHaveBeenCalledWith(
        { id: 'goal-1', userId: 'user-1' },
        expect.objectContaining({
          status: 'benchmark_failed',
          benchmarkDate: '2027-01-13',
        }),
      );
    }
  });

  it('persiste benchmark_failed sem plano pendente parcial quando o ciclo falha', async () => {
    const mocks = setup();
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    try {
      mocks.sessionRepository.save.mockRejectedValueOnce(
        new Error('falha ao gravar sessão'),
      );

      const result = await mocks.service.startBenchmarkRegeneration(
        mocks.goal,
        '2027-01-13',
        NOW,
      );

      expect(result.status).toBe('benchmark_failed');
      expect(mocks.goalRepository.update).toHaveBeenCalledWith(
        { id: 'goal-1', userId: 'user-1' },
        expect.objectContaining({
          status: 'benchmark_failed',
          benchmarkDate: '2027-01-13',
          benchmarkBeforePlan: true,
        }),
      );
      expect(mocks.dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(mocks.redis.del).toHaveBeenCalledWith('plan-cycle:attempt:goal-1');
    } finally {
      consoleError.mockRestore();
    }
  });

  it('regenerateForUser exige benchmarkDate válido e inicia ciclo pendente sem gerar Plano completo', async () => {
    jest.useFakeTimers().setSystemTime(NOW);
    try {
      for (const benchmarkDate of [
        undefined,
        '2027-01-09',
        '2027/01/13',
        '2027-02-30',
        '2027-02-20',
        '2027-02-21',
      ]) {
        const {
          service,
          goalRepository,
          planRepository,
          athleteProfileService,
        } = setup();
        const error: unknown = await service
          .regenerateForUser('user-1', benchmarkDate)
          .catch((caught: unknown) => caught);
        expect((error as { getStatus: () => number }).getStatus()).toBe(400);
        expect(
          (error as { getResponse: () => { code?: string } }).getResponse()
            .code,
        ).toBe('INVALID_BENCHMARK_DATE');
        expect(goalRepository.update).not.toHaveBeenCalled();
        expect(planRepository.create).not.toHaveBeenCalled();
        expect(athleteProfileService.build).not.toHaveBeenCalled();
      }

      const valid = setup();
      const result = await valid.service.regenerateForUser(
        'user-1',
        '2027-01-13',
      );
      expect(result).toEqual({ regenerated: true });
      expect(valid.goalRepository.update).toHaveBeenCalledWith(
        { id: 'goal-1', userId: 'user-1' },
        expect.objectContaining({
          status: 'pending_benchmark',
          benchmarkDate: '2027-01-13',
          benchmarkBeforePlan: true,
        }),
      );
      expect(valid.planRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          goalId: 'goal-1',
          kind: 'benchmark',
          weekStart: new Date(2027, 0, 11).toISOString(),
        }),
      );
      expect(valid.athleteProfileService.build).not.toHaveBeenCalled();
      expect(valid.sessionRepository.save).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('retry de benchmark_failed recria o único plano pendente removendo restos e devolve pending_benchmark', async () => {
    const mocks = setup({
      goal: {
        status: 'benchmark_failed',
        benchmarkDate: '2027-01-13',
        benchmarkBeforePlan: true,
      },
    });
    const stalePlans = [
      pendingPlan({ id: 'plan-stale-1' }),
      pendingPlan({ id: 'plan-stale-2' }),
    ];
    mocks.planRepository.find.mockImplementation(
      (query?: { where?: Partial<TrainingPlan> }) =>
        Promise.resolve(
          stalePlans.filter((item) => matchesWhere(item, query?.where ?? {})),
        ),
    );

    const result = await mocks.service.retryBenchmarkCycle('goal-1', 'user-1');

    expect(result?.status).toBe('pending_benchmark');
    expect(result?.benchmarkDate).toBe('2027-01-13');
    expect(mocks.sessionRepository.delete).toHaveBeenCalledWith({
      planId: expect.objectContaining({
        value: ['plan-stale-1', 'plan-stale-2'],
      }),
    });
    expect(mocks.planRepository.delete).toHaveBeenCalledWith({
      id: expect.objectContaining({
        value: ['plan-stale-1', 'plan-stale-2'],
      }),
      userId: 'user-1',
      goalId: 'goal-1',
    });
    expect(mocks.planRepository.create).toHaveBeenCalledTimes(1);
    expect(mocks.planRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        goalId: 'goal-1',
        kind: 'benchmark',
        weekStart: new Date(2027, 0, 11).toISOString(),
      }),
    );
    expect(mocks.sessionRepository.create).toHaveBeenCalledTimes(1);
    expect(mocks.sessionRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        day: 'Qua',
        dayOrder: 2,
        type: 'benchmark',
        plannedDistance: 6500,
        plannedPace: 0,
      }),
    );
    expect(mocks.goalRepository.update).toHaveBeenCalledWith(
      { id: 'goal-1', userId: 'user-1' },
      { status: 'pending_benchmark' },
    );
  });

  it('mantém benchmark_failed e devolve a Meta quando a recriação do pendente falha', async () => {
    const mocks = setup({
      goal: {
        status: 'benchmark_failed',
        benchmarkDate: '2027-01-13',
        benchmarkBeforePlan: true,
      },
    });
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    try {
      mocks.sessionRepository.save.mockRejectedValueOnce(
        new Error('falha ao gravar sessão'),
      );

      const result = await mocks.service.retryBenchmarkCycle(
        'goal-1',
        'user-1',
      );

      expect(result?.status).toBe('benchmark_failed');
      expect(mocks.goalRepository.update).toHaveBeenCalledWith(
        { id: 'goal-1', userId: 'user-1' },
        { status: 'benchmark_failed' },
      );
      expect(mocks.redis.del).toHaveBeenCalledWith('plan-cycle:attempt:goal-1');
    } finally {
      consoleError.mockRestore();
    }
  });

  it('com a trava plan-cycle ocupada o retry de benchmark_failed devolve a Meta atual sem criar plano', async () => {
    const mocks = setup({
      goal: {
        status: 'benchmark_failed',
        benchmarkDate: '2027-01-13',
        benchmarkBeforePlan: true,
      },
    });
    mocks.redis.setNx.mockResolvedValueOnce(false);

    const result = await mocks.service.retryBenchmarkCycle('goal-1', 'user-1');

    expect(result?.status).toBe('benchmark_failed');
    expect(mocks.planRepository.create).not.toHaveBeenCalled();
    expect(mocks.sessionRepository.save).not.toHaveBeenCalled();
    expect(mocks.goalRepository.update).not.toHaveBeenCalled();
    expect(mocks.redis.del).not.toHaveBeenCalled();
  });

  it('adquire e libera plan-cycle:attempt:<goalId> no ciclo e no retry de benchmark_failed, inclusive em falha, e tolera Redis fora', async () => {
    const cycle = setup({ goal: { status: 'active' } });
    await cycle.service.startBenchmarkRegeneration(
      cycle.goal,
      '2027-01-13',
      NOW,
    );
    expect(cycle.redis.setNx).toHaveBeenCalledWith(
      'plan-cycle:attempt:goal-1',
      expect.any(String),
      60,
    );
    expect(cycle.redis.del).toHaveBeenCalledWith('plan-cycle:attempt:goal-1');

    const retry = setup({
      goal: {
        status: 'benchmark_failed',
        benchmarkDate: '2027-01-13',
        benchmarkBeforePlan: true,
      },
    });
    await retry.service.retryBenchmarkCycle('goal-1', 'user-1');
    expect(retry.redis.setNx).toHaveBeenCalledWith(
      'plan-cycle:attempt:goal-1',
      expect.any(String),
      60,
    );
    expect(retry.redis.del).toHaveBeenCalledWith('plan-cycle:attempt:goal-1');

    const failed = setup({
      goal: {
        status: 'benchmark_failed',
        benchmarkDate: '2027-01-13',
        benchmarkBeforePlan: true,
      },
    });
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    try {
      failed.sessionRepository.save.mockRejectedValueOnce(new Error('falha'));
      await failed.service.retryBenchmarkCycle('goal-1', 'user-1');
      expect(failed.redis.del).toHaveBeenCalledWith(
        'plan-cycle:attempt:goal-1',
      );
    } finally {
      consoleError.mockRestore();
    }

    const noRedis = setup({ goal: { status: 'active' } });
    noRedis.redis.setNx.mockRejectedValue(new Error('Redis fora'));
    const result = await noRedis.service.startBenchmarkRegeneration(
      noRedis.goal,
      '2027-01-13',
      NOW,
    );
    expect(result.status).toBe('pending_benchmark');
    expect(noRedis.planRepository.create).toHaveBeenCalledTimes(1);
    expect(noRedis.redis.del).not.toHaveBeenCalled();
  });
});

describe('exceção de idade abaixo de 12 anos e composição 12–13 (F08-T04)', () => {
  const NOW = new Date(2026, 8, 16, 10, 0, 0);

  function minorProfile(overrides: Partial<AthleteProfile> = {}) {
    return makeProfile({
      age: 11,
      level: 'intermediate',
      hasData: true,
      recentWeeklyKm: 30,
      peakWeeklyKm: 32,
      longestRunKm: 8,
      recentBestEfforts: [
        {
          distanceKm: 3,
          timeSeconds: 810,
          paceSecondsPerKm: 270,
          source: 'laps',
          achievedAt: '2026-09-08T12:00:00.000Z',
        },
      ],
      verifiedBenchmark: {
        time: 780,
        pace: 260,
        level: 'advanced',
        verifiedAt: '2026-09-08T12:00:00.000Z',
      },
      ...overrides,
    });
  }

  function setupConservative(options?: {
    goal?: Partial<Goal>;
    profile?: Partial<AthleteProfile>;
    previousPlans?: TrainingPlan[];
  }) {
    const goal = makeGoal({
      id: 'goal-minor',
      userId: 'user-1',
      status: 'active',
      benchmarkDate: null,
      benchmarkBeforePlan: true,
      targetDistance: 10000,
      targetDate: '2026-12-06T15:00:00.000Z',
      ...options?.goal,
    });
    const profile = minorProfile(options?.profile);
    const mocks = createMocks(profile);
    mocks.athleteProfileService.getAge.mockResolvedValue(profile.age ?? 11);
    mocks.goalRepository.findOne.mockResolvedValue(goal);
    mocks.planRepository.find.mockImplementation(
      (query?: { where?: Partial<TrainingPlan> }) => {
        if (query?.where?.kind === 'plan') {
          return Promise.resolve(options?.previousPlans ?? []);
        }
        return Promise.resolve([]);
      },
    );
    return { ...mocks, goal, profile };
  }

  function savedSessions(
    sessionRepository: ReturnType<typeof createMocks>['sessionRepository'],
  ): TrainingSession[] {
    return (
      sessionRepository.save.mock.calls as Array<
        [TrainingSession | TrainingSession[]]
      >
    ).flatMap((call) => (Array.isArray(call[0]) ? call[0] : [call[0]]));
  }

  it('gera Plano conservador abaixo de 12 anos sem Melhores tempos recentes nem Benchmark verificado e respeita a política de idade', async () => {
    const previousPlan = {
      id: 'plan-old',
      userId: 'user-1',
      goalId: 'goal-minor',
      weekStart: new Date(2026, 8, 7).toISOString(),
      kind: 'plan',
      supersededAt: null,
      sessions: [],
    } as TrainingPlan;
    const {
      service,
      goal,
      planRepository,
      sessionRepository,
      goalRepository,
      athleteProfileService,
    } = setupConservative({ previousPlans: [previousPlan] });

    const result = await service.generateConservativePlanForMinor(goal, NOW);

    expect(result.status).toBe('active');
    expect(result.benchmarkBeforePlan).toBe(true);
    expect(athleteProfileService.build).toHaveBeenCalledWith(
      'user-1',
      goal,
      NOW,
      { recentOnly: true },
    );
    expect(planRepository.create).toHaveBeenCalled();
    const createdPlans = planRepository.create.mock.calls.map(
      (call) =>
        call[0] as Partial<TrainingPlan> & { sessions?: TrainingSession[] },
    );
    expect(createdPlans.every((plan) => plan.kind === 'plan')).toBe(true);
    const allSavedSessions = savedSessions(sessionRepository);
    expect(allSavedSessions.some((item) => item.type === 'benchmark')).toBe(
      false,
    );

    const fallback = fallbackPacesForLevel('intermediate', {
      targetDistanceMeters: goal.targetDistance,
      targetTime: goal.targetTime,
      totalWeeks: 12,
    }).paces;
    expect(
      allSavedSessions.find((item) => item.type === 'easy')?.plannedPace,
    ).toBe(fallback.easy);

    const savedPlans = planRepository.save.mock.calls.map((call) => call[0]);
    for (const plan of savedPlans) {
      for (const session of (plan.sessions ?? []).filter(
        (item) => item.type !== 'rest' && item.type !== 'race',
      )) {
        expect(session.plannedDistance).toBeLessThanOrEqual(6000);
      }
      expect(countQualitySessions(plan.sessions ?? [])).toBeLessThanOrEqual(1);
      expect(weekVolume(plan)).toBeLessThanOrEqual(20000 + 1);
    }

    const notes = allCoachNotes(planRepository);
    expect(notes).toContain('base conservadora da sua faixa de idade');
    expect(notes).not.toContain('Benchmark de 3 km verificado');
    expect(notes).not.toContain('Plano calibrado pelas suas últimas');
    const supersededPlan = (
      planRepository.update.mock.calls as Array<[unknown, unknown]>
    ).find(
      (call) =>
        typeof call[1] === 'object' &&
        call[1] !== null &&
        (call[1] as { supersededAt?: Date }).supersededAt instanceof Date,
    );
    expect(supersededPlan?.[1]).toEqual({ supersededAt: NOW });
    expect(goalRepository.update).toHaveBeenCalledWith(
      { userId: 'user-1', status: 'active', id: Not('goal-minor') },
      { status: 'superseded' },
    );
    expect(goalRepository.update).toHaveBeenCalledWith(
      { id: 'goal-minor', userId: 'user-1' },
      { status: 'active', benchmarkBeforePlan: true },
    );
  });

  it('falha da geração conservadora abaixo de 12 remove planos parciais e deixa plan_failed', async () => {
    const {
      service,
      goal,
      planRepository,
      sessionRepository,
      goalRepository,
      redis,
    } = setupConservative();
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    try {
      sessionRepository.save.mockRejectedValueOnce(new Error('falha'));

      const result = await service.generateConservativePlanForMinor(goal, NOW);

      expect(result.status).toBe('plan_failed');
      expect(planRepository.delete).toHaveBeenCalledWith({
        id: expect.objectContaining({ value: ['plan-1'] }),
      });
      expect(goalRepository.update).toHaveBeenCalledWith(
        { id: 'goal-minor', userId: 'user-1' },
        { status: 'plan_failed', benchmarkBeforePlan: true },
      );
      expect(
        (planRepository.update.mock.calls as Array<[unknown, unknown]>).some(
          (call) =>
            typeof call[1] === 'object' &&
            call[1] !== null &&
            (call[1] as { supersededAt?: Date }).supersededAt instanceof Date,
        ),
      ).toBe(false);
      expect(redis.del).toHaveBeenCalledWith('plan-cycle:attempt:goal-minor');
    } finally {
      consoleError.mockRestore();
    }
  });

  it('retry de plan_failed abaixo de 12 refaz o Plano conservador direto', async () => {
    const { service, goal, sessionRepository, athleteProfileService, redis } =
      setupConservative({
        goal: { status: 'plan_failed' },
      });

    const result = await service.generatePlanAfterBenchmark(
      goal.id,
      'user-1',
      NOW,
    );

    expect(result?.status).toBe('active');
    expect(result?.benchmarkBeforePlan).toBe(true);
    expect(athleteProfileService.getAge).toHaveBeenCalledWith('user-1');
    expect(athleteProfileService.build).toHaveBeenCalledWith(
      'user-1',
      goal,
      NOW,
      { recentOnly: true },
    );
    expect(
      savedSessions(sessionRepository).some(
        (item) => item.type === 'benchmark',
      ),
    ).toBe(false);
    expect(redis.del).toHaveBeenCalledWith('plan-cycle:attempt:goal-minor');
  });

  it('ignora benchmarkDate inválido na regeneração abaixo de 12 anos sem criar espera', async () => {
    const {
      service,
      planRepository,
      sessionRepository,
      athleteProfileService,
    } = setupConservative();

    const result = await service.regenerateForUser('user-1', 'data-invalida');

    expect(result).toEqual({ regenerated: true });
    expect(athleteProfileService.getAge).toHaveBeenCalledWith('user-1');
    expect(athleteProfileService.build).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ id: 'goal-minor' }),
      expect.any(Date),
      { recentOnly: true },
    );
    expect(planRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ goalId: 'goal-minor', kind: 'plan' }),
    );
    expect(
      (planRepository.create.mock.calls as Array<[Partial<TrainingPlan>]>).some(
        (call) => call[0]?.kind === 'benchmark',
      ),
    ).toBe(false);
    expect(
      savedSessions(sessionRepository).some(
        (item) => item.type === 'benchmark',
      ),
    ).toBe(false);
  });

  it('cria plano pendente de 4,5 km para 12–13 anos mantendo plannedPace 0 e notas por esforço', async () => {
    for (const age of [12, 13]) {
      const mocks = createMocks(makeProfile());
      mocks.athleteProfileService.getAge.mockResolvedValue(age);
      const goal = makeGoal({ id: `goal-${age}`, userId: 'user-1' });

      const plan = await mocks.service.startBenchmarkCycle(goal, '2027-01-13');

      expect(mocks.athleteProfileService.getAge).toHaveBeenCalledWith('user-1');
      expect(mocks.planRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-1',
          goalId: `goal-${age}`,
          weekStart: new Date(2027, 0, 11).toISOString(),
          kind: 'benchmark',
          plannedWeeklyKm: 4500,
          supersededAt: null,
        }),
      );
      expect(mocks.sessionRepository.create).toHaveBeenCalledTimes(1);
      expect(mocks.sessionRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          day: 'Qua',
          dayOrder: 2,
          type: 'benchmark',
          plannedDistance: 4500,
          plannedPace: 0,
          completed: false,
        }),
      );
      const createdSession = mocks.sessionRepository.create.mock
        .calls[0][0] as { notes: string };
      expect(createdSession.notes).toContain('1 km de aquecimento leve');
      expect(createdSession.notes).toContain('3 km fortes');
      expect(createdSession.notes).toContain('0,5 km de desaquecimento leve');
      expect(createdSession.notes).toContain(
        'ritmo forte, mas sustentável, sem pace prescrito',
      );
      expect(createdSession.notes).not.toMatch(/\d+:\d{2}/);
      expect(createdSession.notes.toLowerCase()).not.toContain('bpm');
      expect(plan?.sessions).toHaveLength(1);
    }
  });

  it('não cria plano pendente nem sessão abaixo de 12 anos', async () => {
    const mocks = createMocks(makeProfile());
    mocks.athleteProfileService.getAge.mockResolvedValue(11);

    const error: unknown = await mocks.service
      .startBenchmarkCycle(
        makeGoal({ id: 'goal-11', userId: 'user-1' }),
        '2027-01-13',
      )
      .catch((caught: unknown) => caught);

    expect((error as { getStatus: () => number }).getStatus()).toBe(400);
    expect(
      (error as { getResponse: () => { code?: string } }).getResponse().code,
    ).toBe('AGE_POLICY');
    expect(mocks.planRepository.create).not.toHaveBeenCalled();
    expect(mocks.sessionRepository.create).not.toHaveBeenCalled();
  });

  it('preserva a composição adulta de 6,5 km no plano pendente', async () => {
    const mocks = createMocks(makeProfile());
    mocks.athleteProfileService.getAge.mockResolvedValue(30);

    const plan = await mocks.service.startBenchmarkCycle(
      makeGoal({ id: 'goal-adult', userId: 'user-1' }),
      '2027-01-13',
    );

    expect(mocks.planRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'benchmark',
        plannedWeeklyKm: 6500,
      }),
    );
    expect(mocks.sessionRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'benchmark',
        plannedDistance: 6500,
        plannedPace: 0,
      }),
    );
    expect(plan?.sessions?.[0]?.plannedDistance).toBe(6500);
  });

  it('respeita a política de idade no ciclo de 12–13 anos', async () => {
    const goal = makeGoal({
      id: 'goal-teen',
      userId: 'user-1',
      status: 'pending_benchmark',
      benchmarkBeforePlan: true,
      benchmarkDate: '2026-09-15',
      threeKmTime: 900,
      threeKmVerifiedAt: new Date('2026-09-15T12:00:00.000Z'),
      targetDistance: 10000,
      targetDate: '2026-12-06T15:00:00.000Z',
    });
    const profile = makeProfile({
      age: 13,
      level: 'intermediate',
      hasData: false,
      recentWeeklyKm: 0,
      peakWeeklyKm: 0,
      longestRunKm: 0,
      recentBestEfforts: [],
      recentLongest90dKm: 0,
      referenceLongestKm: 0,
      recentForm: {
        windowStart: '2026-08-17T03:00:00.000Z',
        windowEnd: '2026-09-07T03:00:00.000Z',
        weeks: 3,
        hasData: false,
        runs: 0,
        weeklyKm: 0,
        peakWeeklyKm: 0,
        runsPerWeek: 0,
        longestKm: 0,
      },
    });
    const mocks = createMocks(profile);
    mocks.athleteProfileService.getAge.mockResolvedValue(13);
    mocks.goalRepository.findOne.mockResolvedValue(goal);

    const result = await mocks.service.generatePlanAfterBenchmark(
      goal.id,
      'user-1',
      NOW,
    );

    expect(result?.status).toBe('active');
    const plansSaved = mocks.planRepository.save.mock.calls.map(
      (call) => call[0],
    );
    expect(plansSaved.length).toBeGreaterThan(0);
    for (const plan of plansSaved) {
      for (const session of (plan.sessions ?? []).filter(
        (item) => item.type !== 'rest' && item.type !== 'race',
      )) {
        expect(session.plannedDistance).toBeLessThanOrEqual(6000);
      }
      expect(countQualitySessions(plan.sessions ?? [])).toBeLessThanOrEqual(1);
      expect(weekVolume(plan)).toBeLessThanOrEqual(20000 + 1);
    }
    expect(
      savedSessions(mocks.sessionRepository).some(
        (item) => item.type === 'benchmark',
      ),
    ).toBe(false);
  });
});
