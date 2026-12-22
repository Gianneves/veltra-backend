import type { Repository } from 'typeorm';
import type { Goal } from 'src/goals/entities/goal.entity';
import type { TrainingPlan } from './entities/training-plan.entity';

export function findActiveGoal(
  goalRepository: Pick<Repository<Goal>, 'findOne'>,
  userId: string,
): Promise<Goal | null> {
  return goalRepository.findOne({
    where: { userId, status: 'active' },
    order: { createdAt: 'DESC' },
  });
}

export function planBelongsToActiveGoal(
  plan: Pick<TrainingPlan, 'goalId'>,
  activeGoal: Pick<Goal, 'id'> | null,
): boolean {
  return !!activeGoal && plan.goalId === activeGoal.id;
}
