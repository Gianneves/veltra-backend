import type { FindOperator } from 'typeorm';
import {
  findActiveGoal,
  findCurrentGoal,
  planBelongsToActiveGoal,
} from './active-plan';

describe('plano vigente', () => {
  it('resolve a meta corrente não superseded e devolve só quando está ativa', async () => {
    const activeGoal = { id: 'goal-active', status: 'active' };
    let captured: { where: { status: FindOperator<string> } } | undefined;
    const goalRepository = {
      findOne: jest.fn((query: { where: { status: FindOperator<string> } }) => {
        captured = query;
        return Promise.resolve(activeGoal);
      }),
    };

    const result = await findActiveGoal(goalRepository, 'user-1');

    expect(result).toBe(activeGoal);
    expect(goalRepository.findOne).toHaveBeenCalledWith({
      where: {
        userId: 'user-1',
        status: expect.any(Object) as FindOperator<string>,
      },
      order: { createdAt: 'DESC' },
    });
    expect(captured?.where.status.type).toBe('not');
    expect(captured?.where.status.value).toBe('superseded');
  });

  it('devolve null quando a meta corrente está em espera ou falha', async () => {
    for (const status of [
      'pending_benchmark',
      'benchmark_failed',
      'plan_failed',
      'superseded',
      'completed',
    ]) {
      const goalRepository = {
        findOne: jest.fn().mockResolvedValue({ id: 'goal-current', status }),
      };

      await expect(
        findActiveGoal(goalRepository, 'user-1'),
      ).resolves.toBeNull();
    }
  });

  it('findCurrentGoal expõe a meta corrente não superseded', async () => {
    const pendingGoal = { id: 'goal-pending', status: 'pending_benchmark' };
    const goalRepository = {
      findOne: jest.fn().mockResolvedValue(pendingGoal),
    };

    await expect(findCurrentGoal(goalRepository, 'user-1')).resolves.toBe(
      pendingGoal,
    );
  });

  it('considera do plano vigente só plano cujo goalId é o da meta ativa', () => {
    const activeGoal = { id: 'goal-active' };

    expect(planBelongsToActiveGoal({ goalId: 'goal-active' }, activeGoal)).toBe(
      true,
    );
    expect(planBelongsToActiveGoal({ goalId: 'goal-old' }, activeGoal)).toBe(
      false,
    );
    expect(planBelongsToActiveGoal({ goalId: null }, activeGoal)).toBe(false);
    expect(planBelongsToActiveGoal({ goalId: 'goal-active' }, null)).toBe(
      false,
    );
  });
});
