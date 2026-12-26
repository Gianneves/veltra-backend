import { BadRequestException } from '@nestjs/common';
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
    longestRunDistance: 10000,
    longestRunTime: 3600,
    milestones: [],
    ...overrides,
  } as Goal;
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
  };

  const activityRepository = {
    find: jest.fn(() => Promise.resolve([] as Activity[])),
    findOne: jest.fn(() => Promise.resolve(null)),
  };

  const athleteProfileService = {
    build: jest.fn(() => Promise.resolve(profile)),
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

  const service = new TrainingPlansService(
    planRepository as any,
    sessionRepository as any,
    goalRepository as any,
    activityRepository as any,
    athleteProfileService as any,
    aiService as any,
    aiProviderState,
    activityMatcher as any,
    {} as any,
  );

  return {
    service,
    planRepository,
    sessionRepository,
    activityRepository,
    athleteProfileService,
    aiService,
    aiProviderState,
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
    options: { age?: number; plannedWeeklyKm?: number } = {},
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
    const athleteProfileService = {
      getAge: jest.fn(
        (): Promise<number | undefined> => Promise.resolve(options.age),
      ),
    };
    const manager = {
      getRepository: (entity: unknown) =>
        entity === TrainingPlan ? planRepository : sessionRepository,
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
    );
    return {
      service,
      store,
      plan,
      sessionRepository,
      planRepository,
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
        (options: { where: { userId: string; status: string } }) =>
          Promise.resolve(
            options.where?.userId === 'user-1' &&
              options.where?.status === 'active'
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

  function matchesWhere<T>(item: T, where: Partial<T>): boolean {
    return Object.entries(where).every(
      ([key, value]) => item[key as keyof T] === value,
    );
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
      where: { userId: 'user-1', status: 'active' },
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
      findOne: jest.fn(
        (query: { where: { userId: string; weekStart: string } }) =>
          Promise.resolve(
            plans.find(
              (plan) =>
                plan.userId === query.where.userId &&
                plan.weekStart === query.where.weekStart,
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
      where: { userId: 'user-1', status: 'active' },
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
            .filter((item) =>
              Object.entries(options.where ?? {}).every(
                ([key, value]) => item[key as keyof TrainingPlan] === value,
              ),
            )
            .map(withSessions),
        ),
      ),
      findOne: jest.fn((options: { where: Partial<TrainingPlan> }) => {
        const found = state.plans.find((item) =>
          Object.entries(options.where ?? {}).every(
            ([key, value]) => item[key as keyof TrainingPlan] === value,
          ),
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
        (options: { where: { userId: string; status: string } }) =>
          Promise.resolve(
            options.where?.userId === 'user-1' &&
              options.where?.status === 'active'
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
