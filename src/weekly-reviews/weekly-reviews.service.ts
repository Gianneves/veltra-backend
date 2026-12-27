import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { And, In, LessThan, MoreThanOrEqual, Repository } from 'typeorm';
import { Activity } from 'src/activities/entities/activity.entity';
import {
  RECENT_ACTIVITY_LIMIT,
  RECENT_ACTIVITY_WINDOW_DAYS,
  buildRecentActivitySummary,
  type RecentActivitySummary,
} from 'src/activities/recent-activity-summary';
import { RUN_SPORTS } from 'src/activities/run-sports';
import { AchievementsService } from 'src/achievements/achievements.service';
import {
  AiService,
  MAX_COACH_PROPOSALS,
  type WeeklyReviewResult,
} from 'src/ai/ai.service';
import type { BodyMeasurementsSnapshot } from 'src/body-measurements/body-measurements-context';
import { BodyMeasurementsService } from 'src/body-measurements/body-measurements.service';
import {
  MALFORMED_PROPOSAL_MESSAGE,
  ProposalValidationService,
} from 'src/coach/proposal-validation.service';
import { Goal } from 'src/goals/entities/goal.entity';
import { planAgeAdjustment } from 'src/health/age-policy';
import { HealthAlertsService } from 'src/health/health-alerts.service';
import { RedisService } from 'src/redis/redis.service';
import type { StrengthWorkout } from 'src/strength-workouts/entities/strength-workout.entity';
import { StrengthWorkoutsService } from 'src/strength-workouts/strength-workouts.service';
import {
  findActiveGoal,
  planBelongsToActiveGoal,
} from 'src/training-plans/active-plan';
import {
  AthleteProfile,
  AthleteProfileService,
} from 'src/training-plans/athlete-profile.service';
import { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import {
  WeeklyReview,
  WeeklyReviewStatus,
} from './entities/weekly-review.entity';
import {
  buildWeeklyReviewContext,
  buildWeeklyReviewInputHash,
  buildWeeklyReviewLateActivities,
  buildWeeklyReviewMetrics,
  buildWeeklyReviewProposalKey,
  buildWeeklyReviewProposalTargets,
  localDateOnly,
  resolveWeeklyReviewAchievements,
  resolveWeeklyReviewAnchor,
  resolveWeeklyReviewWindow,
  type WeeklyReviewAchievement,
  type WeeklyReviewAnchor,
  type WeeklyReviewContent,
  type WeeklyReviewDecision,
  type WeeklyReviewHashWeek,
  type WeeklyReviewLateActivities,
  type WeeklyReviewMetrics,
  type WeeklyReviewProposal,
  type WeeklyReviewProposalTargets,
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
    proposals: WeeklyReviewProposal[];
    decisions: WeeklyReviewDecision[];
    lateActivities: WeeklyReviewLateActivities | null;
  } | null;
}

export interface WeeklyReviewLatestView {
  weekStart: string | null;
  review: WeeklyReviewView['review'];
  currentWeek: {
    weekStart: string;
    hasPlan: boolean;
    state: WeeklyReviewState;
  };
}

export const WEEKLY_REVIEW_LOCK_PREFIX = 'weekly-review:attempt:';
export const WEEKLY_REVIEW_LOCK_TTL_SECONDS = 60;
export const WEEKLY_REVIEW_STALE_MS = 60 * 1000;

interface WeeklyReviewGeneration {
  plan: TrainingPlan;
  userId: string;
  window: WeeklyReviewWindow;
  now: Date;
  finalize: boolean;
}

interface WeeklyReviewInput {
  goal: Goal | null;
  profile: AthleteProfile;
  achievements: WeeklyReviewAchievement[];
  nextWeeks: WeeklyReviewHashWeek[];
  recentActivitySummary: RecentActivitySummary;
  strengthWorkouts: StrengthWorkout[];
  bodyMeasurements: BodyMeasurementsSnapshot | null;
}

interface WeeklyReviewRead {
  review: WeeklyReview;
  plan: TrainingPlan;
  userId: string;
  window: WeeklyReviewWindow;
  now: Date;
  activities: Activity[];
  strengthWorkouts: StrengthWorkout[];
  created: boolean;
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
    private readonly proposalValidationService: ProposalValidationService,
    private readonly strengthWorkoutsService: StrengthWorkoutsService,
    private readonly bodyMeasurementsService: BodyMeasurementsService,
  ) {}

  async getForWeek(
    userId: string,
    rawWeekStart: string | undefined,
    now: Date = new Date(),
  ): Promise<WeeklyReviewView> {
    const { window, weekStart, plan, anchor } = await this.resolvePlan(
      userId,
      rawWeekStart,
    );

    if (!plan) {
      return {
        weekStart,
        state: 'no_plan',
        anchor,
        review: null,
      };
    }

    if (now < window.weekStart) {
      return {
        weekStart,
        state: 'not_started',
        anchor,
        review: null,
      };
    }

    let review = await this.findReview(plan.id, userId);
    let created = false;

    if (!review) {
      if (!this.isEligible(anchor, now, window.weekEnd)) {
        return {
          weekStart,
          state: 'waiting_anchor',
          anchor,
          review: null,
        };
      }

      const pending = await this.createPendingReview(userId, plan);
      review = pending.review;
      created = pending.created;
    }

    const activities = await this.activitiesFor(
      userId,
      window.weekStart,
      window.weekEnd,
    );
    const strengthWorkouts = await this.strengthWorkoutsFor(userId, window);

    await this.ensureGeneration({
      review,
      plan,
      userId,
      window,
      now,
      activities,
      strengthWorkouts,
      created,
    });

    return this.buildView(
      review,
      plan,
      window,
      anchor,
      activities,
      now,
      strengthWorkouts,
    );
  }

  async getLatest(
    userId: string,
    now: Date = new Date(),
  ): Promise<WeeklyReviewLatestView> {
    const current = await this.getForWeek(
      userId,
      startOfLocalWeek(now).toISOString(),
      now,
    );
    const currentWeek = {
      weekStart: current.weekStart,
      hasPlan: current.state !== 'no_plan',
      state: current.state,
    };

    if (current.review) {
      return {
        weekStart: current.review.weekStart,
        review: current.review,
        currentWeek,
      };
    }

    const latest = await this.findLatestReview(userId);
    if (!latest) {
      return { weekStart: null, review: null, currentWeek };
    }

    const view = await this.buildViewForReview(latest, userId, now);

    return {
      weekStart: latest.weekStart,
      review: view.review,
      currentWeek,
    };
  }

  async generateForWeek(
    userId: string,
    rawWeekStart: string | undefined,
    now: Date = new Date(),
  ): Promise<WeeklyReviewView> {
    const { window, weekStart, plan, anchor } = await this.resolvePlan(
      userId,
      rawWeekStart,
    );

    if (!plan) {
      throw new BadRequestException({
        code: 'NO_PLAN',
        message: 'Não há plano para a semana informada.',
      });
    }

    if (now < window.weekStart) {
      return {
        weekStart,
        state: 'not_started',
        anchor,
        review: null,
      };
    }

    const [activities, strengthWorkouts] = await Promise.all([
      this.activitiesFor(userId, window.weekStart, window.weekEnd),
      this.strengthWorkoutsFor(userId, window),
    ]);
    const finalize = now >= window.weekEnd;

    let review = await this.findReview(plan.id, userId);

    if (!review) {
      const pending = await this.createPendingReview(userId, plan);
      review = pending.review;

      if (pending.created) {
        this.scheduleGeneration({
          plan,
          userId,
          window,
          now,
          finalize,
        });
      } else {
        await this.requestGeneration({
          review,
          plan,
          userId,
          window,
          now,
          finalize,
        });
      }
    } else {
      await this.requestGeneration({
        review,
        plan,
        userId,
        window,
        now,
        finalize,
      });
    }

    return this.buildView(
      review,
      plan,
      window,
      anchor,
      activities,
      now,
      strengthWorkouts,
    );
  }

  async decideProposal(
    userId: string,
    reviewId: string,
    proposalKey: string,
    decision: 'applied' | 'rejected',
    reason?: string,
    now: Date = new Date(),
  ): Promise<WeeklyReviewView> {
    if (!isUuid(reviewId)) {
      throw new NotFoundException({
        code: 'REVIEW_NOT_FOUND',
        message: 'Balanço semanal não encontrado.',
      });
    }

    const athleteReason = reason?.trim();

    // Trava a linha e anexa a decisão dentro da transação: duas decisões
    // simultâneas em propostas diferentes não podem sobrescrever o histórico.
    const review = await this.reviewRepository.manager.transaction(
      async (manager) => {
        const repository = manager.getRepository(WeeklyReview);
        const locked = await repository.findOne({
          where: { id: reviewId, userId },
          lock: { mode: 'pessimistic_write' },
        });

        if (!locked) {
          throw new NotFoundException({
            code: 'REVIEW_NOT_FOUND',
            message: 'Balanço semanal não encontrado.',
          });
        }

        const decisions = locked.decisions ?? [];

        if (decisions.some((item) => item.proposalKey === proposalKey)) {
          throw new BadRequestException({
            code: 'PROPOSAL_DECIDED',
            message: 'Esta proposta já foi decidida. Atualize o balanço.',
          });
        }

        const proposal = (locked.proposals ?? []).find(
          (item) => item.key === proposalKey,
        );

        if (!proposal) {
          throw new BadRequestException({
            code: 'PROPOSAL_NOT_FOUND',
            message:
              'Esta proposta não está mais disponível. Atualize o balanço e tente de novo.',
          });
        }

        const entry: WeeklyReviewDecision = {
          proposalKey: proposal.key,
          sessionId: proposal.sessionId,
          planId: proposal.planId,
          weekStart: proposal.weekStart,
          changes: proposal.changes,
          decision,
          reason: {
            proposal: proposal.reason,
            ...(athleteReason ? { athlete: athleteReason } : {}),
          },
          decidedAt: now.toISOString(),
        };

        locked.decisions = [...decisions, entry];
        return repository.save(locked);
      },
    );

    return this.buildViewForReview(review, userId, now);
  }

  private async buildViewForReview(
    review: WeeklyReview,
    userId: string,
    now: Date,
  ): Promise<WeeklyReviewView> {
    const window = resolveWeeklyReviewWindow(review.weekStart);
    const plan = window
      ? await this.planRepository.findOne({
          where: { id: review.planId, userId },
          relations: ['sessions'],
          order: { sessions: { dayOrder: 'ASC' } },
        })
      : null;

    if (!window || !plan) {
      throw new NotFoundException({
        code: 'REVIEW_NOT_FOUND',
        message: 'Balanço semanal não encontrado.',
      });
    }

    const [activities, strengthWorkouts] = await Promise.all([
      this.activitiesFor(userId, window.weekStart, window.weekEnd),
      this.strengthWorkoutsFor(userId, window),
    ]);

    return this.buildView(
      review,
      plan,
      window,
      resolveWeeklyReviewAnchor(plan.sessions),
      activities,
      now,
      strengthWorkouts,
    );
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

  private async resolvePlan(
    userId: string,
    rawWeekStart: string | undefined,
  ): Promise<{
    window: WeeklyReviewWindow;
    weekStart: string;
    plan: TrainingPlan | null;
    anchor: WeeklyReviewAnchor;
  }> {
    const window = this.resolveWindow(rawWeekStart);
    const plan = await this.findPlan(userId, window);

    return {
      window,
      weekStart: window.weekStart.toISOString(),
      plan,
      anchor: resolveWeeklyReviewAnchor(plan?.sessions),
    };
  }

  private async findPlan(
    userId: string,
    window: WeeklyReviewWindow,
  ): Promise<TrainingPlan | null> {
    const activeGoal = await findActiveGoal(this.goalRepository, userId);
    if (!activeGoal) return null;

    const plan = await this.planRepository.findOne({
      where: {
        userId,
        weekStart: window.weekStart.toISOString(),
        goalId: activeGoal.id,
      },
      relations: ['sessions'],
      order: { sessions: { dayOrder: 'ASC' } },
    });

    return plan && planBelongsToActiveGoal(plan, activeGoal) ? plan : null;
  }

  private async findReview(
    planId: string,
    userId: string,
  ): Promise<WeeklyReview | null> {
    return this.reviewRepository.findOne({ where: { planId, userId } });
  }

  private async findLatestReview(userId: string): Promise<WeeklyReview | null> {
    const activeGoal = await findActiveGoal(this.goalRepository, userId);
    if (!activeGoal) return null;

    return this.reviewRepository.findOne({
      where: { userId, plan: { goalId: activeGoal.id } },
      order: { weekStart: 'DESC' },
    });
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

  private async isRetryAllowed(
    review: WeeklyReview,
    planId: string,
    now: Date,
  ): Promise<boolean> {
    if (!this.isStale(review, now)) return false;

    try {
      return (
        (await this.redis.get(`${WEEKLY_REVIEW_LOCK_PREFIX}${planId}`)) === null
      );
    } catch {
      return true;
    }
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

  private async ensureGeneration(input: WeeklyReviewRead): Promise<void> {
    const {
      review,
      plan,
      userId,
      window,
      now,
      activities,
      strengthWorkouts,
      created,
    } = input;
    const finalize = now >= window.weekEnd;

    if (created) {
      this.scheduleGeneration({
        plan,
        userId,
        window,
        now,
        finalize,
      });
      return;
    }

    if (review.status === 'pending') {
      if (this.isStale(review, now)) {
        this.scheduleGeneration({
          plan,
          userId,
          window,
          now,
          finalize,
        });
      }
      return;
    }

    if (review.status === 'failed') {
      if (await this.isRetryAllowed(review, plan.id, now)) {
        await this.markPending(review);
        this.scheduleGeneration({
          plan,
          userId,
          window,
          now,
          finalize,
        });
      }
      return;
    }

    if (review.status !== 'partial') return;

    const currentInput = await this.collectInput(
      userId,
      window,
      now,
      strengthWorkouts,
    );
    const hash = this.currentInputHash(plan, window, activities, currentInput);

    if (finalize || review.inputHash !== hash) {
      await this.markPending(review);
      this.scheduleGeneration({
        plan,
        userId,
        window,
        now,
        finalize,
      });
    }
  }

  private async requestGeneration(input: {
    review: WeeklyReview;
    plan: TrainingPlan;
    userId: string;
    window: WeeklyReviewWindow;
    now: Date;
    finalize: boolean;
  }): Promise<void> {
    const { review, plan, userId, window, now, finalize } = input;

    if (review.status === 'final' || review.status === 'pending') return;
    if (
      review.status === 'failed' &&
      !(await this.isRetryAllowed(review, plan.id, now))
    ) {
      return;
    }

    await this.markPending(review);
    this.scheduleGeneration({ plan, userId, window, now, finalize });
  }

  private async markPending(review: WeeklyReview): Promise<void> {
    review.status = 'pending';
    await this.reviewRepository.save(review);
  }

  private async collectInput(
    userId: string,
    window: WeeklyReviewWindow,
    now: Date = new Date(),
    strengthWorkouts?: StrengthWorkout[],
  ): Promise<WeeklyReviewInput> {
    const goal = await findActiveGoal(this.goalRepository, userId);
    const strengthWorkoutsPromise = strengthWorkouts
      ? Promise.resolve(strengthWorkouts)
      : this.strengthWorkoutsFor(userId, window);
    const [profile, achievementResult, nextWeeks, recentActivities, workouts] =
      await Promise.all([
        this.athleteProfileService.build(userId, goal ?? undefined),
        this.achievementsService.getAchievements(userId),
        this.nextWeeksFor(userId, window.weekStart, goal),
        this.recentActivitiesFor(userId, now),
        strengthWorkoutsPromise,
      ]);
    const [
      profile,
      achievementResult,
      nextWeeks,
      recentActivities,
      bodyMeasurements,
    ] = await Promise.all([
      this.athleteProfileService.build(userId, goal ?? undefined),
      this.achievementsService.getAchievements(userId),
      this.nextWeeksFor(userId, window.weekStart, goal),
      this.recentActivitiesFor(userId, now),
      this.bodyMeasurementsService.getSnapshot(userId),
    ]);
    const recentActivitySummary = buildRecentActivitySummary({
      activities: recentActivities,
      profile,
      now,
    });

    return {
      goal,
      profile,
      achievements: resolveWeeklyReviewAchievements(achievementResult, window),
      nextWeeks,
      recentActivitySummary,
      strengthWorkouts: workouts,
      bodyMeasurements,
    };
  }

  private strengthWorkoutsFor(
    userId: string,
    window: WeeklyReviewWindow,
  ): Promise<StrengthWorkout[]> {
    const weekEndInclusive = new Date(window.weekEnd.getTime());
    weekEndInclusive.setDate(weekEndInclusive.getDate() - 1);
    return this.strengthWorkoutsService.findInDateRange(
      userId,
      localDateOnly(window.weekStart),
      localDateOnly(weekEndInclusive),
    );
  }

  private recentActivitiesFor(userId: string, now: Date): Promise<Activity[]> {
    const since = new Date(now.getTime());
    since.setDate(since.getDate() - RECENT_ACTIVITY_WINDOW_DAYS);

    return this.activityRepository.find({
      where: {
        user: { id: userId },
        sport_type: In(RUN_SPORTS),
        start_date: MoreThanOrEqual(since),
      },
      order: { start_date: 'DESC' },
      take: RECENT_ACTIVITY_LIMIT,
    });
  }

  private async nextWeeksFor(
    userId: string,
    weekStart: Date,
    activeGoal: Goal | null,
  ): Promise<WeeklyReviewHashWeek[]> {
    if (!activeGoal) return [];

    const starts = [1, 2, 3].map((offset) => {
      const date = new Date(weekStart.getTime());
      date.setDate(date.getDate() + 7 * offset);
      return date.toISOString();
    });

    const plans = await this.planRepository.find({
      where: { userId, goalId: activeGoal.id, weekStart: In(starts) },
      relations: ['sessions'],
      order: { sessions: { dayOrder: 'ASC' } },
    });

    return plans
      .filter((plan) => planBelongsToActiveGoal(plan, activeGoal))
      .map((nextPlan) => ({
        weekStart: nextPlan.weekStart,
        sessions: nextPlan.sessions ?? [],
      }));
  }

  private currentInputHash(
    plan: TrainingPlan,
    window: WeeklyReviewWindow,
    activities: Activity[],
    input: WeeklyReviewInput,
  ): string {
    return buildWeeklyReviewInputHash({
      weekStart: window.weekStart,
      weekEnd: window.weekEnd,
      plan,
      sessions: plan.sessions ?? [],
      activities,
      goal: input.goal,
      profile: input.profile,
      achievements: input.achievements,
      recentActivitySummary: input.recentActivitySummary,
      bodyMeasurements: input.bodyMeasurements,
      nextWeeks: input.nextWeeks,
      strengthWorkouts: input.strengthWorkouts,
    });
  }

  private buildView(
    review: WeeklyReview,
    plan: TrainingPlan,
    window: WeeklyReviewWindow,
    anchor: WeeklyReviewAnchor,
    activities: Activity[],
    now: Date,
    strengthWorkouts: StrengthWorkout[],
  ): WeeklyReviewView {
    const metrics = buildWeeklyReviewMetrics({
      sessions: plan.sessions ?? [],
      activities,
      weekStart: window.weekStart,
      weekEnd: window.weekEnd,
      now,
      strengthWorkouts,
    });

    return {
      weekStart: window.weekStart.toISOString(),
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
        lateActivities: buildWeeklyReviewLateActivities(
          activities,
          review.includedActivityIds,
        ),
      },
    };
  }

  private scheduleGeneration(input: WeeklyReviewGeneration): void {
    this.generate(input).catch((err) =>
      console.error('Erro ao gerar balanço semanal:', (err as Error).message),
    );
  }

  private async generate(input: WeeklyReviewGeneration): Promise<void> {
    const { plan, userId, window, now, finalize } = input;

    if (!(await this.tryStartGeneration(plan.id))) return;

    try {
      const activities = await this.activitiesFor(
        userId,
        window.weekStart,
        window.weekEnd,
      );
      const [inputData, healthAlerts] = await Promise.all([
        this.collectInput(userId, window, now),
        this.healthAlertsService.getAlerts(userId).catch(() => []),
      ]);
      const strengthWorkouts = inputData.strengthWorkouts;
      const metrics = buildWeeklyReviewMetrics({
        sessions: plan.sessions ?? [],
        activities,
        weekStart: window.weekStart,
        weekEnd: window.weekEnd,
        now,
        strengthWorkouts,
      });
      const achievements = inputData.achievements;
      const age = inputData.profile.age ?? null;
      const planAdjustment = planAgeAdjustment(age ?? undefined);
      const proposalTargets = buildWeeklyReviewProposalTargets(
        inputData.nextWeeks,
        now,
      );

      const context = buildWeeklyReviewContext({
        weekStart: window.weekStart,
        weekEnd: window.weekEnd,
        now,
        plan,
        sessions: plan.sessions ?? [],
        activities,
        metrics,
        goal: inputData.goal,
        profile: inputData.profile,
        age,
        planAdjustment,
        healthAlerts,
        achievements,
        recentActivitySummary: inputData.recentActivitySummary,
        bodyMeasurements: inputData.bodyMeasurements,
        proposalTargets,
        strengthWorkouts,
      });

      const result = await this.aiService.generateWeeklyReview(context);

      const target = await this.findReview(plan.id, userId);
      if (!target || target.status === 'final') return;

      if (!result) {
        target.status = 'failed';
        await this.reviewRepository.save(target);
        return;
      }

      const snapshot = finalize
        ? await this.activitiesFor(userId, window.weekStart, window.weekEnd)
        : activities;

      target.status = finalize ? 'final' : 'partial';
      target.content = { ...result.content, achievements };
      target.proposals = await this.buildProposals(
        userId,
        result,
        proposalTargets,
        now,
      );
      target.generatedAt = now;
      target.inputHash = this.currentInputHash(
        plan,
        window,
        activities,
        inputData,
      );

      if (finalize) {
        target.finalizedAt = now;
        target.includedActivityIds = snapshot.map(
          (includedActivity) => includedActivity.id,
        );
      }

      await this.reviewRepository.save(target);
    } catch (err) {
      console.error('Falha ao gerar balanço semanal:', (err as Error).message);
      const target = await this.findReview(plan.id, userId).catch(() => null);
      if (!target || target.status === 'final') return;
      target.status = 'failed';
      await this.reviewRepository.save(target);
    }
  }

  private async buildProposals(
    userId: string,
    result: WeeklyReviewResult,
    targets: WeeklyReviewProposalTargets,
    generatedAt: Date,
  ): Promise<WeeklyReviewProposal[]> {
    if (result.malformedProposals) {
      console.warn(
        'Proposta malformada no balanço semanal:',
        MALFORMED_PROPOSAL_MESSAGE,
      );
      return [];
    }

    const { proposals, rejections } =
      await this.proposalValidationService.validateProposals(
        userId,
        result.proposals,
        targets.byNumber,
      );

    for (const rejection of rejections) {
      console.warn(
        `Proposta recusada no balanço semanal: ${rejection.code} — ${rejection.message}`,
      );
    }

    const persisted: WeeklyReviewProposal[] = [];

    for (const proposal of proposals) {
      if (persisted.length >= MAX_COACH_PROPOSALS) break;

      const target = targets.bySessionId.get(proposal.sessionId);
      if (!target) continue;

      persisted.push({
        key: buildWeeklyReviewProposalKey(
          proposal.sessionId,
          proposal.changes,
          generatedAt,
        ),
        sessionId: proposal.sessionId,
        planId: proposal.planId,
        weekStart: target.weekStart,
        before: proposal.before,
        changes: proposal.changes,
        reason: proposal.reason,
      });
    }

    return persisted;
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

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function startOfLocalWeek(now: Date): Date {
  const start = new Date(now.getTime());
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  start.setHours(0, 0, 0, 0);
  return start;
}
