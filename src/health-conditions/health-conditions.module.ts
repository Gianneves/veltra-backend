import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SessionModule } from 'src/auth/session.module';
import { User } from 'src/users/entities/user.entity';
import { HealthCondition } from './entities/health-condition.entity';
import { HealthConditionsController } from './health-conditions.controller';
import { HealthConditionsService } from './health-conditions.service';

@Module({
  imports: [TypeOrmModule.forFeature([HealthCondition, User]), SessionModule],
  controllers: [HealthConditionsController],
  providers: [HealthConditionsService],
  exports: [HealthConditionsService],
})
export class HealthConditionsModule {}
