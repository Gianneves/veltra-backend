import { findActiveGoal, planBelongsToActiveGoal } from './active-plan';

describe('plano vigente', () => {
  it('resolve a meta ativa mais recente', async () => {
    const activeGoal = { id: 'goal-active' };
    const goalRepository = {
      findOne: jest.fn().mockResolvedValue(activeGoal),
    };

    const result = await findActiveGoal(goalRepository, 'user-1');

    expect(result).toBe(activeGoal);
    expect(goalRepository.findOne).toHaveBeenCalledWith({
      where: { userId: 'user-1', status: 'active' },
      order: { createdAt: 'DESC' },
    });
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
