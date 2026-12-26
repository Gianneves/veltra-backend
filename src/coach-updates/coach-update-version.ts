import { createHash } from 'crypto';
import type { Activity } from 'src/activities/entities/activity.entity';
import type { ActivityInsightContent } from 'src/ai/ai.service';
import type { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import type { WeeklyReview } from 'src/weekly-reviews/entities/weekly-review.entity';
import {
  buildWeeklyReviewLateActivities,
  buildWeeklyReviewMetrics,
  canonicalize,
} from 'src/weekly-reviews/weekly-review-context';

export interface WeeklyReviewVersionInput {
  review: Pick<
    WeeklyReview,
    'status' | 'content' | 'proposals' | 'includedActivityIds'
  >;
  sessions: TrainingSession[];
  activities: Activity[];
  weekStart: Date;
  weekEnd: Date;
  now: Date;
}

function sha256Canonical(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(value)))
    .digest('hex');
}

export function buildWeeklyReviewVersion(
  input: WeeklyReviewVersionInput,
): string {
  const metrics = buildWeeklyReviewMetrics({
    sessions: input.sessions,
    activities: input.activities,
    weekStart: input.weekStart,
    weekEnd: input.weekEnd,
    now: input.now,
  });
  const lateActivities = buildWeeklyReviewLateActivities(
    input.activities,
    input.review.includedActivityIds,
  );

  return sha256Canonical({
    final: input.review.status === 'final',
    content: input.review.content ?? null,
    metrics,
    proposals: input.review.proposals ?? [],
    lateActivities,
  });
}

export function buildInsightVersion(content: ActivityInsightContent): string {
  return sha256Canonical(content);
}
