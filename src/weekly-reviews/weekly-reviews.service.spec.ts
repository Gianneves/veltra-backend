import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Activity } from 'src/activities/entities/activity.entity';
import { buildRecentActivitySummary } from 'src/activities/recent-activity-summary';
import { AchievementsService } from 'src/achievements/achievements.service';
import { AiService } from 'src/ai/ai.service';
import type { BodyMeasurementsSnapshot } from 'src/body-measurements/body-measurements-context';
import { BodyMeasurementsService } from 'src/body-measurements/body-measurements.service';
import { ProposalValidationService } from 'src/coach/proposal-validation.service';
import { Goal } from 'src/goals/entities/goal.entity';
import { HealthAlertsService } from 'src/health/health-alerts.service';
import { RedisService } from 'src/redis/redis.service';
import { StrengthWorkout } from 'src/strength-workouts/entities/strength-workout.entity';
import { StrengthWorkoutExercise } from 'src/strength-workouts/entities/strength-workout-exercise.entity';
import { StrengthWorkoutsService } from 'src/strength-workouts/strength-workouts.service';
import { AthleteProfileService } from 'src/training-plans/athlete-profile.service';
import { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import { WeeklyReview } from './entities/weekly-review.entity';
import { WeeklyReviewsService } from './weekly-reviews.service';
import { buildWeeklyReviewInputHash } from './weekly-review-context';

const NOW = new Date(2026, 11, 2, 12, 0, 0); // quarta-feira, 02/12/2026
const WEEK_START = new Date(2026, 10, 30); // segunda-feira, 30/11/2026
const WEEK_START_ISO = WEEK_START.toISOString();
const PREV_WEEK_START = new Date(2026, 10, 23); // segunda-feira, 23/11/2026
const PREV_WEEK_START_ISO = PREV_WEEK_START.toISOString();
const NEXT_WEEK_START_ISO = new Date(2026, 11, 7).toISOString();
const WEEK_END = new Date(2026, 11, 7); // segunda-feira seguinte, 07/12/2026
const AFTER_WEEK = new Date(2026, 11, 8, 9, 0, 0); // terça seguinte, 08/12/2026
const REVIEW_ID = '0190a000-0000-7000-8000-000000000001';

const longRun = {
  id: 'session-long',
  planId: 'plan-1',
  day: 'Qua',
  dayOrder: 2,
  type: 'long_run',
  plannedDistance: 18000,
  plannedPace: 360,
  completed: true,
  activityId: 'activity-long',
  actualDistance: 18400,
  actualPace: 365,
} as TrainingSession;

const easy = {
  id: 'session-easy',
  planId: 'plan-1',
  day: 'Ter',
  dayOrder: 1,
  type: 'easy',
  plannedDistance: 5000,
  plannedPace: 380,
  completed: false,
  activityId: null,
  actualDistance: null,
  actualPace: null,
} as TrainingSession;

const plan = {
  id: 'plan-1',
  userId: 'user-1',
  goalId: 'goal-1',
  weekStart: WEEK_START_ISO,
  focus: 'Base',
  coachNotes: 'Semana de base',
  sessions: [longRun, easy],
} as TrainingPlan;

const previousPlan = {
  id: 'plan-prev',
  userId: 'user-1',
  goalId: 'goal-1',
  weekStart: PREV_WEEK_START_ISO,
  focus: 'Base',
  coachNotes: null,
  sessions: [{ ...longRun, id: 'session-prev-long', planId: 'plan-prev' }],
} as TrainingPlan;

const nextPlan = {
  id: 'plan-2',
  userId: 'user-1',
  goalId: 'goal-1',
  weekStart: NEXT_WEEK_START_ISO,
  focus: 'Progressão',
  coachNotes: null,
  sessions: [
    {
      id: 'next-rest',
      planId: 'plan-2',
      day: 'Seg',
      dayOrder: 0,
      type: 'rest',
      plannedDistance: 0,
      plannedPace: 0,
    },
    {
      id: 'next-easy',
      planId: 'plan-2',
      day: 'Ter',
      dayOrder: 1,
      type: 'easy',
      plannedDistance: 5000,
      plannedPace: 380,
    },
  ],
} as TrainingPlan;

const proposal = {
  key: 'abc123abc123',
  sessionId: 'next-easy',
  planId: 'plan-2',
  weekStart: NEXT_WEEK_START_ISO,
  before: {
    day: 'Ter',
    type: 'easy',
    plannedDistance: 5000,
    plannedPace: 380,
  },
  changes: { plannedDistance: 6000 },
  reason: 'Ajuste leve',
};

const activity = {
  id: 'activity-long',
  activityStravaId: 1,
  elapsed_time: 6700,
  moving_time: 6716,
  name: 'Longão',
  type: 'Run',
  sport_type: 'Run',
  distance: 18400,
  start_date: new Date(2026, 11, 2, 7, 0, 0),
} as Activity;

const extraActivity = {
  id: 'activity-extra',
  activityStravaId: 2,
  elapsed_time: 1600,
  moving_time: 1500,
  name: 'Corrida extra',
  type: 'Run',
  sport_type: 'Run',
  distance: 5000,
  start_date: new Date(2026, 11, 3, 8, 0, 0),
} as Activity;

const strengthExercise = (
  overrides: Partial<StrengthWorkoutExercise> = {},
): StrengthWorkoutExercise =>
  ({
    id: 'exercise-1',
    workoutId: 'workout-1',
    position: 0,
    name: 'Supino',
    sets: 3,
    reps: 10,
    loadKg: 40,
    ...overrides,
  }) as StrengthWorkoutExercise;

const strengthWorkout = (
  overrides: Partial<StrengthWorkout> = {},
): StrengthWorkout =>
  ({
    id: 'workout-1',
    userId: 'user-1',
    date: '2026-12-01',
    name: 'Upper 1',
    completed: false,
    exercises: [strengthExercise()],
    ...overrides,
  }) as StrengthWorkout;

const profile = {
  level: 'intermediate',
  hasData: true,
  recentWeeklyKm: 42,
  peakWeeklyKm: 48,
  typicalWeeklyKm: 45,
  longestRunKm: 18,
  runsPerWeek: 4,
};

const aiContent = {
  overview: 'Semana consistente, com o longão cumprido.',
  wentWell: ['Longão concluído', 'Volume dentro do planejado'],
  toImprove: ['Sessões leves ainda pendentes'],
  goalLink: 'O longão aproxima do objetivo da meia maratona.',
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

const activeGoal = {
  id: 'goal-1',
  userId: 'user-1',
  title: 'Meta de teste',
  targetDistance: 10000,
  targetDate: '2026-12-20',
  discipline: 'Corrida de rua',
  currentProgress: 0,
  status: 'active',
  daysPerWeek: 4,
  longRunDay: 'Sáb',
  threeKmTime: 0,
} as Goal;

function matchesGoalStatus(actual: string, condition: unknown): boolean {
  if (typeof condition === 'string') return actual === condition;
  if (condition && typeof condition === 'object' && 'type' in condition) {
    const operator = condition as { type: string; value?: unknown };
    if (operator.type === 'not') return actual !== operator.value;
  }
  return true;
}

describe('WeeklyReviewsService', () => {
  let service: WeeklyReviewsService;
  let reviewRepository: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    manager: { transaction: jest.Mock };
  };
  let planRepository: { findOne: jest.Mock; find: jest.Mock };
  let activityRepository: { find: jest.Mock };
  let goalRepository: { findOne: jest.Mock };
  let athleteProfileService: { build: jest.Mock };
  let aiService: { generateWeeklyReview: jest.Mock };
  let proposalValidationService: { validateProposals: jest.Mock };
  let achievementsService: { getAchievements: jest.Mock };
  let healthAlertsService: { getAlerts: jest.Mock };
  let bodyMeasurementsService: { getSnapshot: jest.Mock };
  let redisService: { setNx: jest.Mock; get: jest.Mock };
  let strengthWorkoutsService: { findInDateRange: jest.Mock };
  let storedReview: WeeklyReview | null;
  let reviewSequence: number;

  beforeEach(async () => {
    storedReview = null;
    reviewSequence = 0;

    reviewRepository = {
      findOne: jest.fn(
        (options: {
          where: {
            planId?: string;
            userId: string;
            id?: string;
            plan?: { goalId: string };
          };
          order?: { weekStart: string };
        }) => {
          if (!storedReview) return Promise.resolve(null);
          const { where } = options;
          if (where.id) {
            return Promise.resolve(
              storedReview.id === where.id &&
                storedReview.userId === where.userId
                ? storedReview
                : null,
            );
          }
          if (where.planId) {
            return Promise.resolve(
              storedReview.planId === where.planId &&
                storedReview.userId === where.userId
                ? storedReview
                : null,
            );
          }
          if (where.plan?.goalId) {
            const reviewPlan = [plan, previousPlan, nextPlan].find(
              (item) => item.id === storedReview?.planId,
            );
            return Promise.resolve(
              storedReview.userId === where.userId &&
                reviewPlan?.goalId === where.plan.goalId
                ? storedReview
                : null,
            );
          }
          // Busca da revisão mais recente do atleta (sem plano nem id).
          return Promise.resolve(
            storedReview.userId === where.userId ? storedReview : null,
          );
        },
      ),
      create: jest.fn((value: Partial<WeeklyReview>) => ({
        ...value,
        id: value.id ?? `review-${++reviewSequence}`,
      })),
      save: jest.fn((value: WeeklyReview) => {
        if (
          storedReview &&
          storedReview.id !== value.id &&
          storedReview.planId === value.planId
        ) {
          throw Object.assign(new Error('duplicate key'), { code: '23505' });
        }
        storedReview = {
          ...value,
          id: value.id ?? 'review-1',
          createdAt: value.createdAt ?? NOW,
          updatedAt: NOW,
        } as WeeklyReview;
        return Promise.resolve(storedReview);
      }),
      manager: {
        transaction: jest.fn(
          (
            callback: (manager: {
              getRepository: () => unknown;
            }) => Promise<unknown>,
          ) => callback({ getRepository: () => reviewRepository }),
        ),
      },
    };
    planRepository = {
      findOne: jest.fn(
        (options: {
          where: {
            id?: string;
            userId: string;
            weekStart?: string;
            goalId?: string;
          };
        }) => {
          const { where } = options;
          const plans = [plan, previousPlan];
          return Promise.resolve(
            plans.find(
              (item) =>
                item.userId === where.userId &&
                (where.id === undefined || item.id === where.id) &&
                (where.weekStart === undefined ||
                  item.weekStart === where.weekStart) &&
                (where.goalId === undefined || item.goalId === where.goalId),
            ) ?? null,
          );
        },
      ),
      find: jest.fn().mockResolvedValue([]),
    };
    activityRepository = { find: jest.fn().mockResolvedValue([activity]) };
    goalRepository = {
      findOne: jest.fn(
        (options: { where: { userId: string; status: unknown } }) =>
          Promise.resolve(
            options.where?.userId === 'user-1' &&
              matchesGoalStatus('active', options.where?.status)
              ? activeGoal
              : null,
          ),
      ),
    };
    athleteProfileService = {
      build: jest.fn().mockResolvedValue(profile),
    };
    aiService = {
      generateWeeklyReview: jest.fn().mockResolvedValue({
        content: aiContent,
        proposals: [],
        malformedProposals: false,
      }),
    };
    proposalValidationService = {
      validateProposals: jest
        .fn()
        .mockResolvedValue({ proposals: [], rejections: [] }),
    };
    achievementsService = {
      getAchievements: jest.fn().mockResolvedValue({
        trophies: [],
        bestEfforts: [],
        predictions: [],
      }),
    };
    healthAlertsService = { getAlerts: jest.fn().mockResolvedValue([]) };
    bodyMeasurementsService = {
      getSnapshot: jest.fn().mockResolvedValue(null),
    };
    redisService = {
      setNx: jest.fn().mockResolvedValue(true),
      get: jest.fn().mockResolvedValue(null),
    };
    strengthWorkoutsService = {
      findInDateRange: jest.fn().mockResolvedValue([]),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WeeklyReviewsService,
        {
          provide: getRepositoryToken(WeeklyReview),
          useValue: reviewRepository,
        },
        { provide: getRepositoryToken(TrainingPlan), useValue: planRepository },
        { provide: getRepositoryToken(Activity), useValue: activityRepository },
        { provide: getRepositoryToken(Goal), useValue: goalRepository },
        { provide: AthleteProfileService, useValue: athleteProfileService },
        { provide: AiService, useValue: aiService },
        { provide: AchievementsService, useValue: achievementsService },
        { provide: HealthAlertsService, useValue: healthAlertsService },
        {
          provide: BodyMeasurementsService,
          useValue: bodyMeasurementsService,
        },
        { provide: RedisService, useValue: redisService },
        {
          provide: ProposalValidationService,
          useValue: proposalValidationService,
        },
        {
          provide: StrengthWorkoutsService,
          useValue: strengthWorkoutsService,
        },
      ],
    }).compile();

    service = module.get<WeeklyReviewsService>(WeeklyReviewsService);
  });

  it('grava a revisão pendente e devolve parcial na leitura seguinte com o longão concluído', async () => {
    const first = await service.getForWeek('user-1', WEEK_START_ISO, NOW);

    expect(first.state).toBe('pending');
    expect(first.review?.status).toBe('pending');
    expect(first.review?.metrics.longRun).toEqual({
      plannedKm: 18000,
      actualKm: 18400,
      status: 'done',
    });

    await flush();

    const second = await service.getForWeek('user-1', WEEK_START_ISO, NOW);

    expect(second.state).toBe('partial');
    expect(second.review?.status).toBe('partial');
    expect(second.review?.content).toMatchObject({
      overview: aiContent.overview,
      wentWell: aiContent.wentWell,
      toImprove: aiContent.toImprove,
      goalLink: aiContent.goalLink,
      achievements: [],
    });
    expect(second.review?.metrics.plannedKm).toBe(23000);
    expect(second.review?.metrics.actualKm).toBe(18400);
    expect(second.review?.generatedAt).not.toBeNull();
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(1);
  });

  it('não chama a IA sem plano, em semana futura ou sem âncora', async () => {
    planRepository.findOne.mockResolvedValueOnce(null);
    const noPlan = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    expect(noPlan.state).toBe('no_plan');
    expect(noPlan.review).toBeNull();

    planRepository.findOne.mockResolvedValueOnce({
      ...plan,
      weekStart: NEXT_WEEK_START_ISO,
    });
    const future = await service.getForWeek('user-1', NEXT_WEEK_START_ISO, NOW);
    expect(future.state).toBe('not_started');
    expect(future.review).toBeNull();

    planRepository.findOne.mockResolvedValueOnce({
      ...plan,
      sessions: [easy],
    });
    const waiting = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    expect(waiting.state).toBe('waiting_anchor');
    expect(waiting.anchor).toEqual({ type: null, completed: false });
    expect(waiting.review).toBeNull();

    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
    expect(redisService.setNx).not.toHaveBeenCalled();
  });

  it('mantém uma revisão por plano sob leituras concorrentes', async () => {
    redisService.setNx.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    const [first, second] = await Promise.all([
      service.getForWeek('user-1', WEEK_START_ISO, NOW),
      service.getForWeek('user-1', WEEK_START_ISO, NOW),
    ]);

    await flush();

    expect(first.review?.id).toBe(second.review?.id);
    expect(storedReview?.planId).toBe(plan.id);
    expect(storedReview?.status).toBe('partial');
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(1);
  });

  it('não devolve revisão de outro atleta', async () => {
    storedReview = {
      id: 'review-1',
      userId: 'user-1',
      planId: plan.id,
      weekStart: WEEK_START_ISO,
      status: 'partial',
    } as WeeklyReview;

    const result = await service.getForWeek('user-2', WEEK_START_ISO, NOW);

    expect(result.state).toBe('no_plan');
    expect(result.review).toBeNull();
  });

  it('devolve a revisão da semana atual e dispara a geração quando elegível', async () => {
    const first = await service.getLatest('user-1', NOW);

    expect(first.weekStart).toBe(WEEK_START_ISO);
    expect(first.review?.status).toBe('pending');
    expect(first.currentWeek).toEqual({
      weekStart: WEEK_START_ISO,
      hasPlan: true,
      state: 'pending',
    });

    await flush();

    const second = await service.getLatest('user-1', NOW);

    expect(second.review?.status).toBe('partial');
    expect(second.currentWeek.state).toBe('partial');
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(1);
  });

  it('sem revisão na semana atual devolve a mais recente e o estado da semana atual', async () => {
    storedReview = {
      id: 'review-prev',
      userId: 'user-1',
      planId: previousPlan.id,
      weekStart: PREV_WEEK_START_ISO,
      status: 'final',
      content: { ...aiContent, achievements: [] },
      proposals: [],
      decisions: [],
      generatedAt: PREV_WEEK_START,
      finalizedAt: PREV_WEEK_START,
      includedActivityIds: ['activity-long'],
      updatedAt: PREV_WEEK_START,
    } as WeeklyReview;
    planRepository.findOne.mockResolvedValueOnce({
      ...plan,
      sessions: [easy],
    });

    const result = await service.getLatest('user-1', NOW);

    expect(result.weekStart).toBe(PREV_WEEK_START_ISO);
    expect(result.review?.id).toBe('review-prev');
    expect(result.currentWeek).toEqual({
      weekStart: WEEK_START_ISO,
      hasPlan: true,
      state: 'waiting_anchor',
    });
    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
  });

  it('sem plano e sem revisão devolve review nulo e no_plan', async () => {
    planRepository.findOne.mockResolvedValueOnce(null);

    const result = await service.getLatest('user-1', NOW);

    expect(result.review).toBeNull();
    expect(result.weekStart).toBeNull();
    expect(result.currentWeek).toEqual({
      weekStart: WEEK_START_ISO,
      hasPlan: false,
      state: 'no_plan',
    });
    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
  });

  it('a revisão mais recente respeita o escopo do atleta', async () => {
    storedReview = {
      id: 'review-1',
      userId: 'user-1',
      planId: plan.id,
      weekStart: WEEK_START_ISO,
      status: 'partial',
    } as WeeklyReview;

    const result = await service.getLatest('user-2', NOW);

    expect(result.review).toBeNull();
    expect(result.currentWeek.state).toBe('no_plan');
  });

  it('marca failed sem derrubar a leitura quando a IA falha', async () => {
    aiService.generateWeeklyReview.mockRejectedValue(new Error('fora do ar'));

    const first = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    expect(first.state).toBe('pending');

    await flush();

    const second = await service.getForWeek('user-1', WEEK_START_ISO, NOW);

    expect(second.state).toBe('failed');
    expect(second.review?.status).toBe('failed');
    expect(second.review?.content).toBeNull();
    expect(second.review?.metrics).toBeDefined();
  });

  it('a trava impede duas gerações da mesma semana', async () => {
    storedReview = {
      id: 'review-1',
      userId: 'user-1',
      planId: plan.id,
      weekStart: WEEK_START_ISO,
      status: 'pending',
      updatedAt: new Date(NOW.getTime() - 120000),
    } as WeeklyReview;
    redisService.setNx.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await Promise.all([
      service.getForWeek('user-1', WEEK_START_ISO, NOW),
      service.getForWeek('user-1', WEEK_START_ISO, NOW),
    ]);
    await flush();

    expect(redisService.setNx).toHaveBeenCalledTimes(2);
    expect(redisService.setNx).toHaveBeenCalledWith(
      'weekly-review:attempt:plan-1',
      expect.any(String),
      60,
    );
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(1);
  });

  it('com Redis fora a geração segue sem trava', async () => {
    redisService.setNx.mockRejectedValue(new Error('redis fora'));

    const first = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    expect(first.state).toBe('pending');

    await flush();

    const second = await service.getForWeek('user-1', WEEK_START_ISO, NOW);

    expect(second.state).toBe('partial');
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(1);
  });

  it('não chama a IA de novo quando o insumo não mudou', async () => {
    await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    await flush();

    const second = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    const third = await service.getForWeek('user-1', WEEK_START_ISO, NOW);

    expect(second.state).toBe('partial');
    expect(third.state).toBe('partial');
    expect(second.review?.id).toBe(third.review?.id);
    expect(second.review?.lateActivities).toBeNull();
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(1);
  });

  it('passa o resumo rico montado ao contexto e ao hash', async () => {
    await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    await flush();

    const [contextArg] = aiService.generateWeeklyReview.mock.calls[0] as [
      string,
    ];
    const context = JSON.parse(contextArg) as {
      resumoRicoDeCorridasRecentes: {
        corridas: Array<{ nome: string }>;
        melhoresTemposRecentes: unknown[];
      };
    };
    expect(context.resumoRicoDeCorridasRecentes.corridas[0].nome).toBe(
      'Longão',
    );
    expect(
      Array.isArray(
        context.resumoRicoDeCorridasRecentes.melhoresTemposRecentes,
      ),
    ).toBe(true);

    const summary = buildRecentActivitySummary({
      activities: [activity],
      profile: profile as never,
      now: NOW,
    });
    expect(storedReview?.inputHash).toBe(
      buildWeeklyReviewInputHash({
        weekStart: WEEK_START,
        weekEnd: WEEK_END,
        plan,
        sessions: plan.sessions ?? [],
        activities: [activity],
        goal: activeGoal,
        profile: profile as never,
        achievements: [],
        recentActivitySummary: summary,
        nextWeeks: [],
      }),
    );
  });

  it('atualiza o Balanço partial quando o resumo rico muda e preserva o final', async () => {
    await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    await flush();

    expect(storedReview?.status).toBe('partial');
    const firstHash = storedReview?.inputHash;

    activityRepository.find.mockResolvedValue([
      { ...activity, suffer_score: 150 },
    ]);

    const regenerating = await service.getForWeek(
      'user-1',
      WEEK_START_ISO,
      NOW,
    );
    expect(regenerating.state).toBe('pending');
    expect(storedReview?.inputHash).toBe(firstHash);
    await flush();

    const updated = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    expect(updated.state).toBe('partial');
    expect(storedReview?.inputHash).not.toBe(firstHash);
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(2);

    storedReview = {
      ...storedReview!,
      status: 'final',
      finalizedAt: NOW,
      inputHash: 'hash-final',
    };
    activityRepository.find.mockResolvedValue([
      { ...activity, suffer_score: 210 },
    ]);

    const final = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    await flush();

    expect(final.state).toBe('final');
    expect(storedReview?.status).toBe('final');
    expect(storedReview?.inputHash).toBe('hash-final');
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(2);
  });

  it('regera a mesma revisão quando uma atividade nova muda o hash', async () => {
    await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    await flush();
    const firstId = storedReview?.id;

    activityRepository.find.mockResolvedValue([activity, extraActivity]);

    const regenerating = await service.getForWeek(
      'user-1',
      WEEK_START_ISO,
      NOW,
    );
    expect(regenerating.state).toBe('pending');
    expect(regenerating.review?.id).toBe(firstId);

    await flush();

    const second = await service.getForWeek('user-1', WEEK_START_ISO, NOW);

    expect(second.state).toBe('partial');
    expect(second.review?.id).toBe(firstId);
    expect(second.review?.metrics.actualKm).toBe(23400);
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(2);
  });

  const bodySnapshot = (weightKg: number): BodyMeasurementsSnapshot => ({
    current: {
      weightKg: { value: weightKg, date: '2026-12-01' },
      heightCm: { value: 175, date: '2026-12-01' },
      waistCm: null,
      hipCm: null,
      armCm: null,
      thighCm: null,
    },
    history: [
      {
        date: '2026-12-01',
        weightKg,
        heightCm: 175,
        waistCm: null,
        hipCm: null,
        armCm: null,
        thighCm: null,
      },
    ],
  });

  it('passa o snapshot de Medidas corporais ao contexto e ao hash', async () => {
    const snapshot = bodySnapshot(72.5);
    bodyMeasurementsService.getSnapshot.mockResolvedValue(snapshot);

    await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    await flush();

    const [contextArg] = aiService.generateWeeklyReview.mock.calls[0] as [
      string,
    ];
    const context = JSON.parse(contextArg) as {
      medidasCorporais: BodyMeasurementsSnapshot | null;
    };
    expect(context.medidasCorporais).toEqual(snapshot);

    const summary = buildRecentActivitySummary({
      activities: [activity],
      profile: profile as never,
      now: NOW,
    });
    expect(storedReview?.inputHash).toBe(
      buildWeeklyReviewInputHash({
        weekStart: WEEK_START,
        weekEnd: WEEK_END,
        plan,
        sessions: plan.sessions ?? [],
        activities: [activity],
        goal: activeGoal,
        profile: profile as never,
        achievements: [],
        recentActivitySummary: summary,
        bodyMeasurements: snapshot,
        nextWeeks: [],
      }),
    );
  });

  it('regera a revisão partial quando o snapshot muda e preserva a final', async () => {
    bodyMeasurementsService.getSnapshot.mockResolvedValue(bodySnapshot(72.5));

    await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    await flush();

    expect(storedReview?.status).toBe('partial');
    const firstHash = storedReview?.inputHash;

    bodyMeasurementsService.getSnapshot.mockResolvedValue(bodySnapshot(71.8));
    const regenerating = await service.getForWeek(
      'user-1',
      WEEK_START_ISO,
      NOW,
    );
    expect(regenerating.state).toBe('pending');
    expect(storedReview?.inputHash).toBe(firstHash);
    await flush();

    const updated = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    expect(updated.state).toBe('partial');
    expect(storedReview?.inputHash).not.toBe(firstHash);
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(2);
    const [lastContextArg] = aiService.generateWeeklyReview.mock.calls[1] as [
      string,
    ];
    const lastContext = JSON.parse(lastContextArg) as {
      medidasCorporais: BodyMeasurementsSnapshot | null;
    };
    expect(lastContext.medidasCorporais).toEqual(bodySnapshot(71.8));

    storedReview = {
      ...storedReview!,
      status: 'final',
      finalizedAt: NOW,
      inputHash: 'hash-final',
    };
    bodyMeasurementsService.getSnapshot.mockResolvedValue(bodySnapshot(70));

    const final = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    await flush();

    expect(final.state).toBe('final');
    expect(storedReview?.status).toBe('final');
    expect(storedReview?.inputHash).toBe('hash-final');
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(2);
  });

  it('não chama a IA de novo quando o snapshot não muda', async () => {
    const snapshot = bodySnapshot(72.5);
    bodyMeasurementsService.getSnapshot.mockResolvedValue(snapshot);

    await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    await flush();

    const second = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    const third = await service.getForWeek('user-1', WEEK_START_ISO, NOW);

    expect(second.state).toBe('partial');
    expect(third.state).toBe('partial');
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(1);
  });

  it('pedido explícito antes da âncora cria a mesma revisão parcial', async () => {
    const openPlan = {
      ...plan,
      sessions: [
        {
          ...longRun,
          completed: false,
          activityId: null,
          actualDistance: null,
          actualPace: null,
        },
        easy,
      ],
    } as TrainingPlan;
    planRepository.findOne.mockResolvedValue(openPlan);

    const first = await service.generateForWeek('user-1', WEEK_START_ISO, NOW);
    expect(first.state).toBe('pending');

    await flush();

    const regenerating = await service.generateForWeek(
      'user-1',
      WEEK_START_ISO,
      NOW,
    );
    expect(regenerating.state).toBe('pending');

    await flush();
    planRepository.findOne.mockResolvedValue(openPlan);

    const partial = await service.getForWeek('user-1', WEEK_START_ISO, NOW);

    expect(partial.state).toBe('partial');
    expect(partial.review?.id).toBe(first.review?.id);
    expect(partial.review?.metrics.longRun?.status).toBe('pending');
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(2);
  });

  it('pedido explícito em semana futura devolve not_started sem chamar a IA', async () => {
    planRepository.findOne.mockResolvedValueOnce({
      ...plan,
      weekStart: NEXT_WEEK_START_ISO,
    });

    const result = await service.generateForWeek(
      'user-1',
      NEXT_WEEK_START_ISO,
      NOW,
    );

    expect(result.state).toBe('not_started');
    expect(result.review).toBeNull();
    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
    expect(redisService.setNx).not.toHaveBeenCalled();
  });

  it('pedido explícito sem plano devolve NO_PLAN', async () => {
    planRepository.findOne.mockResolvedValueOnce(null);

    await expect(
      service.generateForWeek('user-1', WEEK_START_ISO, NOW),
    ).rejects.toMatchObject({ response: { code: 'NO_PLAN' } });

    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
  });

  it('finaliza na primeira leitura depois do fim da semana e não chama a IA de novo', async () => {
    storedReview = {
      id: 'review-1',
      userId: 'user-1',
      planId: plan.id,
      weekStart: WEEK_START_ISO,
      status: 'partial',
      inputHash: 'hash-antigo',
      content: { ...aiContent, achievements: [] },
      proposals: [],
      decisions: [],
      generatedAt: NOW,
      updatedAt: NOW,
    } as WeeklyReview;

    const first = await service.getForWeek(
      'user-1',
      WEEK_START_ISO,
      AFTER_WEEK,
    );
    expect(first.state).toBe('pending');

    await flush();

    const second = await service.getForWeek(
      'user-1',
      WEEK_START_ISO,
      AFTER_WEEK,
    );

    expect(second.state).toBe('final');
    expect(second.review?.status).toBe('final');
    expect(second.review?.finalizedAt).not.toBeNull();
    expect(second.review?.lateActivities).toBeNull();
    expect(storedReview?.includedActivityIds).toEqual(['activity-long']);
    expect(second.review?.content?.overview).toBe(aiContent.overview);

    const finalizedAt = second.review?.finalizedAt;

    const third = await service.getForWeek(
      'user-1',
      WEEK_START_ISO,
      AFTER_WEEK,
    );

    expect(third.state).toBe('final');
    expect(third.review?.finalizedAt).toBe(finalizedAt);
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(1);
  });

  it('atividade fora do retrato aparece em lateActivities sem reescrever o conteúdo', async () => {
    const content = { ...aiContent, achievements: [] };
    const proposals = [{ key: 'proposal-1' }];
    const decisions = [{ proposalKey: 'proposal-1', decision: 'applied' }];

    storedReview = {
      id: 'review-1',
      userId: 'user-1',
      planId: plan.id,
      weekStart: WEEK_START_ISO,
      status: 'final',
      inputHash: 'hash-final',
      content,
      proposals,
      decisions,
      includedActivityIds: ['activity-old'],
      generatedAt: NOW,
      finalizedAt: AFTER_WEEK,
      updatedAt: NOW,
    } as WeeklyReview;

    const result = await service.getForWeek(
      'user-1',
      WEEK_START_ISO,
      AFTER_WEEK,
    );

    expect(result.state).toBe('final');
    expect(result.review?.lateActivities).toEqual({
      count: 1,
      note: '1 atividade chegou depois da finalização e entrou nos números.',
    });
    expect(result.review?.metrics.actualKm).toBe(18400);
    expect(result.review?.content).toEqual(content);
    expect(result.review?.proposals).toEqual(proposals);
    expect(result.review?.decisions).toEqual(decisions);
    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
  });

  it('falha permite nova tentativa só depois da trava', async () => {
    storedReview = {
      id: 'review-1',
      userId: 'user-1',
      planId: plan.id,
      weekStart: WEEK_START_ISO,
      status: 'failed',
      content: null,
      inputHash: null,
      updatedAt: new Date(NOW.getTime() - 30000),
    } as WeeklyReview;

    const before = await service.getForWeek('user-1', WEEK_START_ISO, NOW);

    expect(before.state).toBe('failed');
    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
    expect(redisService.setNx).not.toHaveBeenCalled();

    storedReview.updatedAt = new Date(NOW.getTime() - 61000);
    redisService.get.mockResolvedValueOnce('tentativa');

    const locked = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    expect(locked.state).toBe('failed');
    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();

    redisService.get.mockResolvedValueOnce(null);

    const retrying = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    expect(retrying.state).toBe('pending');

    await flush();

    expect(storedReview?.status).toBe('partial');
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(1);
  });

  it('com Redis fora, duas leituras concorrentes mantêm uma revisão por plano', async () => {
    redisService.setNx.mockRejectedValue(new Error('redis fora'));

    const [first, second] = await Promise.all([
      service.getForWeek('user-1', WEEK_START_ISO, NOW),
      service.getForWeek('user-1', WEEK_START_ISO, NOW),
    ]);

    await flush();

    expect(first.review?.id).toBe(second.review?.id);
    expect(storedReview?.planId).toBe(plan.id);
    expect(storedReview?.status).toBe('partial');
  });

  it('não regride de final para parcial quando a âncora é desfeita ou a semana é editada', async () => {
    const content = { ...aiContent, achievements: [] };
    storedReview = {
      id: 'review-1',
      userId: 'user-1',
      planId: plan.id,
      weekStart: WEEK_START_ISO,
      status: 'final',
      inputHash: 'hash-final',
      content,
      proposals: [],
      decisions: [],
      includedActivityIds: ['activity-long'],
      generatedAt: NOW,
      finalizedAt: AFTER_WEEK,
      updatedAt: NOW,
    } as WeeklyReview;

    planRepository.findOne.mockResolvedValue({
      ...plan,
      sessions: [easy],
      coachNotes: 'Semana editada',
    });

    const result = await service.getForWeek(
      'user-1',
      WEEK_START_ISO,
      AFTER_WEEK,
    );

    expect(result.state).toBe('final');
    expect(result.review?.content).toEqual(content);
    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
  });

  it('pedido explícito recusa weekStart ausente, inválido ou que não é segunda-feira sem chamar a IA', async () => {
    for (const weekStart of [undefined, '2026-13-01', '2026-11-29']) {
      await expect(
        service.generateForWeek('user-1', weekStart, NOW),
      ).rejects.toMatchObject({ response: { code: 'INVALID_WEEK' } });
    }

    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
    expect(planRepository.findOne).not.toHaveBeenCalled();
  });

  it('recusa weekStart ausente, inválido ou que não é segunda-feira sem chamar a IA', async () => {
    for (const weekStart of [undefined, '2026-13-01', '2026-11-29']) {
      await expect(
        service.getForWeek('user-1', weekStart, NOW),
      ).rejects.toMatchObject({ response: { code: 'INVALID_WEEK' } });
    }

    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
    expect(planRepository.findOne).not.toHaveBeenCalled();
  });

  function reviewWithProposal(
    overrides: Partial<WeeklyReview> = {},
  ): WeeklyReview {
    return {
      id: REVIEW_ID,
      userId: 'user-1',
      planId: 'plan-1',
      weekStart: WEEK_START_ISO,
      status: 'partial',
      content: { ...aiContent, achievements: [] },
      proposals: [proposal],
      decisions: [],
      inputHash: 'hash-atual',
      generatedAt: NOW,
      updatedAt: NOW,
      ...overrides,
    } as WeeklyReview;
  }

  it('persiste no máximo cinco propostas validadas e descarta as demais', async () => {
    planRepository.find.mockResolvedValue([nextPlan]);
    const raw = Array.from({ length: 6 }, (_, index) => ({
      session: index,
      changes: { plannedDistance: 6000 + index * 100 },
      reason: `Ajuste ${index + 1}`,
    }));
    aiService.generateWeeklyReview.mockResolvedValue({
      content: aiContent,
      proposals: raw,
      malformedProposals: false,
    });
    proposalValidationService.validateProposals.mockResolvedValue({
      proposals: raw.map((item) => ({
        ...item,
        sessionId: 'next-easy',
        planId: 'plan-2',
        before: proposal.before,
      })),
      rejections: [],
    });

    await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    await flush();
    const view = await service.getForWeek('user-1', WEEK_START_ISO, NOW);

    expect(view.state).toBe('partial');
    expect(storedReview?.proposals).toHaveLength(5);
    expect(storedReview?.proposals?.[0]?.key).toMatch(/^[0-9a-f]{12}$/);
    expect(storedReview?.proposals?.[0]).toMatchObject({
      sessionId: 'next-easy',
      planId: 'plan-2',
      weekStart: NEXT_WEEK_START_ISO,
      reason: 'Ajuste 1',
    });
    expect(proposalValidationService.validateProposals).toHaveBeenCalledWith(
      'user-1',
      raw,
      expect.any(Map),
    );
  });

  it('não persiste a proposta recusada e mantém as válidas', async () => {
    planRepository.find.mockResolvedValue([nextPlan]);
    const raw = [
      { session: 1, changes: { plannedDistance: 6000 }, reason: 'Ajuste' },
      { session: 2, changes: { plannedDistance: 8000 }, reason: 'Recusada' },
    ];
    aiService.generateWeeklyReview.mockResolvedValue({
      content: aiContent,
      proposals: raw,
      malformedProposals: false,
    });
    proposalValidationService.validateProposals.mockResolvedValue({
      proposals: [
        {
          ...raw[0],
          sessionId: 'next-easy',
          planId: 'plan-2',
          before: proposal.before,
        },
      ],
      rejections: [
        {
          session: 2,
          code: 'OUT_OF_RANGE',
          message: 'Sessão [2]: fora da faixa. Nada foi alterado.',
        },
      ],
    });

    await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    await flush();
    await service.getForWeek('user-1', WEEK_START_ISO, NOW);

    expect(storedReview?.proposals).toHaveLength(1);
    expect(storedReview?.proposals?.[0]).toMatchObject({
      sessionId: 'next-easy',
      reason: 'Ajuste',
    });
  });

  it('não persiste proposta alguma quando o parser marca o bloco malformado', async () => {
    planRepository.find.mockResolvedValue([nextPlan]);
    aiService.generateWeeklyReview.mockResolvedValue({
      content: aiContent,
      proposals: [],
      malformedProposals: true,
    });

    await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    await flush();
    await service.getForWeek('user-1', WEEK_START_ISO, NOW);

    expect(storedReview?.proposals).toEqual([]);
    expect(proposalValidationService.validateProposals).not.toHaveBeenCalled();
  });

  it('registra applied na proposta e devolve a revisão atualizada', async () => {
    storedReview = reviewWithProposal();

    const view = await service.decideProposal(
      'user-1',
      REVIEW_ID,
      proposal.key,
      'applied',
      undefined,
      NOW,
    );

    expect(storedReview?.decisions).toEqual([
      {
        proposalKey: proposal.key,
        sessionId: proposal.sessionId,
        planId: proposal.planId,
        weekStart: proposal.weekStart,
        changes: proposal.changes,
        decision: 'applied',
        reason: { proposal: proposal.reason },
        decidedAt: NOW.toISOString(),
      },
    ]);
    expect(view.state).toBe('partial');
    expect(view.review?.decisions).toHaveLength(1);
    expect(view.review?.proposals).toEqual([proposal]);
  });

  it('preserva decisões de propostas diferentes na mesma revisão', async () => {
    const second = {
      ...proposal,
      key: 'def456def456',
      changes: { plannedPace: 370 },
      reason: 'Ajuste de pace',
    };
    storedReview = reviewWithProposal({ proposals: [proposal, second] });

    await service.decideProposal(
      'user-1',
      REVIEW_ID,
      proposal.key,
      'applied',
      undefined,
      NOW,
    );
    await service.decideProposal(
      'user-1',
      REVIEW_ID,
      second.key,
      'rejected',
      'prefiro manter',
      NOW,
    );

    expect(storedReview?.decisions?.map((item) => item.proposalKey)).toEqual([
      proposal.key,
      second.key,
    ]);
  });

  it('rejeita com o motivo da proposta e o motivo do atleta sem tocar no plano', async () => {
    storedReview = reviewWithProposal();

    await service.decideProposal(
      'user-1',
      REVIEW_ID,
      proposal.key,
      'rejected',
      '  muito forte  ',
      NOW,
    );

    expect(storedReview?.decisions?.[0]).toMatchObject({
      decision: 'rejected',
      reason: { proposal: 'Ajuste leve', athlete: 'muito forte' },
    });
    expect(storedReview?.proposals).toEqual([proposal]);

    storedReview = reviewWithProposal();
    await service.decideProposal(
      'user-1',
      REVIEW_ID,
      proposal.key,
      'rejected',
      undefined,
      NOW,
    );
    expect(storedReview?.decisions?.[0].reason).toEqual({
      proposal: 'Ajuste leve',
    });
  });

  it('decisão em revisão de outro atleta devolve 404', async () => {
    storedReview = reviewWithProposal();

    const error = await service
      .decideProposal(
        'user-2',
        REVIEW_ID,
        proposal.key,
        'applied',
        undefined,
        NOW,
      )
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ response: { code: 'REVIEW_NOT_FOUND' } });
    expect((error as { getStatus: () => number }).getStatus()).toBe(404);
  });

  it('chave inexistente ou já decidida devolve 400', async () => {
    storedReview = reviewWithProposal();

    const missing = await service
      .decideProposal(
        'user-1',
        REVIEW_ID,
        '000000000000',
        'applied',
        undefined,
        NOW,
      )
      .catch((caught: unknown) => caught);
    expect(missing).toMatchObject({
      response: { code: 'PROPOSAL_NOT_FOUND' },
    });
    expect((missing as { getStatus: () => number }).getStatus()).toBe(400);

    storedReview = reviewWithProposal({
      decisions: [
        {
          proposalKey: proposal.key,
          sessionId: proposal.sessionId,
          planId: proposal.planId,
          weekStart: proposal.weekStart,
          changes: proposal.changes,
          decision: 'rejected',
          reason: { proposal: proposal.reason },
          decidedAt: NOW.toISOString(),
        },
      ],
    });

    const decided = await service
      .decideProposal(
        'user-1',
        REVIEW_ID,
        proposal.key,
        'applied',
        undefined,
        NOW,
      )
      .catch((caught: unknown) => caught);
    expect(decided).toMatchObject({ response: { code: 'PROPOSAL_DECIDED' } });
    expect((decided as { getStatus: () => number }).getStatus()).toBe(400);
  });

  it('revisão com id malformado devolve 404 sem consultar o banco', async () => {
    const error = await service
      .decideProposal(
        'user-1',
        'nao-e-uuid',
        proposal.key,
        'applied',
        undefined,
        NOW,
      )
      .catch((caught: unknown) => caught);

    expect((error as { getStatus: () => number }).getStatus()).toBe(404);
    expect(reviewRepository.findOne).not.toHaveBeenCalled();
  });

  it('atualizar as propostas não apaga decisões anteriores', async () => {
    const decided = {
      proposalKey: 'old-key-0000',
      sessionId: 'next-easy',
      planId: 'plan-2',
      weekStart: NEXT_WEEK_START_ISO,
      changes: { plannedDistance: 5500 },
      decision: 'rejected' as const,
      reason: { proposal: 'Antiga', athlete: 'Não quis' },
      decidedAt: NOW.toISOString(),
    };
    storedReview = reviewWithProposal({
      inputHash: 'hash-antigo',
      proposals: [
        {
          ...proposal,
          key: 'old-key-0000',
          changes: { plannedDistance: 5500 },
          reason: 'Antiga',
        },
      ],
      decisions: [decided],
    });

    await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    await flush();
    await service.getForWeek('user-1', WEEK_START_ISO, NOW);

    expect(storedReview?.decisions).toEqual([decided]);
    expect(storedReview?.proposals).toEqual([]);
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(1);
  });

  it('revisão final mantém as propostas congeladas e aceita decisão', async () => {
    storedReview = reviewWithProposal({
      status: 'final',
      finalizedAt: AFTER_WEEK,
    });

    const read = await service.getForWeek('user-1', WEEK_START_ISO, AFTER_WEEK);

    expect(read.state).toBe('final');
    expect(read.review?.proposals).toEqual([proposal]);
    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();

    const decided = await service.decideProposal(
      'user-1',
      REVIEW_ID,
      proposal.key,
      'applied',
      undefined,
      AFTER_WEEK,
    );

    expect(decided.state).toBe('final');
    expect(decided.review?.proposals).toEqual([proposal]);
    expect(decided.review?.decisions).toHaveLength(1);
  });

  it('sem plano removido, leitura devolve no_plan, latest retorna nulo e decisão devolve 404', async () => {
    storedReview = null;
    planRepository.findOne.mockResolvedValue(null);

    const read = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    expect(read.state).toBe('no_plan');
    expect(read.review).toBeNull();

    const latest = await service.getLatest('user-1', NOW);
    expect(latest.review).toBeNull();
    expect(latest.weekStart).toBeNull();
    expect(latest.currentWeek).toMatchObject({
      hasPlan: false,
      state: 'no_plan',
    });

    const error = await service
      .decideProposal(
        'user-1',
        REVIEW_ID,
        proposal.key,
        'applied',
        undefined,
        NOW,
      )
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ response: { code: 'REVIEW_NOT_FOUND' } });
    expect((error as { getStatus: () => number }).getStatus()).toBe(404);
    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
  });

  it('geração em andamento não recria revisão de plano removido', async () => {
    let resolveAi!: (value: {
      content: typeof aiContent;
      proposals: unknown[];
      malformedProposals: boolean;
    }) => void;
    let markAiStarted!: () => void;
    const aiStarted = new Promise<void>((resolve) => {
      markAiStarted = resolve;
    });
    aiService.generateWeeklyReview.mockImplementation(
      () =>
        new Promise((resolve) => {
          markAiStarted();
          resolveAi = resolve;
        }),
    );

    const first = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    expect(first.state).toBe('pending');
    expect(storedReview).not.toBeNull();

    await aiStarted;
    const savedBeforeDeletion = reviewRepository.save.mock.calls.length;

    // A exclusão transacional da meta remove o plano e a revisão em cascata.
    storedReview = null;
    planRepository.findOne.mockResolvedValue(null);
    resolveAi({ content: aiContent, proposals: [], malformedProposals: false });

    await flush();
    await flush();

    expect(storedReview).toBeNull();
    expect(reviewRepository.save).toHaveBeenCalledTimes(savedBeforeDeletion);

    const after = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    expect(after.state).toBe('no_plan');
    expect(after.review).toBeNull();
  });

  it('semana fora do plano vigente devolve no_plan no GET e NO_PLAN no POST sem chamar a IA', async () => {
    const outsidePlans = [
      { ...plan, id: 'plan-old-goal', goalId: 'goal-old' },
      { ...plan, id: 'plan-null-goal', goalId: null },
      {
        ...plan,
        id: 'plan-future-old-goal',
        goalId: 'goal-inactive',
        weekStart: NEXT_WEEK_START_ISO,
      },
    ] as TrainingPlan[];

    for (const outside of outsidePlans) {
      planRepository.findOne.mockResolvedValue(outside);

      const read = await service.getForWeek('user-1', outside.weekStart, NOW);
      expect(read.state).toBe('no_plan');
      expect(read.review).toBeNull();
      expect(planRepository.findOne).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: {
            userId: 'user-1',
            weekStart: outside.weekStart,
            goalId: 'goal-1',
          },
        }),
      );

      await expect(
        service.generateForWeek('user-1', outside.weekStart, NOW),
      ).rejects.toMatchObject({ response: { code: 'NO_PLAN' } });
    }

    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
    expect(redisService.setNx).not.toHaveBeenCalled();
  });

  it('sem meta ativa, leitura e pedido não usam plano órfão nem chamam a IA', async () => {
    goalRepository.findOne.mockResolvedValue(null);

    const read = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    expect(read.state).toBe('no_plan');
    expect(read.review).toBeNull();

    await expect(
      service.generateForWeek('user-1', WEEK_START_ISO, NOW),
    ).rejects.toMatchObject({ response: { code: 'NO_PLAN' } });

    const latest = await service.getLatest('user-1', NOW);
    expect(latest.review).toBeNull();
    expect(latest.weekStart).toBeNull();
    expect(latest.currentWeek).toEqual({
      weekStart: WEEK_START_ISO,
      hasPlan: false,
      state: 'no_plan',
    });

    expect(planRepository.findOne).not.toHaveBeenCalled();
    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
    expect(redisService.setNx).not.toHaveBeenCalled();
  });

  it('latest ignora revisões de planos fora do plano vigente e escolhe a mais recente do plano vigente', async () => {
    const olderWeekStart = new Date(2026, 10, 16).toISOString();
    const olderPlan = {
      ...previousPlan,
      id: 'plan-active-older',
      weekStart: olderWeekStart,
    } as TrainingPlan;
    const newerPlan = {
      ...previousPlan,
      id: 'plan-active-newer',
      weekStart: PREV_WEEK_START_ISO,
    } as TrainingPlan;
    const orphanPlan = {
      ...plan,
      id: 'plan-orphan-newest',
      goalId: 'goal-old',
      weekStart: WEEK_START_ISO,
    } as TrainingPlan;
    const plansById = new Map(
      [olderPlan, newerPlan, orphanPlan].map((item) => [item.id, item]),
    );
    const reviews = [
      {
        id: 'review-active-older',
        userId: 'user-1',
        planId: olderPlan.id,
        weekStart: olderWeekStart,
        status: 'final',
        content: { ...aiContent, achievements: [] },
        proposals: [],
        decisions: [],
        generatedAt: NOW,
        finalizedAt: AFTER_WEEK,
        updatedAt: NOW,
      },
      {
        id: 'review-active-newer',
        userId: 'user-1',
        planId: newerPlan.id,
        weekStart: PREV_WEEK_START_ISO,
        status: 'final',
        content: { ...aiContent, achievements: [] },
        proposals: [],
        decisions: [],
        generatedAt: NOW,
        finalizedAt: AFTER_WEEK,
        updatedAt: NOW,
      },
      {
        id: 'review-orphan-newest',
        userId: 'user-1',
        planId: orphanPlan.id,
        weekStart: WEEK_START_ISO,
        status: 'final',
        content: { ...aiContent, achievements: [] },
        proposals: [],
        decisions: [],
        generatedAt: NOW,
        finalizedAt: AFTER_WEEK,
        updatedAt: NOW,
      },
    ] as WeeklyReview[];
    planRepository.findOne.mockImplementation(
      (options: { where: { id?: string } }) => {
        if (options.where.id) {
          return Promise.resolve(plansById.get(options.where.id) ?? null);
        }
        return Promise.resolve(null);
      },
    );
    reviewRepository.findOne.mockImplementation(
      (options: {
        where: { userId: string; plan?: { goalId: string } };
        order?: { weekStart: string };
      }) => {
        const { where, order } = options;
        if (where.plan?.goalId) {
          const active = reviews
            .filter(
              (item) =>
                item.userId === where.userId &&
                plansById.get(item.planId)?.goalId === where.plan?.goalId,
            )
            .sort((a, b) =>
              order?.weekStart === 'DESC'
                ? b.weekStart.localeCompare(a.weekStart)
                : a.weekStart.localeCompare(b.weekStart),
            );
          return Promise.resolve(active[0] ?? null);
        }
        return Promise.resolve(null);
      },
    );

    const result = await service.getLatest('user-1', NOW);

    expect(result.weekStart).toBe(PREV_WEEK_START_ISO);
    expect(result.review?.id).toBe('review-active-newer');
    expect(result.currentWeek).toEqual({
      weekStart: WEEK_START_ISO,
      hasPlan: false,
      state: 'no_plan',
    });
    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
  });

  it('currentWeek.hasPlan reflete o plano vigente', async () => {
    const offPlan = { ...plan, id: 'plan-off', goalId: 'goal-old' };
    planRepository.findOne.mockResolvedValueOnce(offPlan);

    const off = await service.getLatest('user-1', NOW);

    expect(off.currentWeek).toEqual({
      weekStart: WEEK_START_ISO,
      hasPlan: false,
      state: 'no_plan',
    });
    expect(off.review).toBeNull();
    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();

    planRepository.findOne.mockResolvedValueOnce(plan);
    const on = await service.getLatest('user-1', NOW);

    expect(on.currentWeek).toEqual({
      weekStart: WEEK_START_ISO,
      hasPlan: true,
      state: 'pending',
    });
    await flush();
  });

  it('semana passada do plano vigente continua acessível com seu balanço sem vazar outro atleta ou meta', async () => {
    storedReview = {
      id: 'review-prev',
      userId: 'user-1',
      planId: previousPlan.id,
      weekStart: PREV_WEEK_START_ISO,
      status: 'final',
      content: { ...aiContent, achievements: [] },
      proposals: [],
      decisions: [],
      generatedAt: NOW,
      finalizedAt: AFTER_WEEK,
      includedActivityIds: ['activity-long'],
      updatedAt: NOW,
    } as WeeklyReview;

    const past = await service.getForWeek('user-1', PREV_WEEK_START_ISO, NOW);
    expect(past.state).toBe('final');
    expect(past.review?.id).toBe('review-prev');
    expect(past.review?.content?.overview).toBe(aiContent.overview);

    const otherAthlete = await service.getForWeek(
      'user-2',
      PREV_WEEK_START_ISO,
      NOW,
    );
    expect(otherAthlete.state).toBe('no_plan');
    expect(otherAthlete.review).toBeNull();

    planRepository.findOne.mockResolvedValueOnce({
      ...previousPlan,
      id: 'plan-other-goal',
      goalId: 'goal-2',
      sessions: [],
    });
    const otherGoal = await service.getForWeek(
      'user-1',
      PREV_WEEK_START_ISO,
      NOW,
    );
    expect(otherGoal.state).toBe('no_plan');
    expect(otherGoal.review).toBeNull();
    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
  });

  it('propostas e hash usam só planos da meta ativa nas semanas seguintes', async () => {
    const orphanNext = {
      id: 'plan-next-orphan',
      userId: 'user-1',
      goalId: 'goal-old',
      weekStart: NEXT_WEEK_START_ISO,
      focus: 'Antigo',
      coachNotes: null,
      sessions: [
        {
          id: 'orphan-tempo',
          planId: 'plan-next-orphan',
          day: 'Qua',
          dayOrder: 2,
          type: 'tempo',
          plannedDistance: 9000,
          plannedPace: 340,
        },
      ],
    } as TrainingPlan;
    const otherAthleteNext = {
      id: 'plan-next-other-athlete',
      userId: 'user-2',
      goalId: 'goal-1',
      weekStart: NEXT_WEEK_START_ISO,
      focus: 'Outro atleta',
      coachNotes: null,
      sessions: [
        {
          id: 'other-athlete-interval',
          planId: 'plan-next-other-athlete',
          day: 'Qui',
          dayOrder: 3,
          type: 'interval',
          plannedDistance: 7000,
          plannedPace: 330,
        },
      ],
    } as TrainingPlan;
    planRepository.find.mockImplementation(
      (options: { where: { userId: string; goalId?: string } }) =>
        Promise.resolve(
          [nextPlan, orphanNext, otherAthleteNext].filter(
            (item) =>
              item.userId === options.where.userId &&
              (options.where.goalId === undefined ||
                item.goalId === options.where.goalId),
          ),
        ),
    );

    await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    await flush();

    expect(planRepository.find).toHaveBeenCalled();
    const findCall = planRepository.find.mock.calls[0] as [
      { where: { userId: string; goalId: string } },
    ];
    expect(findCall[0].where).toMatchObject({
      userId: 'user-1',
      goalId: 'goal-1',
    });
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(1);
    const [contextArg] = aiService.generateWeeklyReview.mock.calls[0] as [
      string,
    ];
    const context = JSON.parse(contextArg) as {
      proximasSemanas: Array<{
        sessoes: Array<{ tipo: string; kmPlanejados: number }>;
      }>;
    };
    const nextSessionTypes = context.proximasSemanas.flatMap((week) =>
      week.sessoes.map((session) => session.tipo),
    );
    expect(nextSessionTypes).toContain('easy');
    expect(nextSessionTypes).not.toContain('tempo');
    expect(nextSessionTypes).not.toContain('interval');

    const validateArgs = proposalValidationService.validateProposals.mock
      .calls[0] as [string, unknown, Map<number, string>];
    const targets = validateArgs[2];
    expect([...targets.values()]).toEqual(
      expect.arrayContaining(['next-easy', 'next-rest']),
    );
    expect([...targets.values()]).not.toContain('orphan-tempo');
    expect([...targets.values()]).not.toContain('other-athlete-interval');

    const hashBefore = storedReview?.inputHash;
    expect(hashBefore).toBeDefined();
    orphanNext.sessions[0].plannedDistance = 12000;

    const unchanged = await service.getForWeek('user-1', WEEK_START_ISO, NOW);

    expect(unchanged.state).toBe('partial');
    expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(1);
  });

  it('busca os Treinos de força da semana com datas locais e os passa às métricas, ao contexto e ao hash', async () => {
    const workout = strengthWorkout({
      date: '2026-12-01',
      completed: true,
      exercises: [
        strengthExercise({
          id: 'ex-2',
          position: 1,
          name: 'Remada',
          sets: 4,
          reps: 8,
          loadKg: 30,
        }),
        strengthExercise({
          id: 'ex-1',
          position: 0,
          name: 'Supino',
          sets: 3,
          reps: 10,
          loadKg: 40,
        }),
      ],
    });
    strengthWorkoutsService.findInDateRange.mockResolvedValue([workout]);

    const first = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    expect(first.state).toBe('pending');
    expect(first.review?.metrics.plannedSessions).toBe(3);
    expect(first.review?.metrics.completedSessions).toBe(2);

    expect(strengthWorkoutsService.findInDateRange).toHaveBeenCalledWith(
      'user-1',
      '2026-11-30',
      '2026-12-06',
    );

    await flush();
    const second = await service.getForWeek('user-1', WEEK_START_ISO, NOW);

    expect(second.state).toBe('partial');
    expect(second.review?.metrics.plannedSessions).toBe(3);
    expect(second.review?.metrics.completedSessions).toBe(2);

    const [contextArg] = aiService.generateWeeklyReview.mock.calls[0] as [
      string,
    ];
    const context = JSON.parse(contextArg) as { treinosDeForca: unknown };
    expect(context.treinosDeForca).toEqual([
      {
        data: '2026-12-01',
        nome: 'Upper 1',
        concluido: true,
        exercicios: [
          { nome: 'Supino', series: 3, repeticoes: 10, cargaKg: 40 },
          { nome: 'Remada', series: 4, repeticoes: 8, cargaKg: 30 },
        ],
      },
    ]);

    const summary = buildRecentActivitySummary({
      activities: [activity],
      profile: profile as never,
      now: NOW,
    });
    expect(storedReview?.inputHash).toBe(
      buildWeeklyReviewInputHash({
        weekStart: WEEK_START,
        weekEnd: WEEK_END,
        plan,
        sessions: plan.sessions ?? [],
        activities: [activity],
        goal: activeGoal,
        profile: profile as never,
        achievements: [],
        recentActivitySummary: summary,
        nextWeeks: [],
        strengthWorkouts: [workout],
      }),
    );
  });

  it('muda o hash e regenera o Balanço partial ao incluir, editar, concluir ou excluir um Treino de força', async () => {
    await service.getForWeek('user-1', WEEK_START_ISO, NOW);
    await flush();

    expect(storedReview?.status).toBe('partial');
    const initialHash = storedReview?.inputHash;
    const baseExpected = (strengthWorkouts: StrengthWorkout[]) => {
      const summary = buildRecentActivitySummary({
        activities: [activity],
        profile: profile as never,
        now: NOW,
      });
      return buildWeeklyReviewInputHash({
        weekStart: WEEK_START,
        weekEnd: WEEK_END,
        plan,
        sessions: plan.sessions ?? [],
        activities: [activity],
        goal: activeGoal,
        profile: profile as never,
        achievements: [],
        recentActivitySummary: summary,
        nextWeeks: [],
        strengthWorkouts,
      });
    };
    expect(initialHash).toBe(baseExpected([]));

    const workout = strengthWorkout({ date: '2026-12-01' });
    const changes: Array<{
      label: string;
      workouts: StrengthWorkout[];
    }> = [
      { label: 'incluir', workouts: [workout] },
      { label: 'editar', workouts: [{ ...workout, name: 'Upper 2' }] },
      {
        label: 'concluir',
        workouts: [{ ...workout, name: 'Upper 2', completed: true }],
      },
      { label: 'excluir', workouts: [] },
    ];

    let previousHash = initialHash;
    let expectedAiCalls = 1;
    for (const change of changes) {
      strengthWorkoutsService.findInDateRange.mockResolvedValue(
        change.workouts,
      );

      const regenerating = await service.getForWeek(
        'user-1',
        WEEK_START_ISO,
        NOW,
      );
      expect(regenerating.state).toBe('pending');
      await flush();

      const updated = await service.getForWeek('user-1', WEEK_START_ISO, NOW);
      expect(updated.state).toBe('partial');
      expectedAiCalls += 1;
      expect(aiService.generateWeeklyReview).toHaveBeenCalledTimes(
        expectedAiCalls,
      );
      expect(storedReview?.inputHash).toBe(baseExpected(change.workouts));
      expect(storedReview?.inputHash).not.toBe(previousHash);
      expect(updated.review?.metrics.plannedSessions).toBe(
        2 + change.workouts.length,
      );
      expect(updated.review?.metrics.completedSessions).toBe(
        1 + change.workouts.filter((item) => item.completed).length,
      );
      previousHash = storedReview?.inputHash;
    }
  });

  it('recalcula as métricas com Treinos de força no Balanço final sem regerar texto nem propostas', async () => {
    const content = { ...aiContent, achievements: [] };
    const proposals = [{ key: 'proposal-1' }];
    storedReview = {
      id: 'review-1',
      userId: 'user-1',
      planId: plan.id,
      weekStart: WEEK_START_ISO,
      status: 'final',
      inputHash: 'hash-final',
      content,
      proposals,
      decisions: [],
      includedActivityIds: ['activity-long'],
      generatedAt: NOW,
      finalizedAt: AFTER_WEEK,
      updatedAt: NOW,
    } as WeeklyReview;

    strengthWorkoutsService.findInDateRange.mockResolvedValue([
      strengthWorkout({ date: '2026-12-01', completed: true }),
    ]);

    const first = await service.getForWeek(
      'user-1',
      WEEK_START_ISO,
      AFTER_WEEK,
    );

    expect(first.state).toBe('final');
    expect(first.review?.metrics.plannedSessions).toBe(3);
    expect(first.review?.metrics.completedSessions).toBe(2);
    expect(first.review?.content).toEqual(content);
    expect(first.review?.proposals).toEqual(proposals);
    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();

    strengthWorkoutsService.findInDateRange.mockResolvedValue([
      strengthWorkout({
        id: 'workout-1',
        date: '2026-12-01',
        completed: true,
      }),
      strengthWorkout({
        id: 'workout-2',
        date: '2026-12-03',
        completed: false,
      }),
    ]);

    const second = await service.getForWeek(
      'user-1',
      WEEK_START_ISO,
      AFTER_WEEK,
    );

    expect(second.state).toBe('final');
    expect(second.review?.metrics.plannedSessions).toBe(4);
    expect(second.review?.metrics.completedSessions).toBe(2);
    expect(second.review?.content).toEqual(content);
    expect(second.review?.proposals).toEqual(proposals);
    expect(storedReview?.inputHash).toBe('hash-final');
    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
  });
});
