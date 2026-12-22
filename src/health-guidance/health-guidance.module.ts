import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiModule } from 'src/ai/ai.module';
import { SessionModule } from 'src/auth/session.module';
import { CoachMessage } from 'src/coach/entities/coach-message.entity';
import { RedisModule } from 'src/redis/redis.module';
import { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import { TrainingPlansModule } from 'src/training-plans/training-plans.module';
import { DiscomfortReport } from './entities/discomfort-report.entity';
import { HealthGuidanceController } from './health-guidance.controller';
import { HealthGuidanceService } from './health-guidance.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([DiscomfortReport, CoachMessage, TrainingSession]),
    AiModule,
    TrainingPlansModule,
    SessionModule,
    RedisModule,
  ],
  controllers: [HealthGuidanceController],
  providers: [HealthGuidanceService],
  exports: [HealthGuidanceService],
})
export class HealthGuidanceModule {}
