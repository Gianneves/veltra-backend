import { GoalsService } from './goals.service';
import { Goal } from './entities/goal.entity';
import { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import { WeeklyReview } from 'src/weekly-reviews/entities/weekly-review.entity';
import { PlanCalibration } from 'src/training-plans/entities/plan-calibration.entity';
import { TrainingPlansService } from 'src/training-plans/training-plans.service';
import type {
  AthleteProfile,
  RecentForm,
} from 'src/training-plans/athlete-profile.service';
import { emptyTrainingPattern } from 'src/training-plans/training-pattern';
import {
  GOAL_ASSESSMENT_FALLBACK_SUMMARY,
  GOAL_ASSESSMENT_FALLBACK_SUMMARY_UNDER_12,
} from './goal-assessment';

interface DbState {
  goals: Goal[];
  plans: TrainingPlan[];
  sessions: TrainingSession[];
  reviews: WeeklyReview[];
  calibrations: PlanCalibration[];
}

function goal(id: string, userId: string): Goal {
  return { id, userId, status: 'active' } as Goal;
}

function plan(
  id: string,
  userId: string,
  goalId: string,
  weekStart: string,
): TrainingPlan {
  return { id, userId, goalId, weekStart } as TrainingPlan;
}

function session(id: string, planId: string): TrainingSession {
  return {
    id,
    planId,
    day: 'Seg',
    dayOrder: 0,
    type: 'easy',
    plannedDistance: 5000,
    plannedPace: 360,
    completed: false,
  } as TrainingSession;
}

function review(id: string, userId: string, planId: string): WeeklyReview {
  return {
    id,
    userId,
    planId,
    weekStart: '2026-10-05T00:00:00.000Z',
    status: 'final',
  } as WeeklyReview;
}

function calibration(
  id: string,
  userId: string,
  planId: string,
): PlanCalibration {
  return {
    id,
    userId,
    planId,
    weekStart: '2026-10-05T00:00:00.000Z',
    status: 'partial',
  } as PlanCalibration;
}

function createMemoryDb(initial: DbState) {
  let state: DbState = structuredClone(initial);
  let failPlanDelete = false;
  let insideTransaction = false;

  const cascadeDeletePlans = (criteria: {
    userId: string;
    goalId: string;
  }): number => {
    const removedIds = new Set(
      state.plans
        .filter(
          (item) =>
            item.userId === criteria.userId && item.goalId === criteria.goalId,
        )
        .map((item) => item.id),
    );

    state.plans = state.plans.filter((item) => !removedIds.has(item.id));
    state.sessions = state.sessions.filter(
      (item) => !removedIds.has(item.planId),
    );
    state.reviews = state.reviews.filter(
      (item) => !removedIds.has(item.planId),
    );
    state.calibrations = state.calibrations.filter(
      (item) => !removedIds.has(item.planId),
    );
    return removedIds.size;
  };

  const planRepository = {
    delete: jest.fn(
      (criteria: {
        userId: string;
        goalId: string;
      }): Promise<{
        affected: number;
      }> => {
        if (!insideTransaction) {
          return Promise.reject(
            new Error('remoção de planos fora da transação'),
          );
        }
        if (failPlanDelete) {
          return Promise.reject(new Error('falha ao remover planos'));
        }
        return Promise.resolve({ affected: cascadeDeletePlans(criteria) });
      },
    ),
  };

  const manager = {
    delete: jest.fn(
      (
        entity: unknown,
        criteria: { id: string; userId: string },
      ): Promise<{ affected: number }> => {
        if (!insideTransaction) {
          return Promise.reject(new Error('remoção da meta fora da transação'));
        }
        if (entity !== Goal) {
          return Promise.reject(new Error('entidade inesperada'));
        }

        const before = state.goals.length;
        state.goals = state.goals.filter(
          (item) =>
            !(item.id === criteria.id && item.userId === criteria.userId),
        );
        return Promise.resolve({ affected: before - state.goals.length });
      },
    ),
    getRepository: jest.fn((entity: unknown) => {
      if (entity === TrainingPlan) return planRepository;
      throw new Error('repositório inesperado');
    }),
  };

  const goalRepository = {
    manager: {
      transaction: jest.fn(
        async <T>(callback: (entityManager: typeof manager) => Promise<T>) => {
          const snapshot = structuredClone(state);
          insideTransaction = true;
          try {
            return await callback(manager);
          } catch (err) {
            state = snapshot;
            throw err;
          } finally {
            insideTransaction = false;
          }
        },
      ),
    },
  };

  return {
    goalRepository,
    manager,
    planRepository,
    get state() {
      return state;
    },
    set failPlanDelete(value: boolean) {
      failPlanDelete = value;
    },
  };
}

function createService(initial: DbState) {
  const db = createMemoryDb(initial);
  const trainingPlansService = new TrainingPlansService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );
  const service = new GoalsService(
    db.goalRepository as any,
    {} as any,
    trainingPlansService,
    {} as any,
    {} as any,
  );
  return { db, service };
}

describe('GoalsService.delete', () => {
  it('exclui a meta e todos os planos dela numa única transação', async () => {
    const initial: DbState = {
      goals: [goal('goal-1', 'user-1')],
      plans: [
        plan('plan-past', 'user-1', 'goal-1', '2026-10-05T00:00:00.000Z'),
        plan('plan-future', 'user-1', 'goal-1', '2026-12-07T00:00:00.000Z'),
      ],
      sessions: [
        session('session-past', 'plan-past'),
        session('session-future', 'plan-future'),
      ],
      reviews: [
        review('review-past', 'user-1', 'plan-past'),
        review('review-future', 'user-1', 'plan-future'),
      ],
      calibrations: [
        calibration('cal-past', 'user-1', 'plan-past'),
        calibration('cal-future', 'user-1', 'plan-future'),
      ],
    };
    const { db, service } = createService(initial);

    const result = await service.delete('goal-1', 'user-1');

    expect(result).toEqual({ deleted: true, id: 'goal-1' });
    expect(db.goalRepository.manager.transaction).toHaveBeenCalledTimes(1);
    expect(db.manager.delete).toHaveBeenCalledWith(Goal, {
      id: 'goal-1',
      userId: 'user-1',
    });
    expect(db.planRepository.delete).toHaveBeenCalledWith({
      userId: 'user-1',
      goalId: 'goal-1',
    });
    expect(db.state.goals).toEqual([]);
    expect(db.state.plans).toEqual([]);
    expect(db.state.sessions).toEqual([]);
    expect(db.state.reviews).toEqual([]);
    expect(db.state.calibrations).toEqual([]);
  });

  it('propaga o erro e aborta a transação sem remover nada quando a exclusão dos planos falha', async () => {
    const initial: DbState = {
      goals: [goal('goal-1', 'user-1')],
      plans: [
        plan('plan-past', 'user-1', 'goal-1', '2026-10-05T00:00:00.000Z'),
        plan('plan-future', 'user-1', 'goal-1', '2026-12-07T00:00:00.000Z'),
      ],
      sessions: [
        session('session-past', 'plan-past'),
        session('session-future', 'plan-future'),
      ],
      reviews: [
        review('review-past', 'user-1', 'plan-past'),
        review('review-future', 'user-1', 'plan-future'),
      ],
      calibrations: [calibration('cal-future', 'user-1', 'plan-future')],
    };
    const { db, service } = createService(initial);
    db.failPlanDelete = true;

    await expect(service.delete('goal-1', 'user-1')).rejects.toThrow(
      'falha ao remover planos',
    );

    expect(db.goalRepository.manager.transaction).toHaveBeenCalledTimes(1);
    expect(db.state).toEqual(initial);
  });

  it('remove só a meta e os planos do atleta e daquela meta, preservando outra meta e outro atleta', async () => {
    const initial: DbState = {
      goals: [
        goal('goal-1', 'user-1'),
        goal('goal-2', 'user-1'),
        goal('goal-other', 'user-2'),
      ],
      plans: [
        plan('plan-goal-1', 'user-1', 'goal-1', '2026-10-05T00:00:00.000Z'),
        plan(
          'plan-goal-1-future',
          'user-1',
          'goal-1',
          '2026-12-07T00:00:00.000Z',
        ),
        plan('plan-goal-2', 'user-1', 'goal-2', '2026-10-05T00:00:00.000Z'),
        plan(
          'plan-user-2-same-goal',
          'user-2',
          'goal-1',
          '2026-10-05T00:00:00.000Z',
        ),
      ],
      sessions: [
        session('session-goal-1', 'plan-goal-1'),
        session('session-goal-1-future', 'plan-goal-1-future'),
        session('session-goal-2', 'plan-goal-2'),
        session('session-user-2', 'plan-user-2-same-goal'),
      ],
      reviews: [
        review('review-goal-1', 'user-1', 'plan-goal-1'),
        review('review-goal-1-future', 'user-1', 'plan-goal-1-future'),
        review('review-goal-2', 'user-1', 'plan-goal-2'),
        review('review-user-2', 'user-2', 'plan-user-2-same-goal'),
      ],
      calibrations: [
        calibration('cal-goal-1', 'user-1', 'plan-goal-1'),
        calibration('cal-goal-1-future', 'user-1', 'plan-goal-1-future'),
        calibration('cal-goal-2', 'user-1', 'plan-goal-2'),
        calibration('cal-user-2', 'user-2', 'plan-user-2-same-goal'),
      ],
    };
    const { db, service } = createService(initial);

    await service.delete('goal-1', 'user-1');

    expect(db.state.goals.map((item) => item.id)).toEqual([
      'goal-2',
      'goal-other',
    ]);
    expect(db.state.plans.map((item) => item.id)).toEqual([
      'plan-goal-2',
      'plan-user-2-same-goal',
    ]);
    expect(db.state.sessions.map((item) => item.id)).toEqual([
      'session-goal-2',
      'session-user-2',
    ]);
    expect(db.state.reviews.map((item) => item.id)).toEqual([
      'review-goal-2',
      'review-user-2',
    ]);
    expect(db.state.calibrations.map((item) => item.id)).toEqual([
      'cal-goal-2',
      'cal-user-2',
    ]);
  });

  it('devolve 404 para meta de outro atleta ou inexistente sem remover dados', async () => {
    const initial: DbState = {
      goals: [goal('goal-1', 'user-1')],
      plans: [
        plan('plan-goal-1', 'user-1', 'goal-1', '2026-10-05T00:00:00.000Z'),
      ],
      sessions: [session('session-goal-1', 'plan-goal-1')],
      reviews: [review('review-goal-1', 'user-1', 'plan-goal-1')],
      calibrations: [calibration('cal-goal-1', 'user-1', 'plan-goal-1')],
    };
    const { db, service } = createService(initial);

    for (const [id, userId] of [
      ['goal-1', 'user-2'],
      ['missing-goal', 'user-1'],
    ] as const) {
      const error: unknown = await service
        .delete(id, userId)
        .catch((caught: unknown) => caught);

      expect((error as { getStatus: () => number }).getStatus()).toBe(404);
      expect(db.state).toEqual(initial);
    }
  });

  it('exclui Meta nova em espera removendo só a Meta nova e o plano pendente e devolve a Meta anterior', async () => {
    const initial: DbState = {
      goals: [
        {
          ...goal('goal-old', 'user-1'),
          status: 'active',
          createdAt: new Date('2026-10-01T12:00:00.000Z'),
        } as Goal,
        {
          ...goal('goal-new', 'user-1'),
          status: 'pending_benchmark',
          createdAt: new Date('2026-10-10T12:00:00.000Z'),
        } as Goal,
      ],
      plans: [
        {
          ...plan('plan-old', 'user-1', 'goal-old', '2026-10-05T00:00:00.000Z'),
          kind: 'plan',
          supersededAt: null,
        } as TrainingPlan,
        {
          ...plan(
            'plan-pending',
            'user-1',
            'goal-new',
            '2026-10-12T00:00:00.000Z',
          ),
          kind: 'benchmark',
          supersededAt: null,
        } as TrainingPlan,
      ],
      sessions: [
        session('session-old', 'plan-old'),
        session('session-pending', 'plan-pending'),
      ],
      reviews: [],
      calibrations: [],
    };
    const { db, service } = createService(initial);

    const result = await service.delete('goal-new', 'user-1');

    expect(result).toEqual({ deleted: true, id: 'goal-new' });
    expect(db.state.goals.map((item) => item.id)).toEqual(['goal-old']);
    expect(db.state.goals[0]?.status).toBe('active');
    expect(db.state.plans.map((item) => item.id)).toEqual(['plan-old']);
    expect(db.state.plans[0]?.supersededAt).toBeNull();
    expect(db.state.sessions.map((item) => item.id)).toEqual(['session-old']);
  });

  it('excluir a Meta remove plano e Calibração em cascata sem recriação', async () => {
    const initial: DbState = {
      goals: [goal('goal-1', 'user-1'), goal('goal-2', 'user-2')],
      plans: [
        plan('plan-goal-1', 'user-1', 'goal-1', '2026-10-05T00:00:00.000Z'),
        plan('plan-goal-2', 'user-2', 'goal-2', '2026-10-05T00:00:00.000Z'),
      ],
      sessions: [
        session('session-goal-1', 'plan-goal-1'),
        session('session-goal-2', 'plan-goal-2'),
      ],
      reviews: [
        review('review-goal-1', 'user-1', 'plan-goal-1'),
        review('review-goal-2', 'user-2', 'plan-goal-2'),
      ],
      calibrations: [
        calibration('cal-goal-1', 'user-1', 'plan-goal-1'),
        calibration('cal-goal-2', 'user-2', 'plan-goal-2'),
      ],
    };
    const { db, service } = createService(initial);

    const result = await service.delete('goal-1', 'user-1');
    await new Promise((resolve) => setImmediate(resolve));

    expect(result).toEqual({ deleted: true, id: 'goal-1' });
    expect(db.state.plans.map((item) => item.id)).toEqual(['plan-goal-2']);
    expect(db.state.calibrations.map((item) => item.id)).toEqual([
      'cal-goal-2',
    ]);
    expect(
      db.state.calibrations.some((item) => item.planId === 'plan-goal-1'),
    ).toBe(false);
  });
});

function makeRecentForm(overrides: Partial<RecentForm> = {}): RecentForm {
  return {
    windowStart: '2026-08-30T03:00:00.000Z',
    windowEnd: '2026-09-20T03:00:00.000Z',
    weeks: 3,
    hasData: false,
    runs: 0,
    weeklyKm: 0,
    peakWeeklyKm: 0,
    runsPerWeek: 0,
    longestKm: 0,
    ...overrides,
  };
}

function makeProfile(overrides: Partial<AthleteProfile> = {}): AthleteProfile {
  return {
    level: 'beginner',
    hasData: false,
    recentWeeklyKm: 0,
    peakWeeklyKm: 0,
    typicalWeeklyKm: 0,
    longestRunKm: 0,
    runsPerWeek: 0,
    pattern: emptyTrainingPattern(),
    recentForm: makeRecentForm(),
    recentBestEfforts: [],
    recentLongest90dKm: 0,
    referenceLongestKm: 0,
    ...overrides,
  };
}

function goalSetup(profile: AthleteProfile, existingGoal?: Goal) {
  const goalRepository = {
    findOne: jest.fn(() => Promise.resolve(existingGoal ?? null)),
    create: jest.fn((data: Partial<Goal>) => ({
      ...data,
      id: 'goal-new',
    })),
    save: jest.fn((goal: Goal) => Promise.resolve(goal)),
  };
  const milestoneRepository = {
    create: jest.fn((data: Record<string, unknown>) => ({
      ...data,
    })),
    save: jest.fn((items: unknown[]) => Promise.resolve(items)),
  };
  const trainingPlansService = {
    regenerateFromGoal: jest.fn(() => Promise.resolve({ plans: [] })),
    startBenchmarkCycle: jest.fn(() => Promise.resolve(null)),
    generatePlanAfterBenchmark: jest.fn(() => Promise.resolve(null)),
    generateConservativePlanForMinor: jest.fn((goal: Goal) => {
      goal.status = 'active';
      goal.benchmarkBeforePlan = true;
      return Promise.resolve(goal);
    }),
    reschedulePendingBenchmark: jest.fn((goal: Goal, benchmarkDate: string) => {
      goal.benchmarkDate = benchmarkDate;
      return Promise.resolve(null);
    }),
    startBenchmarkRegeneration: jest.fn((goal: Goal, benchmarkDate: string) => {
      goal.status = 'pending_benchmark';
      goal.benchmarkDate = benchmarkDate;
      goal.benchmarkBeforePlan = true;
      return Promise.resolve(goal);
    }),
    retryBenchmarkCycle: jest.fn(() => Promise.resolve(null)),
    hasCompletedSessions: jest.fn(() => Promise.resolve(false)),
    deletePlansForGoal: jest.fn(),
  };
  const athleteProfileService = {
    build: jest.fn(() => Promise.resolve(profile)),
    getAge: jest.fn(() => Promise.resolve(30)),
  };
  const aiService = {
    generateGoalAssessment: jest.fn(() =>
      Promise.resolve({ summary: 'Resumo do coach em pt-BR.' }),
    ),
  };
  const service = new GoalsService(
    goalRepository as any,
    milestoneRepository as any,
    trainingPlansService as any,
    athleteProfileService as any,
    aiService as any,
  );
  return {
    service,
    goalRepository,
    milestoneRepository,
    trainingPlansService,
    athleteProfileService,
    aiService,
  };
}

const baseGoalDto = {
  title: 'Meia maratona',
  targetDistance: 21097,
  targetDate: '2027-12-20T12:00:00.000Z',
  discipline: 'Corrida de rua',
  benchmarkDate: '2027-01-10',
  runDays: ['Seg', 'Ter', 'Qui', 'Sex'],
  longRunDay: 'Sex',
  daysPerWeek: 4,
};

function expectInvalidBenchmarkDate(error: unknown) {
  expect((error as { getStatus: () => number }).getStatus()).toBe(400);
  const response = (
    error as { getResponse: () => { code: string; message: string } }
  ).getResponse();
  expect(response.code).toBe('INVALID_BENCHMARK_DATE');
  expect(response.message).toContain('teste de 3 km');
  expect(response.message).not.toContain('Sessão de benchmark');
}

describe('GoalsService.assess', () => {
  it('avalia sem gravar a Meta e devolve evidências e inconsistências', async () => {
    const { service, goalRepository, aiService, athleteProfileService } =
      goalSetup(
        makeProfile({
          level: 'novice',
          recentForm: makeRecentForm({
            hasData: true,
            runs: 9,
            runsPerWeek: 3,
          }),
        }),
      );

    const result = await service.assess('user-1', baseGoalDto);

    expect(goalRepository.create).not.toHaveBeenCalled();
    expect(goalRepository.save).not.toHaveBeenCalled();
    expect(athleteProfileService.build).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ id: 'preview', targetDistance: 21097 }),
      expect.any(Date),
      { recentOnly: true },
    );
    expect(aiService.generateGoalAssessment).toHaveBeenCalledTimes(1);
    expect(result.coachAvailable).toBe(true);
    expect(result.summary).toBe('Resumo do coach em pt-BR.');
    expect(result.evidence.level).toBe('novice');
    expect(typeof result.evidence.weeksToGoal).toBe('number');
    expect(Array.isArray(result.inconsistencies)).toBe(true);
  });

  it('devolve 404 ASSESSMENT_GOAL_NOT_FOUND para goalId ausente ou de outro atleta', async () => {
    const { service, goalRepository, aiService } = goalSetup(
      makeProfile(),
      undefined,
    );

    const error: unknown = await service
      .assess('user-1', { ...baseGoalDto, goalId: 'goal-other' })
      .catch((caught: unknown) => caught);

    expect((error as { getStatus: () => number }).getStatus()).toBe(404);
    expect(
      (error as { getResponse: () => { code: string } }).getResponse().code,
    ).toBe('ASSESSMENT_GOAL_NOT_FOUND');
    expect(goalRepository.findOne).toHaveBeenCalledWith({
      where: { id: 'goal-other', userId: 'user-1' },
      relations: ['milestones'],
    });
    expect(aiService.generateGoalAssessment).not.toHaveBeenCalled();
  });

  it('cai no resumo fixo quando o coach está indisponível mantendo as verificações', async () => {
    const profile = makeProfile({
      age: 30,
      level: 'novice',
      recentForm: makeRecentForm({ hasData: true, runsPerWeek: 2.4 }),
    });
    const { service, aiService } = goalSetup(profile);
    aiService.generateGoalAssessment.mockResolvedValueOnce(null);

    const result = await service.assess('user-1', {
      ...baseGoalDto,
      runDays: ['Seg', 'Ter', 'Qui', 'Sex'],
      longRunDay: 'Sex',
    });

    expect(result.coachAvailable).toBe(false);
    expect(result.summary).toBe(
      'Não consegui analisar sua Meta agora. Apliquei as verificações de segurança; o teste de 3 km será criado e o Plano será gerado depois que você concluir e enviar essa corrida.',
    );
    expect(result.summary).not.toContain('base conservadora');
    expect(
      result.inconsistencies.some((item) => item.code === 'TRAINING_DAYS'),
    ).toBe(true);
  });

  it('devolve a variante do fallback abaixo de 12 anos mantendo as verificações', async () => {
    const profile = makeProfile({
      age: 11,
      level: 'novice',
      recentForm: makeRecentForm({ hasData: true, runsPerWeek: 2.4 }),
    });
    const { service, aiService, athleteProfileService } = goalSetup(profile);
    aiService.generateGoalAssessment.mockResolvedValueOnce(null);

    const result = await service.assess('user-1', {
      ...baseGoalDto,
      runDays: ['Seg', 'Ter', 'Qui', 'Sex'],
      longRunDay: 'Sex',
    });

    expect(athleteProfileService.build).toHaveBeenCalledTimes(1);
    expect(result.coachAvailable).toBe(false);
    expect(result.summary).toBe(GOAL_ASSESSMENT_FALLBACK_SUMMARY_UNDER_12);
    expect(
      result.inconsistencies.some((item) => item.code === 'TRAINING_DAYS'),
    ).toBe(true);
  });

  it('usa o fallback padrão quando a idade não está disponível', async () => {
    const profile = makeProfile({
      level: 'novice',
      recentForm: makeRecentForm({ hasData: true, runsPerWeek: 2.4 }),
    });
    const { service, aiService } = goalSetup(profile);
    aiService.generateGoalAssessment.mockResolvedValueOnce(null);

    const result = await service.assess('user-1', baseGoalDto);

    expect(result.coachAvailable).toBe(false);
    expect(result.summary).toBe(GOAL_ASSESSMENT_FALLBACK_SUMMARY);
  });

  it('não altera as verificações nem as escolhas da Avaliação', async () => {
    const profile = makeProfile({
      age: 30,
      level: 'novice',
      recentForm: makeRecentForm({ hasData: true, runsPerWeek: 2.4 }),
    });
    const availableSetup = goalSetup(profile);
    const available = await availableSetup.service.assess(
      'user-1',
      baseGoalDto,
    );

    const unavailableSetup = goalSetup(profile);
    unavailableSetup.aiService.generateGoalAssessment.mockResolvedValueOnce(
      null,
    );
    const unavailable = await unavailableSetup.service.assess(
      'user-1',
      baseGoalDto,
    );

    expect(available.inconsistencies.map((item) => item.code)).toContain(
      'TRAINING_DAYS',
    );
    expect(unavailable.inconsistencies).toEqual(available.inconsistencies);
    expect(unavailable.evidence).toEqual(available.evidence);

    const keptSetup = goalSetup(profile);
    const kept = await keptSetup.service.create(
      {
        ...baseGoalDto,
        assessmentChoices: [{ code: 'TRAINING_DAYS', choice: 'keep' }],
      },
      'user-1',
    );
    expect(kept.daysPerWeek).toBe(4);

    const conservativeSetup = goalSetup(profile);
    const conservative = await conservativeSetup.service.create(
      baseGoalDto,
      'user-1',
    );
    expect(conservative.daysPerWeek).toBe(3);
  });
});

describe('GoalsService.create e update com Avaliação', () => {
  it('aplica o conservador por padrão, respeita keep e inicia o ciclo', async () => {
    const profile = makeProfile({
      level: 'novice',
      recentForm: makeRecentForm({
        hasData: true,
        runs: 9,
        runsPerWeek: 2.4,
      }),
      recentBestEfforts: [
        {
          distanceKm: 5,
          timeSeconds: 1500,
          paceSecondsPerKm: 300,
          source: 'laps',
          achievedAt: '2026-09-10T12:00:00.000Z',
        },
      ],
      recentLongest90dKm: 10,
      recentLongest90dRun: {
        distanceKm: 10,
        timeSeconds: 3300,
        achievedAt: '2026-09-10T12:00:00.000Z',
      },
    });
    const { service, goalRepository, trainingPlansService } =
      goalSetup(profile);

    const saved = await service.create(
      {
        ...baseGoalDto,
        longestRunDistance: 13000,
        longestRunTime: 4000,
        assessmentChoices: [{ code: 'TRAINING_DAYS', choice: 'keep' }],
      },
      'user-1',
    );

    expect(saved.threeKmTime).toBe(0);
    expect(saved.longestRunDistance).toBe(10000);
    expect(saved.longestRunTime).toBe(3300);
    expect(saved.daysPerWeek).toBe(4);
    expect(saved.runDays).toEqual(['Seg', 'Ter', 'Qui', 'Sex']);
    expect(trainingPlansService.startBenchmarkCycle).toHaveBeenCalledTimes(1);
    expect(trainingPlansService.regenerateFromGoal).not.toHaveBeenCalled();

    const { service: service2, trainingPlansService: plans2 } =
      goalSetup(profile);
    const kept = await service2.create(
      {
        ...baseGoalDto,
        longestRunDistance: 13000,
        longestRunTime: 4000,
        assessmentChoices: [{ code: 'LONGEST_RUN_DECLARED', choice: 'keep' }],
      },
      'user-1',
    );

    expect(kept.longestRunDistance).toBe(13000);
    expect(kept.longestRunTime).toBe(4000);
    expect(kept.threeKmTime).toBe(0);
    expect(kept.daysPerWeek).toBe(3);
    expect(kept.runDays).toEqual(['Seg', 'Ter', 'Sex']);
    expect(plans2.startBenchmarkCycle).toHaveBeenCalledTimes(1);
    expect(plans2.regenerateFromGoal).not.toHaveBeenCalled();
    expect(goalRepository.create).toHaveBeenCalledTimes(1);
  });

  it('rejeita assessmentChoices inválidas sem salvar nem regenerar', async () => {
    const { service, goalRepository, trainingPlansService } =
      goalSetup(makeProfile());

    for (const choices of [
      [{ code: 'UNKNOWN', choice: 'keep' }],
      [{ code: 'TRAINING_DAYS', choice: 'other' }],
    ]) {
      const error: unknown = await service
        .create({ ...baseGoalDto, assessmentChoices: choices }, 'user-1')
        .catch((caught: unknown) => caught);

      expect((error as { getStatus: () => number }).getStatus()).toBe(400);
      expect(
        (error as { getResponse: () => { code: string } }).getResponse().code,
      ).toBe('INVALID_ASSESSMENT_CHOICE');
    }

    expect(goalRepository.create).not.toHaveBeenCalled();
    expect(goalRepository.save).not.toHaveBeenCalled();
    expect(trainingPlansService.regenerateFromGoal).not.toHaveBeenCalled();
  });

  it('salva em pending_benchmark sem persistir a Avaliação', async () => {
    const { service, goalRepository, trainingPlansService, aiService } =
      goalSetup(makeProfile());

    const saved = await service.create(baseGoalDto, 'user-1');

    expect(saved.title).toBe('Meia maratona');
    expect(goalRepository.create).toHaveBeenCalledTimes(1);
    const created = goalRepository.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(created).not.toHaveProperty('assessmentChoices');
    expect(created).not.toHaveProperty('assessment');
    expect(created).not.toHaveProperty('goalId');
    expect(aiService.generateGoalAssessment).not.toHaveBeenCalled();
    expect(trainingPlansService.startBenchmarkCycle).toHaveBeenCalledTimes(1);
    expect(trainingPlansService.regenerateFromGoal).not.toHaveBeenCalled();
  });

  it('recusa benchmarkDate ausente, inválido, passado ou não anterior à data alvo sem criar Meta', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2027, 0, 10, 12, 0, 0));
    try {
      const targetDate = new Date(2027, 1, 20, 12, 0, 0).toISOString();
      const invalidDates = [
        undefined,
        '2027/01/15',
        '2027-02-30',
        '2027-01-09',
        '2027-02-20',
        '2027-02-21',
      ];
      for (const benchmarkDate of invalidDates) {
        const { service, goalRepository, trainingPlansService } =
          goalSetup(makeProfile());

        const error: unknown = await service
          .create(
            {
              ...baseGoalDto,
              targetDate,
              benchmarkDate,
            },
            'user-1',
          )
          .catch((caught: unknown) => caught);

        expectInvalidBenchmarkDate(error);
        expect(goalRepository.create).not.toHaveBeenCalled();
        expect(goalRepository.save).not.toHaveBeenCalled();
        expect(trainingPlansService.startBenchmarkCycle).not.toHaveBeenCalled();
        expect(trainingPlansService.regenerateFromGoal).not.toHaveBeenCalled();
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it('cria Meta sem threeKmTime e valida benchmarkDate na Avaliação', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2027, 0, 10, 12, 0, 0));
    try {
      const today = '2027-01-10';
      const { service, trainingPlansService } = goalSetup(makeProfile());

      const created = await service.create(
        {
          ...baseGoalDto,
          benchmarkDate: today,
        },
        'user-1',
      );
      expect(created.status).toBe('pending_benchmark');
      expect(trainingPlansService.startBenchmarkCycle).toHaveBeenCalledTimes(1);

      const assessment = await service.assess('user-1', {
        ...baseGoalDto,
        benchmarkDate: today,
      });
      expect(assessment.evidence.declaredBenchmark).toBeNull();
      expect(
        assessment.inconsistencies.some(
          (item) => item.code === 'BENCHMARK_INCONSISTENT',
        ),
      ).toBe(false);

      for (const benchmarkDate of [
        undefined,
        '2027/01/15',
        '2027-01-09',
        '2027-12-20',
      ]) {
        const { service: assessService } = goalSetup(makeProfile());
        const error: unknown = await assessService
          .assess('user-1', {
            ...baseGoalDto,
            benchmarkDate,
          })
          .catch((caught: unknown) => caught);
        expectInvalidBenchmarkDate(error);
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it('cria Meta validada em pending_benchmark e delega o plano pendente sem gerar Plano completo', async () => {
    const {
      service,
      goalRepository,
      milestoneRepository,
      trainingPlansService,
    } = goalSetup(makeProfile());

    const saved = await service.create(
      {
        ...baseGoalDto,
        benchmarkDate: '2027-01-10',
      },
      'user-1',
    );

    expect(saved.status).toBe('pending_benchmark');
    expect(saved.benchmarkBeforePlan).toBe(true);
    expect(saved.benchmarkDate).toBe('2027-01-10');
    expect(saved.threeKmTime).toBe(0);
    expect(goalRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'pending_benchmark',
        benchmarkBeforePlan: true,
        benchmarkDate: '2027-01-10',
      }),
    );
    expect(milestoneRepository.save).toHaveBeenCalledTimes(1);
    expect(trainingPlansService.startBenchmarkCycle).toHaveBeenCalledWith(
      saved,
      '2027-01-10',
    );
    expect(trainingPlansService.regenerateFromGoal).not.toHaveBeenCalled();
    expect(trainingPlansService.deletePlansForGoal).not.toHaveBeenCalled();
  });

  it('cria Meta abaixo de 12 anos sem exigir benchmarkDate e gera Plano conservador direto com benchmarkBeforePlan verdadeiro', async () => {
    const {
      service,
      goalRepository,
      trainingPlansService,
      athleteProfileService,
    } = goalSetup(makeProfile());
    athleteProfileService.getAge.mockResolvedValue(11);

    const saved = await service.create(
      {
        ...baseGoalDto,
        benchmarkDate: undefined,
      },
      'user-1',
    );

    expect(saved.status).toBe('active');
    expect(saved.benchmarkBeforePlan).toBe(true);
    expect(saved.benchmarkDate).toBeNull();
    expect(goalRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'active',
        benchmarkBeforePlan: true,
        benchmarkDate: null,
      }),
    );
    expect(
      trainingPlansService.generateConservativePlanForMinor,
    ).toHaveBeenCalledWith(expect.objectContaining({ id: 'goal-new' }));
    expect(trainingPlansService.startBenchmarkCycle).not.toHaveBeenCalled();
    expect(trainingPlansService.regenerateFromGoal).not.toHaveBeenCalled();
  });

  it('ignora benchmarkDate inválido na criação e na edição abaixo de 12 anos', async () => {
    const createdSetup = goalSetup(makeProfile());
    createdSetup.athleteProfileService.getAge.mockResolvedValue(11);

    const created = await createdSetup.service.create(
      {
        ...baseGoalDto,
        benchmarkDate: 'data-invalida',
      },
      'user-1',
    );

    expect(created.status).toBe('active');
    expect(created.benchmarkBeforePlan).toBe(true);
    expect(created.benchmarkDate).toBeNull();
    expect(
      createdSetup.trainingPlansService.generateConservativePlanForMinor,
    ).toHaveBeenCalledTimes(1);
    expect(
      createdSetup.trainingPlansService.startBenchmarkCycle,
    ).not.toHaveBeenCalled();

    const existing = {
      id: 'goal-1',
      userId: 'user-1',
      title: 'Meta',
      targetDistance: 10000,
      targetDate: '2027-02-20T12:00:00.000Z',
      discipline: 'Rua',
      currentProgress: 0,
      status: 'active',
      benchmarkDate: null,
      benchmarkBeforePlan: false,
      threeKmTime: 0,
      milestones: [],
    } as Goal;
    const updatedSetup = goalSetup(makeProfile(), existing);
    updatedSetup.athleteProfileService.getAge.mockResolvedValue(11);

    const updated = await updatedSetup.service.update('goal-1', 'user-1', {
      benchmarkDate: '2027-02-99',
      title: 'Meta menor',
    });

    expect(updated?.title).toBe('Meta menor');
    expect(updated?.status).toBe('active');
    expect(updated?.benchmarkBeforePlan).toBe(true);
    expect(updated?.benchmarkDate).toBeNull();
    expect(updatedSetup.goalRepository.save).toHaveBeenCalledTimes(1);
    expect(
      updatedSetup.trainingPlansService.generateConservativePlanForMinor,
    ).toHaveBeenCalledTimes(1);
    expect(
      updatedSetup.trainingPlansService.startBenchmarkRegeneration,
    ).not.toHaveBeenCalled();
    expect(
      updatedSetup.trainingPlansService.regenerateFromGoal,
    ).not.toHaveBeenCalled();
  });

  it('persiste plan_failed quando a geração conservadora abaixo de 12 anos falha e o retry regenera', async () => {
    const validId = '11111111-1111-4111-8111-111111111111';
    const setup = goalSetup(makeProfile());
    setup.athleteProfileService.getAge.mockResolvedValue(11);
    setup.trainingPlansService.generateConservativePlanForMinor.mockRejectedValueOnce(
      new Error('falha conservadora'),
    );
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    try {
      const saved = await setup.service.create(
        {
          ...baseGoalDto,
          benchmarkDate: undefined,
        },
        'user-1',
      );

      expect(saved.status).toBe('plan_failed');
      expect(setup.goalRepository.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'plan_failed' }),
      );

      saved.id = validId;
      setup.goalRepository.findOne.mockResolvedValue(saved);
      setup.trainingPlansService.generatePlanAfterBenchmark.mockImplementation(
        () => {
          saved.status = 'active';
          return Promise.resolve(saved);
        },
      );

      const retried = await setup.service.retry(validId, 'user-1');

      expect(
        setup.trainingPlansService.generatePlanAfterBenchmark,
      ).toHaveBeenCalledWith(validId, 'user-1');
      expect(retried?.status).toBe('active');
    } finally {
      consoleError.mockRestore();
    }
  });

  it('persiste benchmark_failed ao falhar o plano pendente sem perder a Meta', async () => {
    const { service, goalRepository, trainingPlansService } =
      goalSetup(makeProfile());
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    trainingPlansService.startBenchmarkCycle.mockRejectedValueOnce(
      new Error('falha ao gerar sessão'),
    );

    const saved = await service.create(
      {
        ...baseGoalDto,
        title: 'Meta preservada',
        benchmarkDate: '2027-01-10',
      },
      'user-1',
    );

    expect(saved.title).toBe('Meta preservada');
    expect(saved.status).toBe('benchmark_failed');
    expect(saved.benchmarkDate).toBe('2027-01-10');
    expect(saved.benchmarkBeforePlan).toBe(true);
    expect(goalRepository.save).toHaveBeenCalledTimes(2);
    expect(goalRepository.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: 'benchmark_failed',
        title: 'Meta preservada',
      }),
    );
    consoleError.mockRestore();
  });

  it('valida e persiste benchmarkDate no update da Meta', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2027, 0, 10, 12, 0, 0));
    try {
      const existing = {
        id: 'goal-1',
        userId: 'user-1',
        title: 'Meta',
        targetDistance: 10000,
        targetDate: '2027-02-20T12:00:00.000Z',
        discipline: 'Rua',
        currentProgress: 0,
        status: 'active',
        benchmarkDate: '2027-01-10',
        benchmarkBeforePlan: true,
        threeKmTime: 0,
        milestones: [],
      } as Goal;

      const updatedSetup = goalSetup(makeProfile(), existing);
      const updated = await updatedSetup.service.update('goal-1', 'user-1', {
        benchmarkDate: '2027-01-15',
      });
      expect(updated?.benchmarkDate).toBe('2027-01-15');
      expect(updatedSetup.goalRepository.save).toHaveBeenCalledTimes(1);

      const invalidSetup = goalSetup(makeProfile(), {
        ...existing,
        benchmarkDate: '2027-01-10',
      } as Goal);
      const error: unknown = await invalidSetup.service
        .update('goal-1', 'user-1', { benchmarkDate: '2027-01-09' })
        .catch((caught: unknown) => caught);
      expectInvalidBenchmarkDate(error);
      expect(invalidSetup.goalRepository.save).not.toHaveBeenCalled();
      expect(
        invalidSetup.trainingPlansService.regenerateFromGoal,
      ).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('edita Meta pending_benchmark mantendo a mesma sessão pendente e remarca o novo dia', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2027, 0, 10, 12, 0, 0));
    try {
      const existing = {
        id: 'goal-1',
        userId: 'user-1',
        title: 'Meta',
        targetDistance: 10000,
        targetDate: '2027-02-20T12:00:00.000Z',
        discipline: 'Rua',
        currentProgress: 0,
        status: 'pending_benchmark',
        benchmarkDate: '2027-01-10',
        benchmarkBeforePlan: true,
        threeKmTime: 0,
        milestones: [],
      } as Goal;
      const { service, trainingPlansService } = goalSetup(
        makeProfile(),
        existing,
      );

      const updated = await service.update('goal-1', 'user-1', {
        benchmarkDate: '2027-01-15',
        title: 'Meta remarcada',
      });

      expect(updated?.id).toBe('goal-1');
      expect(updated?.status).toBe('pending_benchmark');
      expect(updated?.benchmarkDate).toBe('2027-01-15');
      expect(updated?.title).toBe('Meta remarcada');
      expect(
        trainingPlansService.reschedulePendingBenchmark,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'goal-1',
          benchmarkDate: '2027-01-15',
          title: 'Meta remarcada',
        }),
        '2027-01-15',
      );
      expect(
        trainingPlansService.startBenchmarkRegeneration,
      ).not.toHaveBeenCalled();
      expect(trainingPlansService.regenerateFromGoal).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('mantém a sessão pendente quando a edição não muda benchmarkDate', async () => {
    const existing = {
      id: 'goal-1',
      userId: 'user-1',
      title: 'Meta',
      targetDistance: 10000,
      targetDate: '2027-02-20T12:00:00.000Z',
      discipline: 'Rua',
      currentProgress: 0,
      status: 'pending_benchmark',
      benchmarkDate: '2026-01-01',
      benchmarkBeforePlan: true,
      threeKmTime: 0,
      milestones: [],
    } as Goal;

    for (const payload of [
      { title: 'Sem dia' },
      { title: 'Mesmo dia', benchmarkDate: '2026-01-01' },
    ]) {
      const { service, goalRepository, trainingPlansService } = goalSetup(
        makeProfile(),
        { ...existing, milestones: [] } as Goal,
      );

      const updated = await service.update('goal-1', 'user-1', payload);

      expect(updated?.status).toBe('pending_benchmark');
      expect(updated?.benchmarkDate).toBe('2026-01-01');
      expect(updated?.title).toBe(payload.title);
      expect(goalRepository.save).toHaveBeenCalledTimes(1);
      expect(
        trainingPlansService.reschedulePendingBenchmark,
      ).not.toHaveBeenCalled();
      expect(
        trainingPlansService.startBenchmarkRegeneration,
      ).not.toHaveBeenCalled();
      expect(trainingPlansService.regenerateFromGoal).not.toHaveBeenCalled();
    }
  });

  it('recusa benchmarkDate inválido na edição de Meta pendente sem alterar a Meta', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2027, 0, 10, 12, 0, 0));
    try {
      for (const benchmarkDate of [
        '2027-01-09',
        '2027/01/15',
        '2027-02-30',
        '2027-02-20',
        '2027-02-21',
        '',
      ]) {
        const existing = {
          id: 'goal-1',
          userId: 'user-1',
          title: 'Meta',
          targetDistance: 10000,
          targetDate: '2027-02-20T12:00:00.000Z',
          discipline: 'Rua',
          currentProgress: 0,
          status: 'pending_benchmark',
          benchmarkDate: '2027-01-10',
          benchmarkBeforePlan: true,
          threeKmTime: 0,
          milestones: [],
        } as Goal;
        const { service, goalRepository, trainingPlansService } = goalSetup(
          makeProfile(),
          existing,
        );

        const error: unknown = await service
          .update('goal-1', 'user-1', { benchmarkDate, title: 'Não salvar' })
          .catch((caught: unknown) => caught);

        expectInvalidBenchmarkDate(error);
        expect(goalRepository.save).not.toHaveBeenCalled();
        expect(
          trainingPlansService.reschedulePendingBenchmark,
        ).not.toHaveBeenCalled();
        expect(existing.title).toBe('Meta');
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it('edita Meta active iniciando novo ciclo pendente e marca os planos da mesma Meta como superseded', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2027, 0, 10, 12, 0, 0));
    try {
      const existing = {
        id: 'goal-1',
        userId: 'user-1',
        title: 'Meta',
        targetDistance: 10000,
        targetDate: '2027-02-20T12:00:00.000Z',
        discipline: 'Rua',
        currentProgress: 0,
        status: 'active',
        benchmarkDate: null,
        benchmarkBeforePlan: false,
        threeKmTime: 1200,
        milestones: [],
      } as Goal;
      const { service, goalRepository, trainingPlansService } = goalSetup(
        makeProfile(),
        existing,
      );

      const updated = await service.update('goal-1', 'user-1', {
        benchmarkDate: '2027-01-15',
        title: 'Novo ciclo',
      });

      expect(updated?.status).toBe('pending_benchmark');
      expect(updated?.benchmarkDate).toBe('2027-01-15');
      expect(updated?.benchmarkBeforePlan).toBe(true);
      expect(goalRepository.save).toHaveBeenCalledTimes(1);
      expect(
        trainingPlansService.startBenchmarkRegeneration,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'goal-1',
          benchmarkDate: '2027-01-15',
          title: 'Novo ciclo',
        }),
        '2027-01-15',
      );
      expect(trainingPlansService.regenerateFromGoal).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('exige benchmarkDate válido ao editar Meta active sem iniciar ciclo', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2027, 0, 10, 12, 0, 0));
    try {
      for (const benchmarkDate of [
        undefined,
        '2027/01/15',
        '2027-02-30',
        '2027-01-09',
        '2027-02-20',
        '2027-02-21',
      ]) {
        const existing = {
          id: 'goal-1',
          userId: 'user-1',
          title: 'Meta',
          targetDistance: 10000,
          targetDate: '2027-02-20T12:00:00.000Z',
          discipline: 'Rua',
          currentProgress: 0,
          status: 'active',
          benchmarkDate: '2027-01-10',
          benchmarkBeforePlan: true,
          threeKmTime: 0,
          milestones: [],
        } as Goal;
        const { service, goalRepository, trainingPlansService } = goalSetup(
          makeProfile(),
          existing,
        );

        const error: unknown = await service
          .update('goal-1', 'user-1', { benchmarkDate, title: 'Não salvar' })
          .catch((caught: unknown) => caught);

        expectInvalidBenchmarkDate(error);
        expect(goalRepository.save).not.toHaveBeenCalled();
        expect(
          trainingPlansService.startBenchmarkRegeneration,
        ).not.toHaveBeenCalled();
        expect(trainingPlansService.regenerateFromGoal).not.toHaveBeenCalled();
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it('avalia e aplica daysPerWeek mesmo sem reenviar runDays no update', async () => {
    const existing = {
      id: 'goal-1',
      userId: 'user-1',
      title: 'Meta',
      targetDistance: 10000,
      targetDate: '2026-12-20T12:00:00.000Z',
      discipline: 'Rua',
      currentProgress: 0,
      status: 'pending_benchmark',
      benchmarkDate: '2026-12-18',
      runDays: ['Seg', 'Ter', 'Qui', 'Sex'],
      longRunDay: 'Sex',
      daysPerWeek: 4,
      threeKmTime: 1200,
      milestones: [],
    } as Goal;

    const keptSetup = goalSetup(makeProfile(), existing);
    const kept = await keptSetup.service.update('goal-1', 'user-1', {
      daysPerWeek: 5,
      assessmentChoices: [{ code: 'TRAINING_DAYS', choice: 'keep' }],
    });
    expect(kept?.daysPerWeek).toBe(5);
    expect(kept?.runDays).toEqual(['Seg', 'Ter', 'Qui', 'Sex']);
    expect(
      keptSetup.trainingPlansService.regenerateFromGoal,
    ).not.toHaveBeenCalled();
    expect(
      keptSetup.trainingPlansService.reschedulePendingBenchmark,
    ).not.toHaveBeenCalled();

    const conservativeSetup = goalSetup(makeProfile(), existing);
    const conservative = await conservativeSetup.service.update(
      'goal-1',
      'user-1',
      { daysPerWeek: 5 },
    );
    expect(conservative?.daysPerWeek).toBe(4);
    expect(conservative?.runDays).toEqual(['Seg', 'Ter', 'Qui', 'Sex']);
    expect(
      conservativeSetup.trainingPlansService.regenerateFromGoal,
    ).not.toHaveBeenCalled();
  });

  it('calcula semanas até a meta a partir da próxima segunda quando há sessão concluída', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 11, 26, 12, 0, 0));
    try {
      const existing = {
        id: 'goal-1',
        userId: 'user-1',
        title: 'Meta',
        targetDistance: 10000,
        targetDate: '2026-12-20T12:00:00.000Z',
        discipline: 'Rua',
        currentProgress: 0,
        status: 'active',
        benchmarkDate: '2027-01-10',
        benchmarkBeforePlan: true,
        threeKmTime: 1200,
        milestones: [],
      } as Goal;
      const targetDate = new Date(2027, 0, 25, 0, 0, 0).toISOString();
      const dto = { ...baseGoalDto, targetDate, goalId: 'goal-1' };

      const withCompleted = goalSetup(makeProfile(), existing);
      withCompleted.trainingPlansService.hasCompletedSessions.mockResolvedValue(
        true,
      );
      const completed = await withCompleted.service.assess('user-1', dto);
      expect(completed.evidence.weeksToGoal).toBe(4);

      const withoutCompleted = goalSetup(makeProfile(), existing);
      const openWeek = await withoutCompleted.service.assess('user-1', dto);
      expect(openWeek.evidence.weeksToGoal).toBe(5);
    } finally {
      jest.useRealTimers();
    }
  });

  it('update aplica escolhas conservadoras antes de salvar e iniciar novo ciclo', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2027, 0, 10, 12, 0, 0));
    try {
      const existing = {
        id: 'goal-1',
        userId: 'user-1',
        title: 'Meta',
        targetDistance: 10000,
        targetDate: '2027-12-20T12:00:00.000Z',
        discipline: 'Rua',
        currentProgress: 0,
        status: 'active',
        runDays: ['Seg', 'Ter', 'Qui', 'Sex'],
        longRunDay: 'Sex',
        daysPerWeek: 4,
        threeKmTime: 1200,
        milestones: [],
      } as Goal;
      const profile = makeProfile({
        level: 'novice',
        recentForm: makeRecentForm({
          hasData: true,
          runs: 9,
          runsPerWeek: 2.4,
        }),
      });
      const { service, goalRepository, trainingPlansService } = goalSetup(
        profile,
        existing,
      );

      const updated = await service.update('goal-1', 'user-1', {
        runDays: ['Seg', 'Ter', 'Qui', 'Sex'],
        longRunDay: 'Sex',
        benchmarkDate: '2027-01-15',
      });

      expect(updated?.runDays).toEqual(['Seg', 'Ter', 'Sex']);
      expect(updated?.daysPerWeek).toBe(3);
      expect(updated?.status).toBe('pending_benchmark');
      expect(updated?.benchmarkDate).toBe('2027-01-15');
      expect(goalRepository.save).toHaveBeenCalledTimes(1);
      expect(
        trainingPlansService.startBenchmarkRegeneration,
      ).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'goal-1', benchmarkDate: '2027-01-15' }),
        '2027-01-15',
      );
      expect(trainingPlansService.regenerateFromGoal).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('GoalsService.retry', () => {
  const validId = '11111111-1111-4111-8111-111111111111';

  function retryGoal(overrides: Partial<Goal> = {}): Goal {
    return {
      id: validId,
      userId: 'user-1',
      title: 'Meta',
      targetDistance: 10000,
      targetDate: '2027-12-20T12:00:00.000Z',
      discipline: 'Rua',
      currentProgress: 0,
      status: 'plan_failed',
      threeKmTime: 900,
      threeKmVerifiedAt: new Date('2026-09-15T12:00:00.000Z'),
      milestones: [],
      ...overrides,
    } as Goal;
  }

  it('retry em plan_failed refaz o Plano e devolve a Meta', async () => {
    const goal = retryGoal();
    const { service, trainingPlansService } = goalSetup(makeProfile(), goal);
    trainingPlansService.generatePlanAfterBenchmark.mockImplementation(() => {
      goal.status = 'active';
      return Promise.resolve(goal);
    });

    const result = await service.retry(validId, 'user-1');

    expect(
      trainingPlansService.generatePlanAfterBenchmark,
    ).toHaveBeenCalledWith(validId, 'user-1');
    expect(result?.id).toBe(validId);
    expect(result?.status).toBe('active');
  });

  it('mantém plan_failed e devolve a Meta quando a nova geração falha', async () => {
    const goal = retryGoal();
    const { service, trainingPlansService } = goalSetup(makeProfile(), goal);
    trainingPlansService.generatePlanAfterBenchmark.mockResolvedValue(goal);

    const result = await service.retry(validId, 'user-1');

    expect(
      trainingPlansService.generatePlanAfterBenchmark,
    ).toHaveBeenCalledWith(validId, 'user-1');
    expect(result?.status).toBe('plan_failed');
  });

  it('retry em benchmark_failed recria o plano pendente e devolve a Meta em pending_benchmark', async () => {
    const goal = retryGoal({
      status: 'benchmark_failed',
      benchmarkDate: '2027-01-10',
    });
    const { service, trainingPlansService } = goalSetup(makeProfile(), goal);
    trainingPlansService.retryBenchmarkCycle.mockImplementation(() => {
      goal.status = 'pending_benchmark';
      return Promise.resolve(goal);
    });

    const result = await service.retry(validId, 'user-1');

    expect(trainingPlansService.retryBenchmarkCycle).toHaveBeenCalledWith(
      validId,
      'user-1',
    );
    expect(
      trainingPlansService.generatePlanAfterBenchmark,
    ).not.toHaveBeenCalled();
    expect(result?.id).toBe(validId);
    expect(result?.status).toBe('pending_benchmark');
  });

  it('mantém benchmark_failed e devolve a Meta quando a nova tentativa de Sessão de benchmark falha', async () => {
    const goal = retryGoal({
      status: 'benchmark_failed',
      benchmarkDate: '2027-01-10',
    });
    const { service, trainingPlansService } = goalSetup(makeProfile(), goal);
    trainingPlansService.retryBenchmarkCycle.mockResolvedValue(goal);

    const result = await service.retry(validId, 'user-1');

    expect(trainingPlansService.retryBenchmarkCycle).toHaveBeenCalledWith(
      validId,
      'user-1',
    );
    expect(result?.status).toBe('benchmark_failed');
  });

  it('devolve 404 GOAL_NOT_FOUND para Meta inexistente, malformada ou de outro atleta', async () => {
    const missing = goalSetup(makeProfile());
    const malformed = goalSetup(makeProfile(), retryGoal());

    for (const [service, id] of [
      [missing.service, validId],
      [missing.service, 'nao-e-uuid'],
      [malformed.service, 'nao-e-uuid'],
    ] as const) {
      const error = await service
        .retry(id, 'user-1')
        .catch((caught: unknown) => caught);
      expect((error as { getStatus: () => number }).getStatus()).toBe(404);
      expect(
        (error as { getResponse: () => { code?: string } }).getResponse().code,
      ).toBe('GOAL_NOT_FOUND');
    }
    expect(
      missing.trainingPlansService.generatePlanAfterBenchmark,
    ).not.toHaveBeenCalled();

    const otherAthlete = goalSetup(makeProfile());
    otherAthlete.goalRepository.findOne.mockResolvedValue(null);
    const error = await otherAthlete.service
      .retry(validId, 'user-2')
      .catch((caught: unknown) => caught);
    expect((error as { getStatus: () => number }).getStatus()).toBe(404);
    expect(
      (error as { getResponse: () => { code?: string } }).getResponse().code,
    ).toBe('GOAL_NOT_FOUND');
    expect(
      otherAthlete.trainingPlansService.generatePlanAfterBenchmark,
    ).not.toHaveBeenCalled();
    expect(
      otherAthlete.trainingPlansService.retryBenchmarkCycle,
    ).not.toHaveBeenCalled();
  });

  it('recusa retry em estado sem retry com 400 GOAL_NOT_RETRYABLE', async () => {
    for (const status of [
      'pending_benchmark',
      'active',
      'completed',
      'superseded',
    ] as const) {
      const { service, trainingPlansService } = goalSetup(
        makeProfile(),
        retryGoal({ status }),
      );

      const error = await service
        .retry(validId, 'user-1')
        .catch((caught: unknown) => caught);

      expect((error as { getStatus: () => number }).getStatus()).toBe(400);
      expect(
        (error as { getResponse: () => { code?: string } }).getResponse().code,
      ).toBe('GOAL_NOT_RETRYABLE');
      expect(
        trainingPlansService.generatePlanAfterBenchmark,
      ).not.toHaveBeenCalled();
      expect(trainingPlansService.retryBenchmarkCycle).not.toHaveBeenCalled();
    }
  });
});
