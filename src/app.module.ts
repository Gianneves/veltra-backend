import { Module } from '@nestjs/common';
import { UsersModule } from './users/users.module';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule, type TypeOrmModuleOptions } from '@nestjs/typeorm';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { RedisModule } from './redis/redis.module';
import { AuthModule } from './auth/auth.module';
import { StravaModule } from './strava/strava.module';
import { ActivitiesModule } from './activities/activities.module';
import { InsightsModule } from './insights/insights.module';
import { AiModule } from './ai/ai.module';
import { GoalsModule } from './goals/goals.module';
import { TrainingPlansModule } from './training-plans/training-plans.module';
import { CoachModule } from './coach/coach.module';
import { CoachUpdatesModule } from './coach-updates/coach-updates.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { AchievementsModule } from './achievements/achievements.module';
import { StravaWebhookModule } from './strava-webhook/strava-webhook.module';
import { HealthModule } from './health/health.module';
import { HealthGuidanceModule } from './health-guidance/health-guidance.module';
import { WeeklyReviewsModule } from './weekly-reviews/weekly-reviews.module';
import { BodyMeasurementsModule } from './body-measurements/body-measurements.module';
import { TrainingVolumeModule } from './training-volume/training-volume.module';
import { ExerciseCatalogModule } from './exercise-catalog/exercise-catalog.module';
import { HealthConditionsModule } from './health-conditions/health-conditions.module';

@Module({
  imports: [
    ThrottlerModule.forRoot([
      {
        ttl: 6000,
        limit: 60,
        blockDuration: 5000,
      },
    ]),
    ConfigModule.forRoot({ isGlobal: true }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService): TypeOrmModuleOptions => ({
        type: configService.get<string>('DB_TYPE') as 'postgres',
        host: configService.get<string>('DB_HOST'),
        port: configService.get<number>('DB_PORT'),
        username: configService.get<string>('DB_USERNAME'),
        database: configService.get<string>('DB_DATABASE'),
        password: configService.get<string>('DB_PASSWORD'),
        autoLoadEntities: configService.get('DB_AUTOLOADENTITIES') === '1',
        synchronize: configService.get('DB_SYNCHRONIZE') === '1',
      }),
    }),
    UsersModule,
    RedisModule,
    AuthModule,
    StravaModule,
    ActivitiesModule,
    InsightsModule,
    AiModule,
    GoalsModule,
    TrainingPlansModule,
    CoachModule,
    HealthGuidanceModule,
    AnalyticsModule,
    AchievementsModule,
    StravaWebhookModule,
    HealthModule,
    WeeklyReviewsModule,
    CoachUpdatesModule,
    BodyMeasurementsModule,
    ExerciseCatalogModule,
    HealthConditionsModule,
  ],
  controllers: [],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
