import { GoalsService } from './goals.service';
import { Goal } from './entities/goal.entity';
import { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import { WeeklyReview } from 'src/weekly-reviews/entities/weekly-review.entity';
import { TrainingPlansService } from 'src/training-plans/training-plans.service';

interface DbState {
  goals: Goal[];
  plans: TrainingPlan[];
  sessions: TrainingSession[];
  reviews: WeeklyReview[];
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
  );
  const service = new GoalsService(
    db.goalRepository as any,
    {} as any,
    trainingPlansService,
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
  });

  it('devolve 404 para meta de outro atleta ou inexistente sem remover dados', async () => {
    const initial: DbState = {
      goals: [goal('goal-1', 'user-1')],
      plans: [
        plan('plan-goal-1', 'user-1', 'goal-1', '2026-10-05T00:00:00.000Z'),
      ],
      sessions: [session('session-goal-1', 'plan-goal-1')],
      reviews: [review('review-goal-1', 'user-1', 'plan-goal-1')],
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
});
