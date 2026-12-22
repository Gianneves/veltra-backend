import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiModule } from 'src/ai/ai.module';
import { DiscomfortReport } from './entities/discomfort-report.entity';
import { HealthGuidanceService } from './health-guidance.service';

@Module({
  imports: [TypeOrmModule.forFeature([DiscomfortReport]), AiModule],
  providers: [HealthGuidanceService],
  exports: [HealthGuidanceService],
})
export class HealthGuidanceModule {}
