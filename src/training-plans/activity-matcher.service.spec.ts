import { BadRequestException } from '@nestjs/common';
import { Activity } from 'src/activities/entities/activity.entity';
import { ActivityMatcherService } from './activity-matcher.service';
import type { TrainingPlan } from './entities/training-plan.entity';
import type { TrainingSession } from './entities/training-session.entity';
import type { Goal } from 'src/goals/entities/goal.entity';
import { BENCHMARK_RETRY_NOTE } from './recent-evidence';

function makeLaps(paces: number[][]) {
  return paces.flat().map((pace, index) => ({
    distance: 400 + (index % 3) * 100,
    moving_time: Math.round((pace * (400 + (index % 3) * 100)) / 1000),
    elapsed_time: Math.round((pace * (400 + (index % 3) * 100)) / 1000),
  }));
}

function makeActivity(overrides: Partial<Activity> = {}): Activity {
  const laps = overrides.laps ?? makeLaps([[250], [420]]);
  return {
    id: 'activity-1',
    activityStravaId: 123456,
    distance: 8000,
    moving_time: 3200,
    elapsed_time: 3300,
    name: 'Corrida',
    type: 'Run',
    sport_type: 'Run',
    start_date_local: new Date(2026, 8, 15, 7, 0),
    laps,
    ...overrides,
  } as Activity;
}

function makeSession(
  overrides: Partial<TrainingSession> = {},
): TrainingSession {
  return {
    id: 'session-1',
    planId: 'plan-1',
    day: 'Ter',
    dayOrder: 1,
    type: 'long_run',
    plannedDistance: 16000,
    plannedPace: 400,
    notes: 'Longão de 16.0km em ritmo de conversa (7:10/km).',
    completed: false,
    ...overrides,
  } as TrainingSession;
}

function createService(options?: {
  plans?: TrainingPlan[];
  sessions?: TrainingSession[];
  aiPick?: { sessionId: string; reason?: string } | null;
  linkPlan?: TrainingPlan | null;
  activity?: Activity | null;
  goal?: Goal | null;
}) {
  const planRepository = {
    find: jest.fn(() => Promise.resolve(options?.plans ?? [])),
    findOne: jest.fn(() => Promise.resolve(options?.linkPlan ?? null)),
  };
  const sessionRepository = {
    find: jest.fn(
      (findOptions?: {
        where?: {
          activityId?: string;
          planId?: string;
          type?: string;
          plan?: { userId?: string };
        };
      }) => {
        const where = findOptions?.where;
        const sessions = (options?.sessions ?? []).filter((session) => {
          if (where?.activityId && session.activityId !== where.activityId) {
            return false;
          }
          if (where?.planId && session.planId !== where.planId) {
            return false;
          }
          if (where?.type && session.type !== where.type) {
            return false;
          }
          if (
            where?.plan?.userId &&
            session.plan?.userId !== where.plan.userId
          ) {
            return false;
          }
          return true;
        });
        return Promise.resolve(sessions);
      },
    ),
    save: jest.fn((session: TrainingSession) => Promise.resolve(session)),
    count: jest.fn(() => Promise.resolve(0)),
  };
  const activityRepository = {
    findOne: jest.fn(
      (findOptions?: { where?: { id?: string; user?: { id?: string } } }) => {
        const activity = options?.activity;
        if (!activity) return Promise.resolve(null);
        const where = findOptions?.where;
        if (where?.id && activity.id !== where.id) {
          return Promise.resolve(null);
        }
        const ownerId = where?.user?.id;
        if (ownerId && activity.user?.id !== ownerId) {
          return Promise.resolve(null);
        }
        return Promise.resolve(activity);
      },
    ),
  };
  const goalRepository = {
    findOne: jest.fn(() => Promise.resolve(options?.goal ?? null)),
    save: jest.fn((goal: Goal) => Promise.resolve(goal)),
  };
  const aiService = {
    classifyActivityMatch: jest.fn(() =>
      Promise.resolve(options?.aiPick ?? null),
    ),
  };
  const volumeAdjustment = {
    adjustForOvershoot: jest.fn(() => Promise.resolve()),
  };
  const trainingPlans = {
    generatePlanAfterBenchmark: jest.fn(() => Promise.resolve(null)),
  };

  const service = new ActivityMatcherService(
    planRepository as any,
    sessionRepository as any,
    activityRepository as any,
    goalRepository as any,
    aiService as any,
    volumeAdjustment as any,
    trainingPlans as any,
  );

  return {
    service,
    planRepository,
    sessionRepository,
    activityRepository,
    goalRepository,
    aiService,
    volumeAdjustment,
    trainingPlans,
  };
}

describe('ActivityMatcherService', () => {
  describe('buildFeatures', () => {
    it('classifica intervalado por variabilidade das voltas', () => {
      const { service } = createService();
      const laps = Array.from({ length: 6 }).flatMap(() => [
        { distance: 400, moving_time: 100, elapsed_time: 120 },
        { distance: 400, moving_time: 168, elapsed_time: 180 },
      ]);

      const features = service.buildFeatures(
        makeActivity({ laps, distance: 8000, moving_time: 3200 }),
      );

      expect(features.shape).toBe('interval');
      expect(features.hardLaps).toBeGreaterThanOrEqual(3);
      expect(features.paceVariability).toBeGreaterThan(0.08);
    });

    it('classifica longão por distância com voltas estáveis', () => {
      const { service } = createService();
      const laps = Array.from({ length: 6 }).map(() => ({
        distance: 3000,
        moving_time: 1080,
        elapsed_time: 1080,
      }));

      const features = service.buildFeatures(
        makeActivity({ laps, distance: 18000, moving_time: 6480 }),
      );

      expect(features.shape).toBe('long');
    });

    it('classifica treino leve/contínuo como steady', () => {
      const { service } = createService();
      const laps = Array.from({ length: 5 }).map(() => ({
        distance: 1000,
        moving_time: 360,
        elapsed_time: 360,
      }));

      const features = service.buildFeatures(
        makeActivity({ laps, distance: 5000, moving_time: 1800 }),
      );

      expect(features.shape).toBe('steady');
    });
  });

  describe('matchActivity', () => {
    const weekStart = new Date(2026, 8, 14); // segunda local

    it('vincula automaticamente longão no mesmo dia', async () => {
      const session = makeSession();
      const plan = {
        id: 'plan-1',
        userId: 'user-1',
        weekStart: weekStart.toISOString(),
        sessions: [session],
      } as TrainingPlan;

      const { service, sessionRepository } = createService({ plans: [plan] });
      const activity = makeActivity({
        name: 'Longão',
        distance: 16100,
        moving_time: 5900,
      });

      const result = await service.matchActivity('user-1', activity);

      expect(result.matched).toBe(true);
      expect(result.method).toBe('auto');
      expect(result.sessionId).toBe('session-1');
      expect(session.completed).toBe(true);
      expect(session.activityId).toBe('activity-1');
      expect(session.actualDistance).toBe(16100);
      expect(sessionRepository.save).toHaveBeenCalled();
    });

    it('não vincula corrida em dia de descanso', async () => {
      const session = makeSession({
        type: 'rest',
        plannedDistance: 0,
        plannedPace: 0,
        notes: 'Descanso',
      });
      const plan = {
        id: 'plan-1',
        userId: 'user-1',
        weekStart: weekStart.toISOString(),
        sessions: [session],
      } as TrainingPlan;

      const { service } = createService({ plans: [plan] });
      const result = await service.matchActivity('user-1', makeActivity());

      expect(result.matched).toBe(false);
    });

    it('usa IA quando o score está na zona cinzenta', async () => {
      const first = makeSession({ id: 'session-1' });
      const second = makeSession({ id: 'session-2', type: 'tempo' });
      const plan = {
        id: 'plan-1',
        userId: 'user-1',
        weekStart: weekStart.toISOString(),
        sessions: [first, second],
      } as TrainingPlan;

      const { service, aiService } = createService({
        plans: [plan],
        aiPick: { sessionId: 'session-2', reason: 'tempo sustentado' },
      });

      jest
        .spyOn(service, 'scoreSession')
        .mockReturnValueOnce({ session: first, score: 0.55, reasons: [] })
        .mockReturnValueOnce({ session: second, score: 0.53, reasons: [] });

      const result = await service.matchActivity('user-1', makeActivity());

      expect(aiService.classifyActivityMatch).toHaveBeenCalled();
      expect(result.matched).toBe(true);
      expect(result.method).toBe('ai');
      expect(result.sessionId).toBe('session-2');
    });

    it('não vincula intervalado a treino contínuo no mesmo dia', async () => {
      const tempo = makeSession({
        id: 'session-tempo',
        day: 'Ter',
        dayOrder: 1,
        type: 'tempo',
        plannedDistance: 6500,
        plannedPace: 365,
        notes: 'Tempo run: 18min contínuos no pace 6:05/km.',
      });
      const plan = {
        id: 'plan-1',
        userId: 'user-1',
        weekStart: weekStart.toISOString(),
        sessions: [tempo],
      } as TrainingPlan;

      const { service } = createService({ plans: [plan], aiPick: null });

      const laps = Array.from({ length: 6 }).flatMap(() => [
        { distance: 800, moving_time: 277, elapsed_time: 300 },
        { distance: 400, moving_time: 180, elapsed_time: 190 },
      ]);

      const activity = makeActivity({
        name: '5x800',
        distance: 9740,
        moving_time: 3374,
        laps,
      });

      const features = service.buildFeatures(activity);
      expect(features.shape).toBe('interval');

      const candidate = service.scoreSession(
        tempo,
        features,
        new Date(2026, 8, 15),
      );
      expect(candidate.score).toBeLessThanOrEqual(0.45);

      const result = await service.matchActivity('user-1', activity);
      expect(result.matched).toBe(false);
    });

    it('não vincula 5x800 a fartlek dois dias depois', async () => {
      const tempo = makeSession({
        id: 'session-tempo',
        day: 'Ter',
        dayOrder: 1,
        type: 'tempo',
        plannedDistance: 6500,
        plannedPace: 365,
        notes: 'Tempo run: 18min contínuos no pace 6:05/km.',
      });
      const fartlek = makeSession({
        id: 'session-fartlek',
        day: 'Qui',
        dayOrder: 3,
        type: 'fartlek',
        plannedDistance: 5600,
        plannedPace: 355,
        notes: 'Fartlek 10x(1min forte / 1min leve).',
      });
      const nextWeekStart = new Date(weekStart);
      nextWeekStart.setDate(nextWeekStart.getDate() + 7);

      const distantInterval = makeSession({
        id: 'session-distant',
        day: 'Qui',
        dayOrder: 3,
        type: 'interval',
        plannedDistance: 14800,
        plannedPace: 356,
        notes: '3x3000m no pace da prova (5:56/km).',
      });

      const plan = {
        id: 'plan-1',
        userId: 'user-1',
        weekStart: weekStart.toISOString(),
        sessions: [tempo, fartlek],
      } as TrainingPlan;
      const nextPlan = {
        id: 'plan-2',
        userId: 'user-1',
        weekStart: nextWeekStart.toISOString(),
        sessions: [distantInterval],
      } as TrainingPlan;

      const { service } = createService({ plans: [plan, nextPlan] });

      const laps = [
        { distance: 2790, moving_time: 1080, elapsed_time: 1080 },
        ...Array.from({ length: 5 }).flatMap(() => [
          { distance: 800, moving_time: 258, elapsed_time: 258 },
          { distance: 20, moving_time: 90, elapsed_time: 90 },
        ]),
        { distance: 2880, moving_time: 1080, elapsed_time: 1080 },
      ];

      const activity = makeActivity({
        name: '5x800',
        distance: 9740,
        moving_time: 3374,
        average_speed: 2.886,
        max_speed: 4.2,
        laps,
      });

      const result = await service.matchActivity('user-1', activity);

      expect(result.matched).toBe(false);
    });

    it('vincula quando a estrutura de repetições bate, mesmo dias depois', async () => {
      const tempo = makeSession({
        id: 'session-tempo',
        day: 'Ter',
        dayOrder: 1,
        type: 'tempo',
        plannedDistance: 6500,
        plannedPace: 365,
        notes: 'Tempo run: 18min contínuos no pace 6:05/km.',
      });
      const interval = makeSession({
        id: 'session-interval',
        day: 'Qui',
        dayOrder: 3,
        type: 'interval',
        plannedDistance: 14800,
        plannedPace: 356,
        notes: 'Aquecimento 2km + 5x800m no pace 5:56/km com 2:00 de trote.',
      });
      const plan = {
        id: 'plan-1',
        userId: 'user-1',
        weekStart: weekStart.toISOString(),
        sessions: [tempo, interval],
      } as TrainingPlan;

      const { service } = createService({ plans: [plan] });

      const laps = [
        { distance: 2790, moving_time: 1080, elapsed_time: 1080 },
        ...Array.from({ length: 5 }).map(() => ({
          distance: 800,
          moving_time: 258,
          elapsed_time: 258,
        })),
        { distance: 2880, moving_time: 1080, elapsed_time: 1080 },
      ];

      const activity = makeActivity({
        name: '5x800',
        distance: 9740,
        moving_time: 3374,
        average_speed: 2.886,
        max_speed: 4.2,
        laps,
      });

      const result = await service.matchActivity('user-1', activity);

      expect(result.matched).toBe(true);
      expect(result.method).toBe('auto');
      expect(result.sessionId).toBe('session-interval');
    });

    it('não vincula corrida longa a treino curto no mesmo dia', async () => {
      const strides = makeSession({
        id: 'session-strides',
        day: 'Ter',
        dayOrder: 1,
        type: 'interval',
        plannedDistance: 1200,
        plannedPace: 380,
        notes: '8 retas de 20s acelerando com 40s de trote.',
      });
      const plan = {
        id: 'plan-1',
        userId: 'user-1',
        weekStart: weekStart.toISOString(),
        sessions: [strides],
      } as TrainingPlan;

      const { service } = createService({ plans: [plan] });

      const laps = Array.from({ length: 6 }).flatMap(() => [
        { distance: 800, moving_time: 258, elapsed_time: 258 },
        { distance: 400, moving_time: 180, elapsed_time: 180 },
      ]);

      const activity = makeActivity({
        name: '5x800',
        distance: 9740,
        moving_time: 3374,
        average_speed: 2.886,
        max_speed: 4.2,
        laps,
      });

      const result = await service.matchActivity('user-1', activity);

      expect(result.matched).toBe(false);
    });

    it('não vincula corrida longa sem voltas a treino leve curto', async () => {
      const easy = makeSession({
        id: 'session-easy',
        day: 'Seg',
        dayOrder: 0,
        type: 'easy',
        plannedDistance: 3400,
        plannedPace: 450,
        notes: 'Corrida leve de 3.4km em ritmo de conversa (7:30/km).',
      });
      const plan = {
        id: 'plan-1',
        userId: 'user-1',
        weekStart: weekStart.toISOString(),
        sessions: [easy],
      } as TrainingPlan;

      const { service } = createService({ plans: [plan] });

      const activity = makeActivity({
        name: 'Corrida',
        distance: 9700,
        moving_time: 2900,
        average_speed: 3.34,
        max_speed: undefined,
        laps: [],
      });

      const result = await service.matchActivity('user-1', activity);

      expect(result.matched).toBe(false);
    });

    it('respeita vínculo manual e não re-matcheia', async () => {
      const session = makeSession({ activityId: 'activity-1' });
      const plan = {
        id: 'plan-1',
        userId: 'user-1',
        weekStart: weekStart.toISOString(),
        sessions: [session],
      } as TrainingPlan;

      const { service, sessionRepository } = createService({ plans: [plan] });
      sessionRepository.count.mockResolvedValue(1);

      const result = await service.matchActivity('user-1', makeActivity());

      expect(result.matched).toBe(false);
      expect(result.reason).toBe('vínculo manual');
    });

    it('não vincula quando o melhor score é baixo', async () => {
      const session = makeSession({ type: 'easy', plannedDistance: 5000 });
      const plan = {
        id: 'plan-1',
        userId: 'user-1',
        weekStart: weekStart.toISOString(),
        sessions: [session],
      } as TrainingPlan;

      const { service } = createService({ plans: [plan] });
      const activity = makeActivity({
        name: 'Pedalada',
        distance: 20000,
        moving_time: 8000,
        laps: [],
      });

      jest.spyOn(service, 'scoreSession').mockReturnValue({
        session,
        score: 0.2,
        reasons: [],
      });

      const result = await service.matchActivity('user-1', activity);
      expect(result.matched).toBe(false);
    });
  });

  describe('linkActivityToSession', () => {
    it('recusa vínculo manual com sessão de descanso', async () => {
      const rest = makeSession({
        type: 'rest',
        plannedDistance: 0,
        plannedPace: 0,
        completed: true,
        activityId: 'activity-old',
        actualDistance: 9000,
        actualPace: 380,
        actualMovingTime: 3420,
        matchMethod: 'auto',
        matchScore: 0.9,
        matchedAt: new Date(),
      });
      const plan = {
        id: 'plan-1',
        userId: 'user-1',
        weekStart: new Date(2026, 8, 14).toISOString(),
        sessions: [rest],
      } as TrainingPlan;

      const { service, sessionRepository } = createService({
        linkPlan: plan,
        activity: makeActivity({ user: { id: 'user-1' } as never }),
      });

      const promise = service.linkActivityToSession(
        'user-1',
        'plan-1',
        'session-1',
        'activity-1',
      );

      await expect(promise).rejects.toBeInstanceOf(BadRequestException);
      await expect(promise).rejects.toMatchObject({
        response: { code: 'REST_SESSION' },
      });
      await expect(promise).rejects.toMatchObject({ status: 400 });
      expect(rest.activityId).toBe('activity-old');
      expect(rest.completed).toBe(true);
      expect(rest.actualDistance).toBe(9000);
      expect(sessionRepository.save).not.toHaveBeenCalled();
    });

    it('devolve vazio quando a atividade não existe, mesmo em descanso', async () => {
      const rest = makeSession({ type: 'rest', plannedDistance: 0 });
      const plan = {
        id: 'plan-1',
        userId: 'user-1',
        weekStart: new Date(2026, 8, 14).toISOString(),
        sessions: [rest],
      } as TrainingPlan;

      const { service, sessionRepository } = createService({
        linkPlan: plan,
        activity: null,
      });

      const result = await service.linkActivityToSession(
        'user-1',
        'plan-1',
        'session-1',
        'activity-1',
      );

      expect(result).toBeNull();
      expect(sessionRepository.save).not.toHaveBeenCalled();
    });

    it('não vincula atividade de outro atleta e nada muda', async () => {
      const session = makeSession({ completed: false, activityId: null });
      const plan = {
        id: 'plan-1',
        userId: 'user-1',
        weekStart: new Date(2026, 8, 14).toISOString(),
        sessions: [session],
      } as TrainingPlan;

      const { service, sessionRepository, activityRepository } = createService({
        linkPlan: plan,
        activity: makeActivity({ user: { id: 'user-2' } as never }),
      });

      const result = await service.linkActivityToSession(
        'user-1',
        'plan-1',
        'session-1',
        'activity-1',
      );

      expect(activityRepository.findOne).toHaveBeenCalledWith({
        where: { id: 'activity-1', user: { id: 'user-1' } },
      });
      expect(result).toBeNull();
      expect(session.activityId).toBeNull();
      expect(sessionRepository.save).not.toHaveBeenCalled();
    });
  });

  describe('unlinkSessionsForActivity', () => {
    it('limpa vínculo e marca como não concluído', async () => {
      const linked = makeSession({
        activityId: 'activity-1',
        actualDistance: 16100,
        actualPace: 366,
        actualMovingTime: 5900,
        matchMethod: 'auto',
        matchScore: 0.98,
        matchedAt: new Date(),
        completed: true,
        plan: { userId: 'user-1' } as TrainingPlan,
      });

      const { service, sessionRepository } = createService({
        sessions: [linked],
      });

      const count = await service.unlinkSessionsForActivity(
        'activity-1',
        'user-1',
      );

      expect(sessionRepository.find).toHaveBeenCalledWith({
        where: { activityId: 'activity-1', plan: { userId: 'user-1' } },
      });
      expect(count).toBe(1);
      expect(linked.activityId).toBeNull();
      expect(linked.completed).toBe(false);
      expect(linked.actualDistance).toBeNull();
      expect(linked.matchMethod).toBeNull();
      expect(sessionRepository.save).toHaveBeenCalled();
    });

    it('desvincula apenas as sessões do plano do atleta', async () => {
      const ownSession = makeSession({
        id: 'session-1',
        activityId: 'activity-1',
        matchMethod: 'auto',
        completed: true,
        plan: { userId: 'user-1' } as TrainingPlan,
      });
      const otherSession = makeSession({
        id: 'session-2',
        planId: 'plan-2',
        activityId: 'activity-1',
        matchMethod: 'auto',
        completed: true,
        plan: { userId: 'user-2' } as TrainingPlan,
      });

      const { service, sessionRepository } = createService({
        sessions: [ownSession, otherSession],
      });

      const count = await service.unlinkSessionsForActivity(
        'activity-1',
        'user-1',
      );

      expect(count).toBe(1);
      expect(ownSession.activityId).toBeNull();
      expect(ownSession.completed).toBe(false);
      expect(otherSession.activityId).toBe('activity-1');
      expect(otherSession.completed).toBe(true);
      expect(sessionRepository.save).toHaveBeenCalledWith([ownSession]);
    });
  });

  describe('Sessão de benchmark', () => {
    const weekStart = new Date(2026, 8, 14);

    function benchmarkSession(overrides: Partial<TrainingSession> = {}) {
      return makeSession({
        id: 'session-benchmark',
        day: 'Ter',
        dayOrder: 1,
        type: 'benchmark',
        plannedDistance: 6500,
        plannedPace: 300,
        notes:
          'Sessão de benchmark: 2 km de aquecimento leve + 3 km fortes no pace de intervalo + 1,5 km de desaquecimento leve.',
        completed: false,
        activityId: null,
        ...overrides,
      });
    }

    function benchmarkPlan(session: TrainingSession): TrainingPlan {
      return {
        id: 'plan-1',
        userId: 'user-1',
        goalId: 'goal-1',
        weekStart: weekStart.toISOString(),
        sessions: [session],
      } as TrainingPlan;
    }

    it('aceita vínculo manual de corrida posterior em outro dia/semana na sessão pendente', async () => {
      const session = benchmarkSession({ activityId: null, completed: false });
      const plan = {
        ...benchmarkPlan(session),
        kind: 'benchmark',
        createdAt: new Date('2026-09-15T10:00:00.000Z'),
      } as TrainingPlan;
      const activity = makeActivity({
        user: { id: 'user-1' } as never,
        start_date: new Date('2026-09-28T07:00:00.000Z'),
        start_date_local: new Date(2026, 8, 28, 7, 0),
        distance: 3000,
        moving_time: 900,
        laps: [],
      });
      const { service } = createService({ linkPlan: plan, activity });

      const result = await service.linkActivityToSession(
        'user-1',
        'plan-1',
        'session-benchmark',
        'activity-1',
      );

      expect(result).toBe(session);
      expect(session.completed).toBe(true);
      expect(session.activityId).toBe('activity-1');
      expect(session.matchMethod).toBe('manual');
    });

    it('recusa Atividade anterior à criação do plano pendente com ACTIVITY_BEFORE_BENCHMARK sem desvincular nem alterar a sessão', async () => {
      const existingLinked = makeSession({
        id: 'session-other',
        planId: 'plan-previous',
        activityId: 'activity-1',
        matchMethod: 'auto',
        completed: true,
      });
      const session = benchmarkSession({
        activityId: null,
        completed: false,
        notes: 'Notas originais.',
      });
      const plan = {
        ...benchmarkPlan(session),
        kind: 'benchmark',
        createdAt: new Date('2026-09-15T10:00:00.000Z'),
      } as TrainingPlan;
      const activity = makeActivity({
        user: { id: 'user-1' } as never,
        start_date: new Date('2026-09-14T07:00:00.000Z'),
        start_date_local: new Date(2026, 8, 14, 7, 0),
      });
      const { service, sessionRepository } = createService({
        linkPlan: plan,
        sessions: [existingLinked],
        activity,
      });

      const error = await service
        .linkActivityToSession(
          'user-1',
          'plan-1',
          'session-benchmark',
          'activity-1',
        )
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        code: 'ACTIVITY_BEFORE_BENCHMARK',
      });
      expect(sessionRepository.save).not.toHaveBeenCalled();
      expect(existingLinked.activityId).toBe('activity-1');
      expect(existingLinked.completed).toBe(true);
      expect(session.activityId).toBeNull();
      expect(session.completed).toBe(false);
      expect(session.notes).toBe('Notas originais.');
    });

    it('ignora Atividade anterior à criação do plano pendente no pareamento automático/IA/backfill', async () => {
      const session = benchmarkSession();
      const plan = {
        ...benchmarkPlan(session),
        kind: 'benchmark',
        createdAt: new Date('2026-09-15T10:00:00.000Z'),
      } as TrainingPlan;
      const activity = makeActivity({
        user: { id: 'user-1' } as never,
        name: 'Benchmark 3km',
        start_date: new Date('2026-09-14T07:00:00.000Z'),
        start_date_local: new Date(2026, 8, 14, 7, 0),
        distance: 6500,
        moving_time: 2400,
        laps: [
          { distance: 2000, moving_time: 600, elapsed_time: 600 },
          { distance: 3000, moving_time: 900, elapsed_time: 900 },
          { distance: 1500, moving_time: 825, elapsed_time: 825 },
        ],
      });
      const { service, sessionRepository, aiService, trainingPlans } =
        createService({
          plans: [plan],
          linkPlan: plan,
          activity,
          goal: { id: 'goal-1', userId: 'user-1' } as Goal,
        });

      const result = await service.matchActivity('user-1', activity);

      expect(result).toMatchObject({
        matched: false,
        reason: 'nenhum candidato',
      });
      expect(session.completed).toBe(false);
      expect(sessionRepository.save).not.toHaveBeenCalled();
      expect(aiService.classifyActivityMatch).not.toHaveBeenCalled();
      expect(trainingPlans.generatePlanAfterBenchmark).not.toHaveBeenCalled();
    });

    it('extrai o trecho de 3 km ao vincular benchmark e grava o Benchmark verificado', async () => {
      const session = benchmarkSession();
      const plan = benchmarkPlan(session);
      const goal = {
        id: 'goal-1',
        userId: 'user-1',
        threeKmTime: 1200,
        threeKmVerifiedAt: null,
        benchmarkRetryAt: new Date('2026-09-01T10:00:00.000Z'),
      } as Goal;
      const activity = makeActivity({
        user: { id: 'user-1' } as never,
        distance: 6500,
        moving_time: 2400,
        laps: [
          { distance: 2000, moving_time: 600, elapsed_time: 600 },
          { distance: 3100, moving_time: 930, elapsed_time: 930 },
          { distance: 1400, moving_time: 870, elapsed_time: 870 },
        ],
      });
      const { service, goalRepository, sessionRepository } = createService({
        linkPlan: plan,
        goal,
        activity,
      });

      await service.linkActivityToSession(
        'user-1',
        'plan-1',
        'session-benchmark',
        'activity-1',
      );

      expect(session.completed).toBe(true);
      expect(session.activityId).toBe('activity-1');
      expect(goal.threeKmTime).toBe(900);
      expect(goal.threeKmVerifiedAt).toBeInstanceOf(Date);
      expect(goal.benchmarkRetryAt).toBeNull();
      expect(goalRepository.save).toHaveBeenCalledWith(goal);
      expect(sessionRepository.save).toHaveBeenCalledWith(session);
    });

    it('dispara a geração do Plano ao extrair o trecho de 3 km no plano pendente', async () => {
      const session = benchmarkSession();
      const plan = {
        ...benchmarkPlan(session),
        kind: 'benchmark',
        createdAt: new Date('2026-09-14T10:00:00.000Z'),
      } as TrainingPlan;
      const goal = {
        id: 'goal-1',
        userId: 'user-1',
        status: 'pending_benchmark',
        threeKmTime: 0,
        threeKmVerifiedAt: null,
        benchmarkRetryAt: new Date('2026-09-15T10:00:00.000Z'),
      } as Goal;
      const activity = makeActivity({
        user: { id: 'user-1' } as never,
        start_date: new Date('2026-09-15T07:00:00.000Z'),
        distance: 6500,
        moving_time: 2400,
        laps: [
          { distance: 2000, moving_time: 600, elapsed_time: 600 },
          { distance: 3000, moving_time: 900, elapsed_time: 900 },
          { distance: 1500, moving_time: 825, elapsed_time: 825 },
        ],
      });
      const { service, goalRepository, trainingPlans } = createService({
        linkPlan: plan,
        goal,
        activity,
      });

      await service.linkActivityToSession(
        'user-1',
        'plan-1',
        'session-benchmark',
        'activity-1',
      );

      expect(goal.threeKmTime).toBe(900);
      expect(goal.threeKmVerifiedAt).toBeInstanceOf(Date);
      expect(goal.benchmarkRetryAt).toBeNull();
      expect(goalRepository.save).toHaveBeenCalledWith(goal);
      expect(trainingPlans.generatePlanAfterBenchmark).toHaveBeenCalledWith(
        'goal-1',
        'user-1',
      );
    });

    it('sem trecho mantém o vínculo e o Benchmark anterior, grava benchmarkRetryAt e a nota sem gerar o Plano', async () => {
      const session = benchmarkSession();
      const plan = {
        ...benchmarkPlan(session),
        kind: 'benchmark',
        createdAt: new Date('2026-09-14T10:00:00.000Z'),
      } as TrainingPlan;
      const goal = {
        id: 'goal-1',
        userId: 'user-1',
        status: 'pending_benchmark',
        threeKmTime: 1200,
        threeKmVerifiedAt: new Date('2026-09-01T10:00:00.000Z'),
        benchmarkRetryAt: null,
      } as Goal;
      const activity = makeActivity({
        user: { id: 'user-1' } as never,
        start_date: new Date('2026-09-15T07:00:00.000Z'),
        distance: 8000,
        moving_time: 3200,
        laps: [],
      });
      const { service, goalRepository, trainingPlans } = createService({
        linkPlan: plan,
        goal,
        activity,
      });

      await service.linkActivityToSession(
        'user-1',
        'plan-1',
        'session-benchmark',
        'activity-1',
      );

      expect(goal.threeKmTime).toBe(1200);
      expect(goal.threeKmVerifiedAt).toEqual(
        new Date('2026-09-01T10:00:00.000Z'),
      );
      expect(goal.benchmarkRetryAt).toBeInstanceOf(Date);
      expect(goalRepository.save).toHaveBeenCalledWith(goal);
      expect(session.completed).toBe(true);
      expect(session.activityId).toBe('activity-1');
      expect(session.notes).toBe(
        `Sessão de benchmark: 2 km de aquecimento leve + 3 km fortes no pace de intervalo + 1,5 km de desaquecimento leve. ${BENCHMARK_RETRY_NOTE}`,
      );
      expect(trainingPlans.generatePlanAfterBenchmark).not.toHaveBeenCalled();
    });

    it('nova Atividade corrigida pareia a mesma sessão sem criar outra Meta', async () => {
      const session = benchmarkSession();
      const plan = {
        ...benchmarkPlan(session),
        kind: 'benchmark',
        createdAt: new Date('2026-09-14T10:00:00.000Z'),
      } as TrainingPlan;
      const goal = {
        id: 'goal-1',
        userId: 'user-1',
        status: 'pending_benchmark',
        threeKmTime: 1200,
        threeKmVerifiedAt: null,
        benchmarkRetryAt: null,
      } as Goal;
      const wrong = makeActivity({
        id: 'activity-wrong',
        user: { id: 'user-1' } as never,
        start_date: new Date('2026-09-15T07:00:00.000Z'),
        distance: 8000,
        moving_time: 3200,
        laps: [],
      });
      const corrected = makeActivity({
        id: 'activity-fixed',
        user: { id: 'user-1' } as never,
        start_date: new Date('2026-09-16T07:00:00.000Z'),
        distance: 6500,
        moving_time: 2400,
        laps: [
          { distance: 2000, moving_time: 600, elapsed_time: 600 },
          { distance: 3000, moving_time: 900, elapsed_time: 900 },
          { distance: 1500, moving_time: 825, elapsed_time: 825 },
        ],
      });
      const { service, activityRepository, trainingPlans } = createService({
        linkPlan: plan,
        goal,
        activity: wrong,
      });
      activityRepository.findOne
        .mockResolvedValueOnce(wrong)
        .mockResolvedValueOnce(corrected);

      await service.linkActivityToSession(
        'user-1',
        'plan-1',
        'session-benchmark',
        'activity-wrong',
      );
      expect(session.notes).toBe(
        `Sessão de benchmark: 2 km de aquecimento leve + 3 km fortes no pace de intervalo + 1,5 km de desaquecimento leve. ${BENCHMARK_RETRY_NOTE}`,
      );
      await service.linkActivityToSession(
        'user-1',
        'plan-1',
        'session-benchmark',
        'activity-fixed',
      );

      expect(session.id).toBe('session-benchmark');
      expect(session.planId).toBe('plan-1');
      expect(session.activityId).toBe('activity-fixed');
      expect(session.completed).toBe(true);
      expect(session.notes).toBe(
        'Sessão de benchmark: 2 km de aquecimento leve + 3 km fortes no pace de intervalo + 1,5 km de desaquecimento leve.',
      );
      expect(goal.id).toBe('goal-1');
      expect(goal.threeKmTime).toBe(900);
      expect(goal.benchmarkRetryAt).toBeNull();
      expect(trainingPlans.generatePlanAfterBenchmark).toHaveBeenCalledTimes(1);
      expect(trainingPlans.generatePlanAfterBenchmark).toHaveBeenCalledWith(
        'goal-1',
        'user-1',
      );
    });

    it('com a trava ocupada o pareamento manual devolve a sessão concluída sem erro', async () => {
      const session = benchmarkSession();
      const plan = {
        ...benchmarkPlan(session),
        kind: 'benchmark',
        createdAt: new Date('2026-09-14T10:00:00.000Z'),
      } as TrainingPlan;
      const goal = {
        id: 'goal-1',
        userId: 'user-1',
        status: 'pending_benchmark',
        threeKmTime: 1200,
        threeKmVerifiedAt: null,
        benchmarkRetryAt: null,
      } as Goal;
      const activity = makeActivity({
        user: { id: 'user-1' } as never,
        start_date: new Date('2026-09-15T07:00:00.000Z'),
        distance: 3000,
        moving_time: 900,
        laps: [],
      });
      const { service, trainingPlans } = createService({
        linkPlan: plan,
        goal,
        activity,
      });
      trainingPlans.generatePlanAfterBenchmark.mockResolvedValue({
        ...goal,
        status: 'pending_benchmark',
      } as Goal);

      const result = await service.linkActivityToSession(
        'user-1',
        'plan-1',
        'session-benchmark',
        'activity-1',
      );

      expect(result).toBe(session);
      expect(session.completed).toBe(true);
      expect(session.activityId).toBe('activity-1');
      expect(goal.threeKmTime).toBe(900);
      expect(trainingPlans.generatePlanAfterBenchmark).toHaveBeenCalledWith(
        'goal-1',
        'user-1',
      );
    });

    it('não dispara geração para sessão benchmark de plano legado', async () => {
      const session = benchmarkSession();
      const plan = {
        ...benchmarkPlan(session),
        kind: 'plan',
        createdAt: new Date('2026-09-14T10:00:00.000Z'),
      } as TrainingPlan;
      const goal = {
        id: 'goal-1',
        userId: 'user-1',
        status: 'active',
        threeKmTime: 1200,
        threeKmVerifiedAt: null,
        benchmarkRetryAt: null,
      } as Goal;
      const activity = makeActivity({
        user: { id: 'user-1' } as never,
        start_date: new Date('2026-09-15T07:00:00.000Z'),
        distance: 6500,
        moving_time: 2400,
        laps: [
          { distance: 2000, moving_time: 600, elapsed_time: 600 },
          { distance: 3000, moving_time: 900, elapsed_time: 900 },
          { distance: 1500, moving_time: 825, elapsed_time: 825 },
        ],
      });
      const { service, trainingPlans } = createService({
        linkPlan: plan,
        goal,
        activity,
      });

      await service.linkActivityToSession(
        'user-1',
        'plan-1',
        'session-benchmark',
        'activity-1',
      );

      expect(goal.threeKmTime).toBe(900);
      expect(trainingPlans.generatePlanAfterBenchmark).not.toHaveBeenCalled();
    });

    it('vincula benchmark pelo caminho automático e atualiza o Benchmark verificado', async () => {
      const session = benchmarkSession({
        day: 'Ter',
        dayOrder: 1,
      });
      const plan = benchmarkPlan(session);
      const goal = {
        id: 'goal-1',
        userId: 'user-1',
        threeKmTime: 1200,
      } as Goal;
      const activity = makeActivity({
        user: { id: 'user-1' } as never,
        name: 'Benchmark 3km',
        distance: 6500,
        moving_time: 2550,
        laps: [
          { distance: 3500, moving_time: 1350, elapsed_time: 1350 },
          { distance: 3000, moving_time: 900, elapsed_time: 900 },
        ],
      });
      const { service, goalRepository } = createService({
        plans: [plan],
        linkPlan: plan,
        goal,
      });

      const result = await service.matchActivity('user-1', activity);

      expect(result.matched).toBe(true);
      expect(session.type).toBe('benchmark');
      expect(session.completed).toBe(true);
      expect(goal.threeKmTime).toBe(900);
      expect(goal.threeKmVerifiedAt).toBeInstanceOf(Date);
      expect(goalRepository.save).toHaveBeenCalled();
    });

    it('extrai o trecho de 3 km ao vincular benchmark pelo caminho de IA', async () => {
      const session = benchmarkSession();
      const plan = benchmarkPlan(session);
      const goal = {
        id: 'goal-1',
        userId: 'user-1',
        threeKmTime: 1200,
        threeKmVerifiedAt: null,
        benchmarkRetryAt: null,
      } as Goal;
      const activity = makeActivity({
        user: { id: 'user-1' } as never,
        name: 'Corrida solta',
        distance: 6500,
        moving_time: 2550,
        laps: [
          { distance: 2000, moving_time: 600, elapsed_time: 600 },
          { distance: 3000, moving_time: 900, elapsed_time: 900 },
          { distance: 1500, moving_time: 825, elapsed_time: 825 },
        ],
      });
      const { service, goalRepository } = createService({
        plans: [plan],
        linkPlan: plan,
        goal,
        aiPick: {
          sessionId: 'session-benchmark',
          reason: 'formato de benchmark',
        },
      });
      jest.spyOn(service, 'scoreSession').mockReturnValueOnce({
        session,
        score: 0.45,
        reasons: [],
      });

      const result = await service.matchActivity('user-1', activity);

      expect(result.matched).toBe(true);
      expect(result.method).toBe('ai');
      expect(session.completed).toBe(true);
      expect(goal.threeKmTime).toBe(900);
      expect(goal.threeKmVerifiedAt).toBeInstanceOf(Date);
      expect(goal.benchmarkRetryAt).toBeNull();
      expect(goalRepository.save).toHaveBeenCalledWith(goal);
    });

    it('sem trecho de 3 km preserva o Benchmark, grava retry e anexa a nota fixa', async () => {
      const session = benchmarkSession();
      const plan = benchmarkPlan(session);
      const goal = {
        id: 'goal-1',
        userId: 'user-1',
        threeKmTime: 1200,
        threeKmVerifiedAt: null,
        benchmarkRetryAt: null,
      } as Goal;
      const activity = makeActivity({
        user: { id: 'user-1' } as never,
        distance: 8000,
        moving_time: 3200,
        laps: [],
      });
      const { service, goalRepository } = createService({
        linkPlan: plan,
        goal,
        activity,
      });

      await service.linkActivityToSession(
        'user-1',
        'plan-1',
        'session-benchmark',
        'activity-1',
      );

      expect(goal.threeKmTime).toBe(1200);
      expect(goal.threeKmVerifiedAt).toBeNull();
      expect(goal.benchmarkRetryAt).toBeInstanceOf(Date);
      expect(session.completed).toBe(true);
      expect(session.activityId).toBe('activity-1');
      expect(session.notes).toBe(
        `Sessão de benchmark: 2 km de aquecimento leve + 3 km fortes no pace de intervalo + 1,5 km de desaquecimento leve. ${BENCHMARK_RETRY_NOTE}`,
      );
      expect(goalRepository.save).toHaveBeenCalledWith(goal);
    });

    it('sucesso posterior limpa benchmarkRetryAt e a orientação', async () => {
      const session = benchmarkSession({
        notes: `Sessão de benchmark. ${BENCHMARK_RETRY_NOTE}`,
      });
      const plan = benchmarkPlan(session);
      const goal = {
        id: 'goal-1',
        userId: 'user-1',
        threeKmTime: 1200,
        threeKmVerifiedAt: null,
        benchmarkRetryAt: new Date('2026-09-16T10:00:00.000Z'),
      } as Goal;
      const activity = makeActivity({
        user: { id: 'user-1' } as never,
        distance: 3000,
        moving_time: 900,
        laps: [],
      });
      const { service } = createService({
        linkPlan: plan,
        goal,
        activity,
      });

      await service.linkActivityToSession(
        'user-1',
        'plan-1',
        'session-benchmark',
        'activity-1',
      );

      expect(goal.threeKmTime).toBe(900);
      expect(goal.threeKmVerifiedAt).toBeInstanceOf(Date);
      expect(goal.benchmarkRetryAt).toBeNull();
      expect(session.notes).toBe('Sessão de benchmark.');
      expect(session.notes).not.toContain(BENCHMARK_RETRY_NOTE);
    });

    it('sucesso em nova sessão limpa a orientação da sessão anterior do plano', async () => {
      const failed = benchmarkSession({
        id: 'session-benchmark-old',
        notes: `Sessão de benchmark. ${BENCHMARK_RETRY_NOTE}`,
      });
      const session = benchmarkSession({ id: 'session-benchmark-new' });
      const otherPlan = benchmarkSession({
        id: 'session-benchmark-other-plan',
        planId: 'plan-2',
        notes: `Sessão de benchmark. ${BENCHMARK_RETRY_NOTE}`,
      });
      const plan = {
        ...benchmarkPlan(session),
        sessions: [failed, session],
      } as TrainingPlan;
      const goal = {
        id: 'goal-1',
        userId: 'user-1',
        threeKmTime: 1200,
        threeKmVerifiedAt: null,
        benchmarkRetryAt: new Date('2026-09-16T10:00:00.000Z'),
      } as Goal;
      const activity = makeActivity({
        user: { id: 'user-1' } as never,
        distance: 3000,
        moving_time: 900,
        laps: [],
      });
      const { service, sessionRepository } = createService({
        linkPlan: plan,
        sessions: [failed, session, otherPlan],
        goal,
        activity,
      });

      await service.linkActivityToSession(
        'user-1',
        'plan-1',
        'session-benchmark-new',
        'activity-1',
      );

      expect(goal.benchmarkRetryAt).toBeNull();
      expect(session.completed).toBe(true);
      expect(failed.notes).toBe('Sessão de benchmark.');
      expect(failed.notes).not.toContain(BENCHMARK_RETRY_NOTE);
      expect(otherPlan.notes).toBe(
        `Sessão de benchmark. ${BENCHMARK_RETRY_NOTE}`,
      );
      expect(sessionRepository.save).toHaveBeenCalledWith(failed);
    });
  });
});
