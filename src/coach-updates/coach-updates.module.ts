import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Activity } from 'src/activities/entities/activity.entity';
import { SessionModule } from 'src/auth/session.module';
import { Goal } from 'src/goals/entities/goal.entity';
import { Insight } from 'src/insights/entities/insight.entity';
import { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import { User } from 'src/users/entities/user.entity';
import { WeeklyReview } from 'src/weekly-reviews/entities/weekly-review.entity';
import { CoachUpdatesController } from './coach-updates.controller';
import { CoachUpdatesService } from './coach-updates.service';
import { CoachUpdateMark } from './entities/coach-update-mark.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      CoachUpdateMark,
      User,
      WeeklyReview,
      TrainingPlan,
      Activity,
      Goal,
      Insight,
    ]),
    SessionModule,
  ],
  controllers: [CoachUpdatesController],
  providers: [CoachUpdatesService],
})
export class CoachUpdatesModule {}
