import { Not, type Repository } from 'typeorm';
import type { Goal } from 'src/goals/entities/goal.entity';
import type { TrainingPlan } from './entities/training-plan.entity';

export function findCurrentGoal(
  goalRepository: Pick<Repository<Goal>, 'findOne'>,
  userId: string,
): Promise<Goal | null> {
  return goalRepository.findOne({
    where: { userId, status: Not('superseded') },
    order: { createdAt: 'DESC' },
  });
}

export async function findActiveGoal(
  goalRepository: Pick<Repository<Goal>, 'findOne'>,
  userId: string,
): Promise<Goal | null> {
  const current = await findCurrentGoal(goalRepository, userId);
  return current && current.status === 'active' ? current : null;
}

export function planBelongsToActiveGoal(
  plan: Pick<TrainingPlan, 'goalId'>,
  activeGoal: Pick<Goal, 'id'> | null,
): boolean {
  return !!activeGoal && plan.goalId === activeGoal.id;
}
