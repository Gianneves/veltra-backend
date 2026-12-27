import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CoachService } from './coach.service';
import { CoachController } from './coach.controller';
import { ProposalValidationService } from './proposal-validation.service';
import { CoachConversation } from './entities/coach-conversation.entity';
import { CoachMessage } from './entities/coach-message.entity';
import { Activity } from 'src/activities/entities/activity.entity';
import { Goal } from 'src/goals/entities/goal.entity';
import { AthleteProfileService } from 'src/training-plans/athlete-profile.service';
import { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import { User } from 'src/users/entities/user.entity';
import { AiModule } from 'src/ai/ai.module';
import { AuthModule } from 'src/auth/auth.module';
import { BodyMeasurementsModule } from 'src/body-measurements/body-measurements.module';
import { HealthModule } from 'src/health/health.module';
import { HealthGuidanceModule } from 'src/health-guidance/health-guidance.module';
import { StrengthWorkoutsModule } from 'src/strength-workouts/strength-workouts.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      CoachConversation,
      CoachMessage,
      Goal,
      TrainingPlan,
      TrainingSession,
      Activity,
      User,
    ]),
    AiModule,
    AuthModule,
    BodyMeasurementsModule,
    HealthModule,
    HealthGuidanceModule,
    StrengthWorkoutsModule,
  ],
  controllers: [CoachController],
  providers: [CoachService, ProposalValidationService, AthleteProfileService],
  exports: [CoachService, ProposalValidationService],
})
export class CoachModule {}
