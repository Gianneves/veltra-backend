import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { And, In, LessThan, MoreThanOrEqual, Repository } from 'typeorm';
import { Activity } from 'src/activities/entities/activity.entity';
import { RUN_SPORTS } from 'src/activities/run-sports';
import { parseActivityInsight } from 'src/ai/ai.service';
import { Goal } from 'src/goals/entities/goal.entity';
import { Insight } from 'src/insights/entities/insight.entity';
import {
  findActiveGoal,
  planBelongsToActiveGoal,
} from 'src/training-plans/active-plan';
import { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import { User } from 'src/users/entities/user.entity';
import { WeeklyReview } from 'src/weekly-reviews/entities/weekly-review.entity';
import { resolveWeeklyReviewWindow } from 'src/weekly-reviews/weekly-review-context';
import {
  buildInsightVersion,
  buildWeeklyReviewVersion,
} from './coach-update-version';
import { CoachUpdateMark } from './entities/coach-update-mark.entity';

export const COACH_UPDATE_KINDS = ['weekly_review', 'insight'] as const;

export type CoachUpdateKind = (typeof COACH_UPDATE_KINDS)[number];

export interface CoachUpdateItem {
  kind: CoachUpdateKind;
  contentId: string;
}

export interface CoachUpdateSnapshot extends CoachUpdateItem {
  version: string;
}

export interface CoachUpdatesStatus {
  hasUnread: boolean;
}

@Injectable()
export class CoachUpdatesService {
  constructor(
    @InjectRepository(CoachUpdateMark)
    private readonly markRepository: Repository<CoachUpdateMark>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(Goal)
    private readonly goalRepository: Repository<Goal>,
    @InjectRepository(TrainingPlan)
    private readonly planRepository: Repository<TrainingPlan>,
    @InjectRepository(WeeklyReview)
    private readonly reviewRepository: Repository<WeeklyReview>,
    @InjectRepository(Activity)
    private readonly activityRepository: Repository<Activity>,
    @InjectRepository(Insight)
    private readonly insightRepository: Repository<Insight>,
  ) {}

  async getUpdates(
    userId: string,
    now = new Date(),
  ): Promise<CoachUpdatesStatus> {
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) return { hasUnread: false };

    const snapshots = await this.collectSnapshots(userId, now);

    if (!user.coachShortcutStartedAt) {
      await this.initializeBaseline(user, snapshots, now);
      return { hasUnread: false };
    }

    const marks = await this.markRepository.find({ where: { userId } });
    return { hasUnread: this.hasUnread(snapshots, marks) };
  }

  async markSeen(
    userId: string,
    items: CoachUpdateItem[],
    now = new Date(),
  ): Promise<CoachUpdatesStatus> {
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) return { hasUnread: false };

    const snapshots = await this.collectSnapshots(userId, now);
    const snapshotByKey = new Map(
      snapshots.map((snapshot) => [this.markKey(snapshot), snapshot]),
    );
    const selected = new Map<string, CoachUpdateSnapshot>();
    for (const item of items) {
      const snapshot = snapshotByKey.get(this.markKey(item));
      if (snapshot) selected.set(this.markKey(snapshot), snapshot);
    }

    const firstAccess = !user.coachShortcutStartedAt;
    if (firstAccess) {
      await this.initializeBaseline(user, snapshots, now);
    }

    if (selected.size > 0) {
      await this.upsertMarks(userId, [...selected.values()], now);
    }

    if (firstAccess) return { hasUnread: false };

    const marks = await this.markRepository.find({ where: { userId } });
    const versions = new Map(
      marks.map((mark) => [this.markKey(mark), mark.version]),
    );
    for (const snapshot of selected.values()) {
      versions.set(this.markKey(snapshot), snapshot.version);
    }

    return { hasUnread: this.hasUnread(snapshots, versions) };
  }

  private async collectSnapshots(
    userId: string,
    now: Date,
  ): Promise<CoachUpdateSnapshot[]> {
    return [
      ...(await this.collectWeeklyReviews(userId, now)),
      ...(await this.collectInsights(userId)),
    ];
  }

  private async collectWeeklyReviews(
    userId: string,
    now: Date,
  ): Promise<CoachUpdateSnapshot[]> {
    const activeGoal = await findActiveGoal(this.goalRepository, userId);
    if (!activeGoal) return [];

    const plans = await this.planRepository.find({
      where: { userId, goalId: activeGoal.id },
      relations: ['sessions'],
    });
    const eligiblePlans = plans.filter(
      (plan) =>
        plan.userId === userId && planBelongsToActiveGoal(plan, activeGoal),
    );
    if (eligiblePlans.length === 0) return [];

    const plansById = new Map(
      eligiblePlans.map((plan) => [plan.id, plan] as const),
    );
    const reviews = await this.reviewRepository.find({
      where: {
        userId,
        planId: In(eligiblePlans.map((plan) => plan.id)),
      },
    });

    const snapshots: CoachUpdateSnapshot[] = [];
    for (const review of reviews) {
      if (review.userId !== userId || !review.content) continue;
      const plan = plansById.get(review.planId);
      if (!plan) continue;
      const window = resolveWeeklyReviewWindow(review.weekStart);
      if (!window) continue;

      const activities = await this.activitiesFor(
        userId,
        window.weekStart,
        window.weekEnd,
      );
      snapshots.push({
        kind: 'weekly_review',
        contentId: review.id,
        version: buildWeeklyReviewVersion({
          review,
          sessions: plan.sessions ?? [],
          activities,
          weekStart: window.weekStart,
          weekEnd: window.weekEnd,
          now,
        }),
      });
    }

    return snapshots;
  }

  private async collectInsights(
    userId: string,
  ): Promise<CoachUpdateSnapshot[]> {
    const insights = await this.insightRepository.find({
      where: { status: 'completed', activity: { user: { id: userId } } },
      relations: ['activity'],
    });

    const snapshots: CoachUpdateSnapshot[] = [];
    for (const insight of insights) {
      if (insight.status !== 'completed' || !insight.activity) continue;
      if (!insight.content) continue;

      const parsed = parseActivityInsight(insight.content);
      if (!parsed) continue;

      snapshots.push({
        kind: 'insight',
        contentId: insight.id,
        version: buildInsightVersion(parsed),
      });
    }

    return snapshots;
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

  private async initializeBaseline(
    user: User,
    snapshots: CoachUpdateSnapshot[],
    now: Date,
  ): Promise<void> {
    await this.upsertMarks(user.id, snapshots, now);
    user.coachShortcutStartedAt = now;
    await this.userRepository.save(user);
  }

  private async upsertMarks(
    userId: string,
    snapshots: CoachUpdateSnapshot[],
    now: Date,
  ): Promise<void> {
    if (snapshots.length === 0) return;

    await this.markRepository.upsert(
      snapshots.map((snapshot) => ({
        userId,
        kind: snapshot.kind,
        contentId: snapshot.contentId,
        version: snapshot.version,
        updatedAt: now,
      })),
      ['userId', 'kind', 'contentId'],
    );
  }

  private hasUnread(
    snapshots: CoachUpdateSnapshot[],
    marks: CoachUpdateMark[] | Map<string, string>,
  ): boolean {
    const versions =
      marks instanceof Map
        ? marks
        : new Map(marks.map((mark) => [this.markKey(mark), mark.version]));
    return snapshots.some(
      (snapshot) => versions.get(this.markKey(snapshot)) !== snapshot.version,
    );
  }

  private markKey(item: CoachUpdateItem): string {
    return `${item.kind}:${item.contentId}`;
  }
}
