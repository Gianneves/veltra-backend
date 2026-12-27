import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Activity } from 'src/activities/entities/activity.entity';
import { AchievementsModule } from 'src/achievements/achievements.module';
import { AiModule } from 'src/ai/ai.module';
import { SessionModule } from 'src/auth/session.module';
import { BodyMeasurementsModule } from 'src/body-measurements/body-measurements.module';
import { CoachModule } from 'src/coach/coach.module';
import { Goal } from 'src/goals/entities/goal.entity';
import { HealthModule } from 'src/health/health.module';
import { StrengthWorkoutsModule } from 'src/strength-workouts/strength-workouts.module';
import { AthleteProfileService } from 'src/training-plans/athlete-profile.service';
import { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import { User } from 'src/users/entities/user.entity';
import { WeeklyReview } from './entities/weekly-review.entity';
import { WeeklyReviewsController } from './weekly-reviews.controller';
import { WeeklyReviewsService } from './weekly-reviews.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      WeeklyReview,
      TrainingPlan,
      TrainingSession,
      Activity,
      Goal,
      User,
    ]),
    AiModule,
    HealthModule,
    AchievementsModule,
    SessionModule,
    BodyMeasurementsModule,
    CoachModule,
    StrengthWorkoutsModule,
  ],
  controllers: [WeeklyReviewsController],
  providers: [WeeklyReviewsService, AthleteProfileService],
})
export class WeeklyReviewsModule {}
