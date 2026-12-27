import {
  BadRequestException,
  Inject,
  Injectable,
  forwardRef,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Activity } from 'src/activities/entities/activity.entity';
import { Goal } from 'src/goals/entities/goal.entity';
import { AiService } from 'src/ai/ai.service';
import { TrainingPlan } from './entities/training-plan.entity';
import { TrainingSession } from './entities/training-session.entity';
import { TrainingPlansService } from './training-plans.service';
import { VolumeAdjustmentService } from './volume-adjustment.service';
import { clearSessionMatchState } from './training-session-state';
import {
  BENCHMARK_RETRY_NOTE,
  extractBenchmarkThreeKm,
} from './recent-evidence';
import {
  ActivityFeatures,
  ActivityShape,
  buildActivityFeatures,
  normalizeText,
  repPatternsFromText,
  repSizesFromText,
} from './activity-features';

export type { ActivityFeatures, ActivityShape };

export interface MatchCandidate {
  session: TrainingSession;
  score: number;
  reasons: string[];
}

export interface MatchResult {
  matched: boolean;
  sessionId?: string;
  method?: 'auto' | 'ai' | 'manual';
  score?: number;
  reason?: string;
}

const AUTO_MATCH_SCORE = 0.6;
const AUTO_MATCH_SHAPE_SCORE = 0.55;
const AUTO_MATCH_MARGIN = 0.08;
const AI_MATCH_SCORE = 0.4;
const MAX_DAY_DISTANCE = 2;

const SHAPE_COMPAT: Record<string, Record<ActivityShape, number>> = {
  interval: { interval: 1, long: 0.15, steady: 0.35 },
  fartlek: { interval: 1, long: 0.2, steady: 0.45 },
  tempo: { interval: 0.25, long: 0.35, steady: 0.9 },
  long_run: { interval: 0.15, long: 1, steady: 0.5 },
  race: { interval: 0.2, long: 1, steady: 0.6 },
  recovery: { interval: 0.1, long: 0.5, steady: 0.95 },
  easy: { interval: 0.1, long: 0.5, steady: 0.95 },
  benchmark: { interval: 0.9, long: 0.4, steady: 0.9 },
};

const MISMATCH_CAP = 0.35;

const REST_SESSION_MESSAGE =
  'Sessão de descanso não recebe atividade. Escolha um treino da semana para vincular a corrida. Nada foi alterado.';
const ACTIVITY_BEFORE_BENCHMARK_MESSAGE =
  'Esta atividade é anterior à criação da Sessão de benchmark. Escolha uma corrida feita depois que a sessão foi gerada.';

@Injectable()
export class ActivityMatcherService {
  constructor(
    @InjectRepository(TrainingPlan)
    private readonly planRepository: Repository<TrainingPlan>,
    @InjectRepository(TrainingSession)
    private readonly sessionRepository: Repository<TrainingSession>,
    @InjectRepository(Activity)
    private readonly activityRepository: Repository<Activity>,
    @InjectRepository(Goal)
    private readonly goalRepository: Repository<Goal>,
    private readonly aiService: AiService,
    private readonly volumeAdjustment: VolumeAdjustmentService,
    @Inject(forwardRef(() => TrainingPlansService))
    private readonly trainingPlans: TrainingPlansService,
  ) {}

  buildFeatures(activity: Activity): ActivityFeatures {
    return buildActivityFeatures(activity);
  }

  scoreSession(
    session: TrainingSession,
    features: ActivityFeatures,
    sessionDate: Date,
  ): MatchCandidate {
    const reasons: string[] = [];

    const dayScore = this.dayScore(features.localDate, sessionDate);
    if (dayScore > 0) reasons.push(`dia ${dayScore.toFixed(2)}`);

    const plannedKm = session.plannedDistance / 1000;
    const maxKm = Math.max(features.distanceKm, plannedKm, 0.1);
    const distanceScore = this.clamp01(
      1 - Math.abs(features.distanceKm - plannedKm) / maxKm,
    );
    reasons.push(`dist ${distanceScore.toFixed(2)}`);

    const plannedPace = session.plannedPace > 0 ? session.plannedPace : 0;
    const paceScore =
      plannedPace > 0
        ? this.clamp01(1 - Math.abs(features.pace - plannedPace) / plannedPace)
        : 0.5;
    reasons.push(`pace ${paceScore.toFixed(2)}`);
    const shapeScore = SHAPE_COMPAT[session.type]?.[features.shape] ?? 0.5;
    reasons.push(`forma ${shapeScore.toFixed(2)}`);

    const nameScore = this.nameSimilarity(features.name, session);
    reasons.push(`nome ${nameScore.toFixed(2)}`);

    let score =
      0.25 * dayScore +
      0.2 * distanceScore +
      0.1 * paceScore +
      0.3 * shapeScore +
      0.15 * nameScore;

    const strongShape = shapeScore >= 0.85;
    const structureMatch = this.structureMatches(features.repSizes, session);

    if (!strongShape && !structureMatch) {
      score = Math.min(score, MISMATCH_CAP);
      reasons.push('sem formato equivalente');
    }

    if (distanceScore < 0.45 && !structureMatch) {
      score = Math.min(score, MISMATCH_CAP);
      reasons.push('distância incompatível');
    }

    const diffDays = Math.abs(this.dayDiff(features.localDate, sessionDate));
    if (diffDays >= 2 && !structureMatch && nameScore < 0.5) {
      score = Math.min(score, MISMATCH_CAP);
      reasons.push('dia distante');
    }

    return { session, score, reasons };
  }

  private structureMatches(
    activityRepSizes: string[],
    session: TrainingSession,
  ): boolean {
    if (activityRepSizes.length === 0) return false;

    const sessionRepSizes = repSizesFromText(
      `${session.notes ?? ''} ${session.type}`,
    );

    return activityRepSizes.some((size) => sessionRepSizes.includes(size));
  }

  async matchActivity(
    userId: string,
    activity: Activity,
  ): Promise<MatchResult> {
    if (await this.isManuallyLinked(activity.id)) {
      return { matched: false, reason: 'vínculo manual' };
    }

    await this.unlinkSessionsForActivity(activity.id, userId);

    const features = this.buildFeatures(activity);
    const plans = await this.loadWeekPlans(userId, features.localDate);

    if (plans.length === 0) {
      return { matched: false, reason: 'sem plano na semana' };
    }

    const candidates: MatchCandidate[] = [];
    const alreadyLinked = new Set(
      plans
        .flatMap((plan) => plan.sessions ?? [])
        .filter((session) => !!session.activityId)
        .map((session) => session.id),
    );

    for (const plan of plans) {
      if (this.isActivityBeforeBenchmarkPlan(activity, plan)) continue;

      for (const session of plan.sessions ?? []) {
        if (session.type === 'rest') continue;
        if (alreadyLinked.has(session.id)) continue;

        const sessionDate = this.sessionDate(plan, session);
        if (
          Math.abs(this.dayDiff(features.localDate, sessionDate)) >
          MAX_DAY_DISTANCE
        ) {
          continue;
        }

        candidates.push(this.scoreSession(session, features, sessionDate));
      }
    }

    if (candidates.length === 0) {
      return { matched: false, reason: 'nenhum candidato' };
    }

    candidates.sort((a, b) => b.score - a.score);
    const [best, second] = candidates;

    const margin = best.score - (second?.score ?? 0);
    const bestShapeCompat =
      SHAPE_COMPAT[best.session.type]?.[features.shape] ?? 0;
    const autoThreshold =
      bestShapeCompat >= 0.9 ? AUTO_MATCH_SHAPE_SCORE : AUTO_MATCH_SCORE;

    if (best.score >= autoThreshold && margin >= AUTO_MATCH_MARGIN) {
      await this.linkSession(
        activity,
        best.session,
        'auto',
        best.score,
        userId,
      );
      return {
        matched: true,
        sessionId: best.session.id,
        method: 'auto',
        score: best.score,
      };
    }

    if (best.score >= AI_MATCH_SCORE) {
      const aiPick = await this.pickWithAi(
        activity,
        features,
        candidates.slice(0, 3),
      );
      if (aiPick) {
        const candidate = candidates.find(
          (item) => item.session.id === aiPick.sessionId,
        );
        if (candidate) {
          await this.linkSession(
            activity,
            candidate.session,
            'ai',
            candidate.score,
            userId,
          );
          return {
            matched: true,
            sessionId: candidate.session.id,
            method: 'ai',
            score: candidate.score,
            reason: aiPick.reason,
          };
        }
      }
    }

    return {
      matched: false,
      reason: `melhor score ${best.score.toFixed(2)} insuficiente`,
    };
  }

  async isManuallyLinked(activityId: string): Promise<boolean> {
    const count = await this.sessionRepository.count({
      where: { activityId, matchMethod: 'manual' },
    });
    return count > 0;
  }

  async unlinkSessionsForActivity(
    activityId: string,
    userId: string,
  ): Promise<number> {
    const sessions = await this.sessionRepository.find({
      where: { activityId, plan: { userId } },
    });

    if (sessions.length === 0) return 0;

    for (const session of sessions) {
      this.clearSessionMatch(session);
    }

    await this.sessionRepository.save(sessions);
    return sessions.length;
  }

  async linkActivityToSession(
    userId: string,
    planId: string,
    sessionId: string,
    activityId: string | null,
  ): Promise<TrainingSession | null> {
    const plan = await this.planRepository.findOne({
      where: { id: planId, userId },
      relations: ['sessions'],
    });
    if (!plan) return null;

    const session = (plan.sessions ?? []).find((item) => item.id === sessionId);
    if (!session) return null;

    if (!activityId) {
      this.clearSessionMatch(session);
      return this.sessionRepository.save(session);
    }

    const activity = await this.activityRepository.findOne({
      where: { id: activityId, user: { id: userId } },
    });
    if (!activity) return null;

    if (session.type === 'rest') {
      throw new BadRequestException({
        code: 'REST_SESSION',
        message: REST_SESSION_MESSAGE,
      });
    }

    if (this.isActivityBeforeBenchmarkPlan(activity, plan)) {
      throw new BadRequestException({
        code: 'ACTIVITY_BEFORE_BENCHMARK',
        message: ACTIVITY_BEFORE_BENCHMARK_MESSAGE,
      });
    }

    await this.unlinkSessionsForActivity(activity.id, userId);
    await this.linkSession(activity, session, 'manual', null, userId);

    return session;
  }

  private isActivityBeforeBenchmarkPlan(
    activity: Activity,
    plan: Pick<TrainingPlan, 'kind' | 'createdAt'>,
  ): boolean {
    if (plan.kind !== 'benchmark' || !plan.createdAt) return false;
    if (!activity.start_date) return false;

    return (
      new Date(activity.start_date).getTime() <
      new Date(plan.createdAt).getTime()
    );
  }

  private async linkSession(
    activity: Activity,
    session: TrainingSession,
    method: 'auto' | 'ai' | 'manual',
    score: number | null,
    userId: string,
  ): Promise<void> {
    // O pareamento automático já ignora descanso; esta guarda impede que
    // qualquer caminho futuro grave vínculo em descanso.
    if (session.type === 'rest') return;

    const distanceKm = activity.distance / 1000;
    session.activityId = activity.id;
    session.actualDistance = activity.distance;
    session.actualPace =
      distanceKm > 0 ? Math.round(activity.moving_time / distanceKm) : 0;
    session.actualMovingTime = activity.moving_time;
    session.matchScore = score;
    session.matchMethod = method;
    session.matchedAt = new Date();
    session.completed = true;

    await this.sessionRepository.save(session);

    try {
      await this.volumeAdjustment.adjustForOvershoot(session);
    } catch (err) {
      console.error(
        'Erro ao ajustar volume da semana:',
        (err as Error).message,
      );
    }

    if (session.type === 'benchmark') {
      try {
        await this.applyBenchmarkResult(activity, session, userId);
      } catch (err) {
        console.error(
          'Erro ao aplicar resultado da Sessão de benchmark:',
          (err as Error).message,
        );
      }
    }
  }

  private async applyBenchmarkResult(
    activity: Activity,
    session: TrainingSession,
    userId: string,
  ): Promise<void> {
    const plan =
      session.plan ??
      (await this.planRepository.findOne({
        where: { id: session.planId, userId },
      }));
    const goalId = plan?.goalId;
    if (!goalId) return;

    const goal = await this.goalRepository.findOne({
      where: { id: goalId, userId },
    });
    if (!goal) return;

    const extracted = extractBenchmarkThreeKm(activity);
    const now = new Date();

    if (extracted) {
      goal.threeKmTime = extracted.timeSeconds;
      goal.threeKmVerifiedAt = now;
      goal.benchmarkRetryAt = null;
      await this.goalRepository.save(goal);

      const benchmarkSessions = await this.sessionRepository.find({
        where: { planId: session.planId, type: 'benchmark' },
      });
      const sessionsById = new Map<string, TrainingSession>();
      sessionsById.set(session.id, session);
      for (const item of benchmarkSessions ?? []) {
        sessionsById.set(item.id, item);
      }
      for (const item of sessionsById.values()) {
        if (!item.notes?.includes(BENCHMARK_RETRY_NOTE)) continue;
        item.notes = item.notes
          .replace(BENCHMARK_RETRY_NOTE, '')
          .replace(/\s+/g, ' ')
          .trim();
        await this.sessionRepository.save(item);
      }

      if (plan?.kind === 'benchmark') {
        await this.trainingPlans.generatePlanAfterBenchmark(goal.id, userId);
      }
      return;
    }

    goal.benchmarkRetryAt = now;
    await this.goalRepository.save(goal);

    const existing = session.notes ?? '';
    if (!existing.includes(BENCHMARK_RETRY_NOTE)) {
      session.notes = existing
        ? `${existing} ${BENCHMARK_RETRY_NOTE}`
        : BENCHMARK_RETRY_NOTE;
      await this.sessionRepository.save(session);
    }
  }

  private clearSessionMatch(session: TrainingSession): void {
    clearSessionMatchState(session);
  }

  private async loadWeekPlans(
    userId: string,
    localDate: Date,
  ): Promise<TrainingPlan[]> {
    const weekStart = this.getWeekStart(localDate);
    const weekStarts = [-7, 0, 7].map((offset) => {
      const date = new Date(weekStart);
      date.setDate(date.getDate() + offset);
      return date.toISOString();
    });

    return this.planRepository.find({
      where: { userId, weekStart: In(weekStarts) },
      relations: ['sessions'],
    });
  }

  private sessionDate(plan: TrainingPlan, session: TrainingSession): Date {
    const date = new Date(plan.weekStart);
    date.setDate(date.getDate() + (session.dayOrder ?? 0));
    date.setHours(0, 0, 0, 0);
    return date;
  }

  private dayDiff(activityDate: Date, sessionDate: Date): number {
    const activityDay = this.startOfDay(activityDate);
    return Math.round(
      (activityDay.getTime() - sessionDate.getTime()) / (24 * 60 * 60 * 1000),
    );
  }

  private dayScore(activityDate: Date, sessionDate: Date): number {
    const diffDays = Math.abs(this.dayDiff(activityDate, sessionDate));

    if (diffDays === 0) return 1;
    if (diffDays === 1) return 0.6;
    if (diffDays === 2) return 0.25;
    return 0;
  }

  private nameSimilarity(
    activityName: string,
    session: TrainingSession,
  ): number {
    const name = normalizeText(activityName);
    const sessionText = normalizeText(
      `${session.notes ?? ''} ${session.type ?? ''}`,
    );

    if (!name) return 0;

    const tokens = name.split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
    const hits = tokens.filter((t) => sessionText.includes(t)).length;
    let score = tokens.length > 0 ? hits / tokens.length : 0;

    const activityReps = repPatternsFromText(name);
    const sessionReps = repPatternsFromText(sessionText);
    if (
      activityReps.length > 0 &&
      activityReps.some((rep) => sessionReps.includes(rep))
    ) {
      score = Math.max(score, 0.9);
    }

    return score;
  }

  private startOfDay(date: Date): Date {
    const day = new Date(date);
    day.setHours(0, 0, 0, 0);
    return day;
  }

  private getWeekStart(date: Date): Date {
    const start = this.startOfDay(date);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    return start;
  }

  private clamp01(value: number): number {
    return Math.max(0, Math.min(1, value));
  }

  private async pickWithAi(
    activity: Activity,
    features: ActivityFeatures,
    candidates: MatchCandidate[],
  ): Promise<{ sessionId: string; reason?: string } | null> {
    const context = JSON.stringify({
      atividade: {
        nome: activity.name,
        distanciaKm: Math.round(features.distanceKm * 10) / 10,
        paceSegKm: Math.round(features.pace),
        tempoMovimentoSeg: features.movingTime,
        formato: features.shape,
        variacaoPace: Math.round(features.paceVariability * 100) / 100,
        voltasRapidas: features.hardLaps,
        voltas: features.lapCount,
        dataLocal: this.startOfDay(features.localDate)
          .toISOString()
          .slice(0, 10),
      },
      candidatos: candidates.map((candidate) => ({
        id: candidate.session.id,
        tipo: candidate.session.type,
        dia: candidate.session.day,
        distanciaKm:
          Math.round((candidate.session.plannedDistance / 1000) * 10) / 10,
        paceSegKm: Math.round(candidate.session.plannedPace),
        notas: (candidate.session.notes ?? '').slice(0, 160),
        score: Math.round(candidate.score * 100) / 100,
      })),
    });

    return this.aiService.classifyActivityMatch(context);
  }
}
