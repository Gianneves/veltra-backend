import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SessionModule } from 'src/auth/session.module';
import { ExerciseCatalogItem } from './entities/exercise-catalog-item.entity';
import { ExerciseCatalogController } from './exercise-catalog.controller';
import { ExerciseCatalogService } from './exercise-catalog.service';

@Module({
  imports: [TypeOrmModule.forFeature([ExerciseCatalogItem]), SessionModule],
  controllers: [ExerciseCatalogController],
  providers: [ExerciseCatalogService],
  exports: [ExerciseCatalogService],
})
export class ExerciseCatalogModule {}
