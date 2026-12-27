import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SessionModule } from 'src/auth/session.module';
import { User } from 'src/users/entities/user.entity';
import { BodyMeasurementsController } from './body-measurements.controller';
import { BodyMeasurementsService } from './body-measurements.service';
import { BodyMeasurement } from './entities/body-measurement.entity';

@Module({
  imports: [TypeOrmModule.forFeature([BodyMeasurement, User]), SessionModule],
  controllers: [BodyMeasurementsController],
  providers: [BodyMeasurementsService],
  exports: [BodyMeasurementsService],
})
export class BodyMeasurementsModule {}
