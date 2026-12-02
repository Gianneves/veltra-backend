import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { And, In, LessThan, MoreThanOrEqual, Repository } from 'typeorm';
import { Activity } from 'src/activities/entities/activity.entity';
import { RUN_SPORTS } from 'src/activities/run-sports';
import { AchievementsService } from 'src/achievements/achievements.service';
import { AiService } from 'src/ai/ai.service';
import { Goal } from 'src/goals/entities/goal.entity';
import { planAgeAdjustment } from 'src/health/age-policy';
import { HealthAlertsService } from 'src/health/health-alerts.service';
import { RedisService } from 'src/redis/redis.service';
import { AthleteProfileService } from 'src/training-plans/athlete-profile.service';
import { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import {
  WeeklyReview,
  WeeklyReviewStatus,
} from './entities/weekly-review.entity';
import {
  buildWeeklyReviewContext,
  buildWeeklyReviewInputHash,
  buildWeeklyReviewMetrics,
  resolveWeeklyReviewAchievements,
  resolveWeeklyReviewAnchor,
  resolveWeeklyReviewWindow,
  type WeeklyReviewAnchor,
  type WeeklyReviewContent,
  type WeeklyReviewMetrics,
  type WeeklyReviewWindow,
} from './weekly-review-context';

export type WeeklyReviewState =
  | 'no_plan'
  | 'not_started'
  | 'waiting_anchor'
  | 'pending'
  | 'partial'
  | 'final'
  | 'failed';

export interface WeeklyReviewView {
  weekStart: string;
  state: WeeklyReviewState;
  anchor: WeeklyReviewAnchor;
  review: {
    id: string;
    weekStart: string;
    status: WeeklyReviewStatus;
    generatedAt: string | null;
    finalizedAt: string | null;
    content: WeeklyReviewContent | null;
    metrics: WeeklyReviewMetrics;
    proposals: unknown[];
    decisions: unknown[];
    lateActivities: null;
  } | null;
}

export const WEEKLY_REVIEW_LOCK_PREFIX = 'weekly-review:attempt:';
export const WEEKLY_REVIEW_LOCK_TTL_SECONDS = 60;
export const WEEKLY_REVIEW_STALE_MS = 60 * 1000;

interface WeeklyReviewGeneration {
  review: WeeklyReview;
  plan: TrainingPlan;
  userId: string;
  window: WeeklyReviewWindow;
  now: Date;
}

@Injectable()
export class WeeklyReviewsService {
  constructor(
    @InjectRepository(WeeklyReview)
    private readonly reviewRepository: Repository<WeeklyReview>,
    @InjectRepository(TrainingPlan)
    private readonly planRepository: Repository<TrainingPlan>,
    @InjectRepository(Activity)
    private readonly activityRepository: Repository<Activity>,
    @InjectRepository(Goal)
    private readonly goalRepository: Repository<Goal>,
    private readonly athleteProfileService: AthleteProfileService,
    private readonly aiService: AiService,
    private readonly achievementsService: AchievementsService,
    private readonly healthAlertsService: HealthAlertsService,
    private readonly redis: RedisService,
  ) {}

  async getForWeek(
    userId: string,
    rawWeekStart: string | undefined,
    now: Date = new Date(),
  ): Promise<WeeklyReviewView> {
    const window = this.resolveWindow(rawWeekStart);
    const weekStart = window.weekStart.toISOString();

    const plan = await this.planRepository.findOne({
      where: { userId, weekStart },
      relations: ['sessions'],
      order: { sessions: { dayOrder: 'ASC' } },
    });

    if (!plan) {
      return {
        weekStart,
        state: 'no_plan',
        anchor: { type: null, completed: false },
        review: null,
      };
    }

    const anchor = resolveWeeklyReviewAnchor(plan.sessions);

    if (now < window.weekStart) {
      return { weekStart, state: 'not_started', anchor, review: null };
    }

    let review = await this.findReview(plan.id, userId);
    let created = false;

    if (!review) {
      if (!this.isEligible(anchor, now, window.weekEnd)) {
        return { weekStart, state: 'waiting_anchor', anchor, review: null };
      }

      const pending = await this.createPendingReview(userId, plan);
      review = pending.review;
      created = pending.created;
    }

    if (review.status === 'pending' && (created || this.isStale(review, now))) {
      this.scheduleGeneration({ review, plan, userId, window, now });
    }

    const activities = await this.activitiesFor(
      userId,
      window.weekStart,
      window.weekEnd,
    );
    const metrics = buildWeeklyReviewMetrics({
      sessions: plan.sessions ?? [],
      activities,
      weekStart: window.weekStart,
      weekEnd: window.weekEnd,
      now,
    });

    return {
      weekStart,
      state: review.status,
      anchor,
      review: {
        id: review.id,
        weekStart: review.weekStart,
        status: review.status,
        generatedAt: review.generatedAt?.toISOString() ?? null,
        finalizedAt: review.finalizedAt?.toISOString() ?? null,
        content: review.content ?? null,
        metrics,
        proposals: review.proposals ?? [],
        decisions: review.decisions ?? [],
        lateActivities: null,
      },
    };
  }

  private resolveWindow(rawWeekStart: string | undefined): WeeklyReviewWindow {
    const window = resolveWeeklyReviewWindow(rawWeekStart ?? '');
    if (!window) {
      throw new BadRequestException({
        code: 'INVALID_WEEK',
        message:
          'weekStart deve ser a segunda-feira da semana, em YYYY-MM-DD ou ISO.',
      });
    }
    return window;
  }

  private async findReview(
    planId: string,
    userId: string,
  ): Promise<WeeklyReview | null> {
    return this.reviewRepository.findOne({ where: { planId, userId } });
  }

  private isEligible(
    anchor: WeeklyReviewAnchor,
    now: Date,
    weekEnd: Date,
  ): boolean {
    return anchor.completed || now >= weekEnd;
  }

  private isStale(review: WeeklyReview, now: Date): boolean {
    const updatedAt = review.updatedAt?.getTime();
    if (!updatedAt) return true;
    return now.getTime() - updatedAt >= WEEKLY_REVIEW_STALE_MS;
  }

  private async createPendingReview(
    userId: string,
    plan: TrainingPlan,
  ): Promise<{ review: WeeklyReview; created: boolean }> {
    const existing = await this.findReview(plan.id, userId);
    if (existing) return { review: existing, created: false };

    const review = this.reviewRepository.create({
      userId,
      planId: plan.id,
      weekStart: plan.weekStart,
      status: 'pending',
    });

    try {
      const saved = await this.reviewRepository.save(review);
      return { review: saved, created: true };
    } catch (err) {
      if (!this.isUniqueViolation(err)) throw err;

      const concurrent = await this.findReview(plan.id, userId);
      if (concurrent) return { review: concurrent, created: false };
      throw err;
    }
  }

  private isUniqueViolation(err: unknown): boolean {
    const record = err as {
      code?: string;
      driverError?: { code?: string };
    };
    return record?.code === '23505' || record?.driverError?.code === '23505';
  }

  private activitiesFor(
    userId: string,
    weekStart: Date,
    weekEnd: Date,
  ): Promise<Activity[]> {
    return this.activityRepository.find({
      where: {
        user: { id: userId },
        sport_type: In(RUN_SPORTS),
        start_date: And(MoreThanOrEqual(weekStart), LessThan(weekEnd)),
      },
      order: { start_date: 'ASC' },
    });
  }

  private scheduleGeneration(input: WeeklyReviewGeneration): void {
    this.generate(input).catch((err) =>
      console.error('Erro ao gerar balanço semanal:', (err as Error).message),
    );
  }

  private async generate(input: WeeklyReviewGeneration): Promise<void> {
    const { review, plan, userId, window, now } = input;

    if (!(await this.tryStartGeneration(plan.id))) return;

    try {
      const goal = await this.goalRepository.findOne({
        where: { userId, status: 'active' },
        order: { createdAt: 'DESC' },
      });
      const [profile, healthAlerts, achievementResult, activities] =
        await Promise.all([
          this.athleteProfileService.build(userId, goal ?? undefined),
          this.healthAlertsService.getAlerts(userId).catch(() => []),
          this.achievementsService.getAchievements(userId),
          this.activitiesFor(userId, window.weekStart, window.weekEnd),
        ]);

      const metrics = buildWeeklyReviewMetrics({
        sessions: plan.sessions ?? [],
        activities,
        weekStart: window.weekStart,
        weekEnd: window.weekEnd,
        now,
      });
      const achievements = resolveWeeklyReviewAchievements(
        achievementResult,
        window,
      );
      const age = profile.age ?? null;
      const planAdjustment = planAgeAdjustment(age ?? undefined);

      const context = buildWeeklyReviewContext({
        weekStart: window.weekStart,
        weekEnd: window.weekEnd,
        now,
        plan,
        sessions: plan.sessions ?? [],
        activities,
        metrics,
        goal,
        profile,
        age,
        planAdjustment,
        healthAlerts,
        achievements,
      });

      const content = await this.aiService.generateWeeklyReview(context);

      if (!content) {
        review.status = 'failed';
        await this.reviewRepository.save(review);
        return;
      }

      review.status = 'partial';
      review.content = { ...content, achievements };
      review.generatedAt = now;
      review.inputHash = buildWeeklyReviewInputHash({
        weekStart: window.weekStart,
        weekEnd: window.weekEnd,
        plan,
        sessions: plan.sessions ?? [],
        activities,
        goal,
        profile,
        achievements,
      });
      await this.reviewRepository.save(review);
    } catch (err) {
      console.error('Falha ao gerar balanço semanal:', (err as Error).message);
      review.status = 'failed';
      await this.reviewRepository.save(review);
    }
  }

  private async tryStartGeneration(planId: string): Promise<boolean> {
    try {
      return await this.redis.setNx(
        `${WEEKLY_REVIEW_LOCK_PREFIX}${planId}`,
        String(Date.now()),
        WEEKLY_REVIEW_LOCK_TTL_SECONDS,
      );
    } catch {
      return true;
    }
  }
}
