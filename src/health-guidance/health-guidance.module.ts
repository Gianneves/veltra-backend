import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DiscomfortReport } from './entities/discomfort-report.entity';
import { HealthGuidanceService } from './health-guidance.service';

@Module({
  imports: [TypeOrmModule.forFeature([DiscomfortReport])],
  providers: [HealthGuidanceService],
  exports: [HealthGuidanceService],
})
export class HealthGuidanceModule {}
