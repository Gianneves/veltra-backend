import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SessionModule } from 'src/auth/session.module';
import { StrengthWorkout } from './entities/strength-workout.entity';
import { StrengthWorkoutExercise } from './entities/strength-workout-exercise.entity';
import { StrengthWorkoutsController } from './strength-workouts.controller';
import { StrengthWorkoutsService } from './strength-workouts.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([StrengthWorkout, StrengthWorkoutExercise]),
    SessionModule,
  ],
  controllers: [StrengthWorkoutsController],
  providers: [StrengthWorkoutsService],
  exports: [StrengthWorkoutsService],
})
export class StrengthWorkoutsModule {}
