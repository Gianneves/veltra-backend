import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Activity } from 'src/activities/entities/activity.entity';
import { AchievementsService } from 'src/achievements/achievements.service';
import { AiService } from 'src/ai/ai.service';
import { Goal } from 'src/goals/entities/goal.entity';
import { HealthAlertsService } from 'src/health/health-alerts.service';
import { RedisService } from 'src/redis/redis.service';
import { AthleteProfileService } from 'src/training-plans/athlete-profile.service';
import { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import { WeeklyReview } from './entities/weekly-review.entity';
import { WeeklyReviewsService } from './weekly-reviews.service';

const NOW = new Date(2026, 11, 2, 12, 0, 0); // quarta-feira, 02/12/2026
const WEEK_START = new Date(2026, 10, 30); // segunda-feira, 30/11/2026
const WEEK_START_ISO = WEEK_START.toISOString();
const NEXT_WEEK_START_ISO = new Date(2026, 11, 7).toISOString();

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
  weekStart: WEEK_START_ISO,
  focus: 'Base',
  coachNotes: 'Semana de base',
  sessions: [longRun, easy],
} as TrainingPlan;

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

describe('WeeklyReviewsService', () => {
  let service: WeeklyReviewsService;
  let reviewRepository: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
  };
  let planRepository: { findOne: jest.Mock };
  let activityRepository: { find: jest.Mock };
  let goalRepository: { findOne: jest.Mock };
  let athleteProfileService: { build: jest.Mock };
  let aiService: { generateWeeklyReview: jest.Mock };
  let achievementsService: { getAchievements: jest.Mock };
  let healthAlertsService: { getAlerts: jest.Mock };
  let redisService: { setNx: jest.Mock };
  let storedReview: WeeklyReview | null;

  beforeEach(async () => {
    storedReview = null;

    reviewRepository = {
      findOne: jest.fn(
        (options: { where: { planId: string; userId: string } }) => {
          if (!storedReview) return Promise.resolve(null);
          const match =
            storedReview.planId === options.where.planId &&
            storedReview.userId === options.where.userId;
          return Promise.resolve(match ? storedReview : null);
        },
      ),
      create: jest.fn((value: Partial<WeeklyReview>) => ({
        ...value,
        id: value.id ?? 'review-1',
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
    };
    planRepository = {
      findOne: jest.fn(
        (options: { where: { userId: string; weekStart: string } }) =>
          Promise.resolve(options.where.userId === plan.userId ? plan : null),
      ),
    };
    activityRepository = { find: jest.fn().mockResolvedValue([activity]) };
    goalRepository = { findOne: jest.fn().mockResolvedValue(null) };
    athleteProfileService = {
      build: jest.fn().mockResolvedValue(profile),
    };
    aiService = {
      generateWeeklyReview: jest.fn().mockResolvedValue(aiContent),
    };
    achievementsService = {
      getAchievements: jest.fn().mockResolvedValue({
        trophies: [],
        bestEfforts: [],
        predictions: [],
      }),
    };
    healthAlertsService = { getAlerts: jest.fn().mockResolvedValue([]) };
    redisService = { setNx: jest.fn().mockResolvedValue(true) };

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
        { provide: RedisService, useValue: redisService },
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

  it('recusa weekStart ausente, inválido ou que não é segunda-feira sem chamar a IA', async () => {
    for (const weekStart of [undefined, '2026-13-01', '2026-11-29']) {
      await expect(
        service.getForWeek('user-1', weekStart, NOW),
      ).rejects.toMatchObject({ response: { code: 'INVALID_WEEK' } });
    }

    expect(aiService.generateWeeklyReview).not.toHaveBeenCalled();
    expect(planRepository.findOne).not.toHaveBeenCalled();
  });
});
