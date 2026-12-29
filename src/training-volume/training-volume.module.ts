import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Activity } from 'src/activities/entities/activity.entity';
import { SessionModule } from 'src/auth/session.module';
import { Goal } from 'src/goals/entities/goal.entity';
import { StrengthWorkoutExercise } from 'src/strength-workouts/entities/strength-workout-exercise.entity';
import { StrengthWorkout } from 'src/strength-workouts/entities/strength-workout.entity';
import { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import { User } from 'src/users/entities/user.entity';
import { WeeklyCheckIn } from './entities/weekly-check-in.entity';
import { TrainingVolumeController } from './training-volume.controller';
import { TrainingVolumeService } from './training-volume.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      WeeklyCheckIn,
      Goal,
      TrainingPlan,
      TrainingSession,
      Activity,
      StrengthWorkout,
      StrengthWorkoutExercise,
      User,
    ]),
    SessionModule,
  ],
  controllers: [TrainingVolumeController],
  providers: [TrainingVolumeService],
  exports: [TrainingVolumeService],
})
export class TrainingVolumeModule {}
