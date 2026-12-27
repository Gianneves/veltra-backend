import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  forwardRef,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  FindOptionsOrder,
  FindOptionsWhere,
  In,
  IsNull,
  MoreThanOrEqual,
  Not,
  Repository,
} from 'typeorm';
import { TrainingPlan } from './entities/training-plan.entity';
import { TrainingSession } from './entities/training-session.entity';
import { PlanCalibration } from './entities/plan-calibration.entity';
import { RedisService } from 'src/redis/redis.service';
import {
  applyCalibrationAgePolicy,
  applyCalibrationDiffToPlan,
  buildCalibrationInputHash,
  buildCalibrationMissingEvidence,
  buildPlanCalibrationContent,
  formatLocalCalibrationDate,
  parseCalibrationLocalDate,
  hasCalibrationEvidence,
  isCalibrationTargetSession,
  type PlanCalibrationContent,
  type PlanCalibrationPaces,
  type PlanCalibrationSessionSnapshot,
  type PlanCalibrationView,
} from './plan-calibration';
import { Activity } from 'src/activities/entities/activity.entity';
import {
  RECENT_ACTIVITY_LIMIT,
  RECENT_ACTIVITY_WINDOW_DAYS,
  buildRecentActivitySummary,
} from 'src/activities/recent-activity-summary';
import { RUN_SPORTS } from 'src/activities/run-sports';
import { Goal } from 'src/goals/entities/goal.entity';
import { AiService } from 'src/ai/ai.service';
import { AiProviderStateService } from 'src/ai/ai-provider-state.service';
import {
  HEALTH_DISCLAIMER,
  assessDistanceForAge,
  assessWeekForAge,
  planAgeAdjustment,
} from 'src/health/age-policy';
import {
  AthleteProfile,
  AthleteProfileService,
  AthleteLevel,
} from './athlete-profile.service';
import {
  PlanPhase,
  QualityWorkout,
  WorkoutPreferences,
  historyIntervalWorkout,
  phaseWorkoutPool,
  qualityMainScale,
  resolvePhase,
  selectWeekWorkouts,
  workoutsOfType,
} from './workout-library';
import { formatZone, zoneForSessionType } from './training-zones';
import type { QualityRunType, TrainingPattern } from './training-pattern';
import { RaceTargetAssessment, formatRaceTime } from './race-target';
import {
  assessBenchmarkConsistency,
  fallbackPacesForLevel,
  resolvePlanPaces,
  resolveThreeKmEquivalent,
  selectReferencePerformance,
} from './recent-evidence';
import {
  benchmarkCompositionForAge,
  buildVolumePlanModel,
  capSessionDistanceMeters,
  fitSessionsToWeeklyCap,
  isDeloadWeek,
  singleSessionReferenceLongestKm,
  type BenchmarkComposition,
} from './plan-methodology';
import { ActivityMatcherService } from './activity-matcher.service';
import {
  applyRestState,
  clearSessionMatchState,
  countQualitySessions,
  normalizePlanReadState,
  sumPlannedVolumeMeters,
} from './training-session-state';
import { buildPlanAnnotations } from './plan-annotations';
import type { PlanAnnotations } from './plan-annotations';
import {
  findActiveGoal,
  findCurrentGoal,
  planBelongsToActiveGoal,
} from './active-plan';
import {
  PlanReviewPaces,
  PlanReviewSession,
  PlanReviewWeek,
  buildPlanReviewContext,
} from './plan-review-context';
import {
  assertValidBenchmarkDate,
  formatLocalDateInput,
  parseLocalDateInput,
} from 'src/utils/benchmark-date';

export interface generateFromGoalResult {
  plans: TrainingPlan[];
}

interface PaceSet extends PlanReviewPaces {
  recovery: number;
  rep: number;
}

interface ConservativeBaseOptions {
  conservativeBase?: boolean;
}

function isMinorAge(age?: number): boolean {
  return age !== undefined && age < 12;
}

interface GeneratedPlanWeeks {
  plans: TrainingPlan[];
  summaries: PlanReviewWeek[];
  paces: PaceSet;
  assessment?: RaceTargetAssessment;
  targetNote?: string;
  patternNote?: string;
}

type SessionRole =
  | 'long'
  | 'quality1'
  | 'quality2'
  | 'easy'
  | 'recovery'
  | 'rest';

interface WeekLayout {
  day: string;
  role: SessionRole;
}

const DAY_ORDER: Record<string, number> = {
  Seg: 0,
  Ter: 1,
  Qua: 2,
  Qui: 3,
  Sex: 4,
  Sáb: 5,
  Dom: 6,
};

const ALL_DAY_SHORTS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

const FULL_TO_SHORT: Record<string, string> = {
  Domingo: 'Dom',
  Segunda: 'Seg',
  Terça: 'Ter',
  Quarta: 'Qua',
  Quinta: 'Qui',
  Sexta: 'Sex',
  Sábado: 'Sáb',
};

const MIN_PACE = 150;
const MAX_PACE = 600;
const MIN_EASY_KM = 3;
const MAX_QUALITY_MAIN_RATIO = 0.2;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export const PLAN_CALIBRATION_LOCK_PREFIX = 'plan-calibration:attempt:';
export const PLAN_CALIBRATION_LOCK_TTL_SECONDS = 60;
export const PLAN_CYCLE_LOCK_PREFIX = 'plan-cycle:attempt:';
export const PLAN_CYCLE_LOCK_TTL_SECONDS = 60;

const CALIBRATION_QUALITY_TYPES = ['interval', 'tempo', 'fartlek'];

const SESSIONS_ORDER = {
  sessions: { dayOrder: 'ASC' },
} as unknown as FindOptionsOrder<TrainingPlan>;

@Injectable()
export class TrainingPlansService {
  constructor(
    @InjectRepository(TrainingPlan)
    private readonly planRepository: Repository<TrainingPlan>,
    @InjectRepository(TrainingSession)
    private readonly sessionRepository: Repository<TrainingSession>,
    @InjectRepository(Goal)
    private readonly goalRepository: Repository<Goal>,
    @InjectRepository(Activity)
    private readonly activityRepository: Repository<Activity>,
    private readonly athleteProfileService: AthleteProfileService,
    private readonly aiService: AiService,
    private readonly aiProviderState: AiProviderStateService,
    @Inject(forwardRef(() => ActivityMatcherService))
    private readonly activityMatcher: ActivityMatcherService,
    private readonly dataSource: DataSource,
    @InjectRepository(PlanCalibration)
    private readonly planCalibrationRepository: Repository<PlanCalibration>,
    private readonly redis: RedisService,
  ) {}

  async findCurrent(userId: string) {
    const context = await this.resolvePlanReadContext(userId);
    if (!context) return null;

    const now = new Date();
    const weekStart = this.getWeekStart(now);

    const plan = await this.planRepository.findOne({
      where: {
        ...this.planReadWhere(userId, context),
        weekStart: weekStart.toISOString(),
      },
      relations: ['sessions'],
      order: SESSIONS_ORDER,
    });

    if (!plan || !this.isPlanVisible(plan, context)) return null;

    const normalized = normalizePlanReadState(plan);
    this.schedulePlanAnnotationBackfill(normalized);
    return normalized;
  }

  async findAll(userId: string) {
    const context = await this.resolvePlanReadContext(userId);
    if (!context) return [];

    const plans = await this.planRepository.find({
      where: this.planReadWhere(userId, context),
      relations: ['sessions'],
      order: { weekStart: 'ASC', ...SESSIONS_ORDER },
    });

    const normalized = plans
      .filter((plan) => this.isPlanVisible(plan, context))
      .map((plan) => normalizePlanReadState(plan));
    const weekStart = this.getWeekStart(new Date()).toISOString();
    const current = normalized.find((plan) => plan.weekStart === weekStart);

    if (current) this.schedulePlanAnnotationBackfill(current);

    return normalized;
  }

  async findByWeek(userId: string, weekStart: string) {
    const context = await this.resolvePlanReadContext(userId);
    if (!context) return null;

    const plan = await this.planRepository.findOne({
      where: {
        ...this.planReadWhere(userId, context),
        weekStart,
      },
      relations: ['sessions'],
      order: SESSIONS_ORDER,
    });

    if (!plan || !this.isPlanVisible(plan, context)) return null;

    return normalizePlanReadState(plan);
  }

  private async resolvePlanReadContext(
    userId: string,
  ): Promise<{ goal: Goal; pending: boolean } | null> {
    const goal = await findCurrentGoal(this.goalRepository, userId);
    if (!goal) return null;

    if (
      goal.status === 'pending_benchmark' ||
      goal.status === 'benchmark_failed' ||
      goal.status === 'plan_failed'
    ) {
      return { goal, pending: true };
    }
    if (goal.status === 'active') return { goal, pending: false };
    return null;
  }

  private planReadWhere(
    userId: string,
    context: { goal: Goal; pending: boolean },
  ): FindOptionsWhere<TrainingPlan> {
    return {
      userId,
      goalId: context.goal.id,
      supersededAt: IsNull(),
      ...(context.pending ? { kind: 'benchmark' as const } : {}),
    };
  }

  private isPlanVisible(
    plan: TrainingPlan,
    context: { goal: Goal; pending: boolean },
  ): boolean {
    if (!planBelongsToActiveGoal(plan, context.goal)) return false;
    if (plan.supersededAt != null) return false;
    if (context.pending && plan.kind !== 'benchmark') return false;
    return true;
  }

  async startBenchmarkCycle(
    goal: Goal,
    benchmarkDate: string,
  ): Promise<TrainingPlan | null> {
    const lock = await this.acquireCycleLock(goal.id);
    if (lock === 'busy') {
      return this.findPendingBenchmarkPlan(goal.userId, goal.id);
    }

    try {
      const existing = await this.findPendingBenchmarkPlan(
        goal.userId,
        goal.id,
      );
      if (existing) return existing;
      return await this.dataSource.transaction((manager) =>
        this.createPendingBenchmarkPlan(goal, benchmarkDate, manager),
      );
    } finally {
      if (lock === 'acquired') await this.releaseCycleLock(goal.id);
    }
  }

  async startBenchmarkRegeneration(
    goal: Goal,
    benchmarkDate: string,
    now: Date = new Date(),
  ): Promise<Goal> {
    const lock = await this.acquireCycleLock(goal.id);
    if (lock === 'busy') {
      const current = await this.goalRepository.findOne({
        where: { id: goal.id, userId: goal.userId },
      });
      return current ?? goal;
    }

    try {
      await this.dataSource.transaction(async (manager) => {
        const planRepository = manager.getRepository(TrainingPlan);

        const previousPlans = await planRepository.find({
          where: {
            userId: goal.userId,
            goalId: goal.id,
            kind: 'plan',
            supersededAt: IsNull(),
          },
        });
        const previousIds = previousPlans
          .map((plan) => plan.id)
          .filter((id): id is string => !!id);
        if (previousIds.length > 0) {
          await planRepository.update(
            { id: In(previousIds), userId: goal.userId, goalId: goal.id },
            { supersededAt: now },
          );
        }

        await this.removeBenchmarkPlans(manager, goal.userId, goal.id, true);
        await this.createPendingBenchmarkPlan(goal, benchmarkDate, manager);
        await manager.getRepository(Goal).update(
          { id: goal.id, userId: goal.userId },
          {
            status: 'pending_benchmark',
            benchmarkDate,
            benchmarkBeforePlan: true,
          },
        );
      });
      goal.status = 'pending_benchmark';
      goal.benchmarkDate = benchmarkDate;
      goal.benchmarkBeforePlan = true;
      return goal;
    } catch (err) {
      console.error('Erro ao gerar Sessão de benchmark:', err);
      await this.goalRepository.update(
        { id: goal.id, userId: goal.userId },
        {
          status: 'benchmark_failed',
          benchmarkDate,
          benchmarkBeforePlan: true,
        },
      );
      goal.status = 'benchmark_failed';
      goal.benchmarkDate = benchmarkDate;
      goal.benchmarkBeforePlan = true;
      return goal;
    } finally {
      if (lock === 'acquired') await this.releaseCycleLock(goal.id);
    }
  }

  async retryBenchmarkCycle(
    goalId: string,
    userId: string,
  ): Promise<Goal | null> {
    const lock = await this.acquireCycleLock(goalId);
    if (lock === 'busy') {
      return this.goalRepository.findOne({ where: { id: goalId, userId } });
    }

    try {
      const goal = await this.goalRepository.findOne({
        where: { id: goalId, userId },
      });
      if (!goal) return null;
      if (goal.status !== 'benchmark_failed') return goal;

      try {
        const benchmarkDate = goal.benchmarkDate ?? '';
        if (!benchmarkDate) {
          throw new Error('benchmarkDate ausente');
        }
        await this.dataSource.transaction(async (manager) => {
          await this.removeBenchmarkPlans(manager, goal.userId, goal.id, false);
          await this.createPendingBenchmarkPlan(goal, benchmarkDate, manager);
          await manager
            .getRepository(Goal)
            .update(
              { id: goal.id, userId: goal.userId },
              { status: 'pending_benchmark' },
            );
        });
        goal.status = 'pending_benchmark';
        return goal;
      } catch (err) {
        console.error('Erro ao gerar Sessão de benchmark:', err);
        await this.goalRepository.update(
          { id: goal.id, userId: goal.userId },
          { status: 'benchmark_failed' },
        );
        goal.status = 'benchmark_failed';
        return goal;
      }
    } finally {
      if (lock === 'acquired') await this.releaseCycleLock(goalId);
    }
  }

  async reschedulePendingBenchmark(
    goal: Goal,
    benchmarkDate: string,
    manager?: EntityManager,
  ): Promise<TrainingPlan | null> {
    if (!manager) {
      return this.dataSource.transaction((transactionManager) =>
        this.reschedulePendingBenchmark(
          goal,
          benchmarkDate,
          transactionManager,
        ),
      );
    }

    const planRepository = manager.getRepository(TrainingPlan);
    const sessionRepository = manager.getRepository(TrainingSession);
    const plan = await planRepository.findOne({
      where: {
        userId: goal.userId,
        goalId: goal.id,
        kind: 'benchmark',
        supersededAt: IsNull(),
      },
      relations: ['sessions'],
      order: SESSIONS_ORDER,
    });
    if (plan) {
      const schedule = this.benchmarkSchedule(benchmarkDate);
      plan.weekStart = schedule.weekStart.toISOString();
      const session =
        (plan.sessions ?? []).find((item) => item.type === 'benchmark') ??
        (plan.sessions ?? [])[0];
      if (session) {
        session.day = schedule.day;
        session.dayOrder = schedule.dayOrder;
      }
      await planRepository.save(plan);
      if (session) await sessionRepository.save(session);
    }
    goal.benchmarkDate = benchmarkDate;
    await manager.getRepository(Goal).save(goal);
    return plan;
  }

  private async removeBenchmarkPlans(
    manager: EntityManager,
    userId: string,
    goalId: string,
    pendingOnly: boolean,
  ): Promise<void> {
    const planRepository = manager.getRepository(TrainingPlan);
    const sessionRepository = manager.getRepository(TrainingSession);
    const stalePlans = await planRepository.find({
      where: {
        userId,
        goalId,
        kind: 'benchmark',
        ...(pendingOnly ? { supersededAt: IsNull() } : {}),
      },
    });
    const staleIds = stalePlans
      .map((plan) => plan.id)
      .filter((id): id is string => !!id);
    if (staleIds.length === 0) return;
    await sessionRepository.delete({ planId: In(staleIds) });
    await planRepository.delete({
      id: In(staleIds),
      userId,
      goalId,
    });
  }

  private findPendingBenchmarkPlan(
    userId: string,
    goalId: string,
  ): Promise<TrainingPlan | null> {
    return this.planRepository.findOne({
      where: {
        userId,
        goalId,
        kind: 'benchmark',
        supersededAt: IsNull(),
      },
      relations: ['sessions'],
      order: SESSIONS_ORDER,
    });
  }

  private async createPendingBenchmarkPlan(
    goal: Goal,
    benchmarkDate: string,
    manager: EntityManager,
  ): Promise<TrainingPlan> {
    const schedule = this.benchmarkSchedule(benchmarkDate);
    const age = await this.athleteProfileService.getAge(goal.userId);
    const composition = benchmarkCompositionForAge(age);
    if (!composition) {
      throw new BadRequestException({
        code: 'AGE_POLICY',
        message:
          'A Sessão de benchmark não é permitida pela política de idade.',
      });
    }
    const distanceMeters = Math.round(composition.totalKm * 1000);
    const planRepository = manager.getRepository(TrainingPlan);
    const sessionRepository = manager.getRepository(TrainingSession);

    const plan = planRepository.create({
      userId: goal.userId,
      goalId: goal.id,
      weekStart: schedule.weekStart.toISOString(),
      kind: 'benchmark',
      supersededAt: null,
      plannedWeeklyKm: distanceMeters,
    });
    const savedPlan = await planRepository.save(plan);

    const session = sessionRepository.create({
      planId: savedPlan.id,
      day: schedule.day,
      dayOrder: schedule.dayOrder,
      type: 'benchmark',
      plannedDistance: distanceMeters,
      plannedPace: 0,
      notes: this.buildPendingBenchmarkNotes(composition),
      completed: false,
    });
    savedPlan.sessions = await sessionRepository.save([session]);
    return savedPlan;
  }

  private benchmarkSchedule(benchmarkDate: string): {
    weekStart: Date;
    day: string;
    dayOrder: number;
  } {
    const date = parseLocalDateInput(benchmarkDate);
    if (!date) throw new Error('benchmarkDate inválida');
    const weekStart = this.getWeekStart(date);
    const day = ALL_DAY_SHORTS[date.getDay()];
    return { weekStart, day, dayOrder: DAY_ORDER[day] ?? 0 };
  }

  private formatKm(value: number): string {
    return String(value).replace('.', ',');
  }

  private buildPendingBenchmarkNotes(
    composition: BenchmarkComposition,
  ): string {
    return `Sessão de benchmark: ${this.formatKm(composition.warmupKm)} km de aquecimento leve + ${this.formatKm(composition.strongKm)} km fortes + ${this.formatKm(composition.cooldownKm)} km de desaquecimento leve. Corra os 3 km em ritmo forte, mas sustentável, sem pace prescrito. Seu resultado define os paces do Plano.`;
  }

  private async acquireCycleLock(
    goalId: string,
  ): Promise<'acquired' | 'busy' | 'unavailable'> {
    return this.acquireRedisLock(
      `${PLAN_CYCLE_LOCK_PREFIX}${goalId}`,
      PLAN_CYCLE_LOCK_TTL_SECONDS,
    );
  }

  private async releaseCycleLock(goalId: string): Promise<void> {
    await this.releaseRedisLock(`${PLAN_CYCLE_LOCK_PREFIX}${goalId}`);
  }

  private async acquireRedisLock(
    key: string,
    ttlSeconds: number,
  ): Promise<'acquired' | 'busy' | 'unavailable'> {
    try {
      const acquired = await this.redis.setNx(
        key,
        String(Date.now()),
        ttlSeconds,
      );
      return acquired ? 'acquired' : 'busy';
    } catch {
      return 'unavailable';
    }
  }

  private async releaseRedisLock(key: string): Promise<void> {
    try {
      await this.redis.del(key);
    } catch {
      // Redis fora é tolerado; o TTL de 60 s libera a trava sozinho.
    }
  }

  async getPattern(userId: string) {
    const goal = await findActiveGoal(this.goalRepository, userId);

    const profile = await this.athleteProfileService.build(
      userId,
      goal ?? undefined,
    );

    return profile.pattern;
  }

  async linkSessionActivity(
    userId: string,
    planId: string,
    sessionId: string,
    activityId: string | null,
  ) {
    return this.activityMatcher.linkActivityToSession(
      userId,
      planId,
      sessionId,
      activityId,
    );
  }

  async updateSession(
    planId: string,
    sessionId: string,
    userId: string,
    data: Partial<TrainingSession> & { acknowledgeAgePolicy?: boolean },
  ) {
    const age = await this.athleteProfileService.getAge(userId);

    return this.dataSource.transaction(async (manager) => {
      const locked = await this.withLockedPlan(manager, planId, userId);
      if (!locked) return null;

      const { plan, sessions } = locked;
      const session = sessions.find((item) => item.id === sessionId);
      if (!session) return null;

      const { acknowledgeAgePolicy, ...sessionData } = data;
      let pendingGoalReschedule: {
        goal: Goal;
        benchmarkDate: string;
      } | null = null;
      if (
        plan.kind === 'benchmark' &&
        session.type === 'benchmark' &&
        sessionData.day &&
        sessionData.day !== session.day &&
        DAY_ORDER[sessionData.day] !== undefined
      ) {
        const goal = plan.goalId
          ? await manager.getRepository(Goal).findOne({
              where: { id: plan.goalId, userId },
            })
          : null;
        if (goal && goal.status === 'pending_benchmark') {
          const date = new Date(plan.weekStart);
          date.setDate(date.getDate() + (DAY_ORDER[sessionData.day] ?? 0));
          const benchmarkDate = formatLocalDateInput(date);
          if (age === undefined || age >= 12) {
            assertValidBenchmarkDate(
              benchmarkDate,
              goal.targetDate,
              new Date(),
            );
          }
          pendingGoalReschedule = { goal, benchmarkDate };
        }
      }
      const finalSession = this.applySessionChanges(session, sessionData);
      const finalSessions = sessions.map((item) =>
        item.id === sessionId ? finalSession : item,
      );

      if (
        sessionData.plannedDistance !== undefined &&
        sessionData.plannedDistance > 0
      ) {
        this.assertDistanceForAge(finalSession, acknowledgeAgePolicy, age);
      }

      if (sessionData.day && DAY_ORDER[sessionData.day] !== undefined) {
        const occupant = finalSessions.find(
          (item) => item.id !== sessionId && item.day === sessionData.day,
        );
        if (occupant) {
          throw new BadRequestException({
            code: 'DAY_COLLISION',
            message: `O dia ${sessionData.day} já tem sessão neste plano. Para trocar dias, aplique as mudanças em lote (swap) ou transforme uma delas em descanso.`,
          });
        }
      }

      this.assertWeekAgeLimits(finalSessions, age);

      const saved = await manager
        .getRepository(TrainingSession)
        .save(finalSession);
      if (pendingGoalReschedule) {
        await manager.getRepository(Goal).update(
          {
            id: pendingGoalReschedule.goal.id,
            userId,
          },
          { benchmarkDate: pendingGoalReschedule.benchmarkDate },
        );
        pendingGoalReschedule.goal.benchmarkDate =
          pendingGoalReschedule.benchmarkDate;
      }
      await this.savePlannedWeeklyKm(manager, plan, finalSessions);
      return saved;
    });
  }

  async updateSessionsBatch(
    planId: string,
    userId: string,
    items: Array<
      Partial<TrainingSession> & {
        sessionId: string;
        acknowledgeAgePolicy?: boolean;
      }
    >,
  ) {
    const age = await this.athleteProfileService.getAge(userId);

    return this.dataSource.transaction(async (manager) => {
      const locked = await this.withLockedPlan(manager, planId, userId);
      if (!locked) return null;

      if (!items || items.length === 0 || items.length > 7) {
        throw new BadRequestException({
          code: 'EMPTY_CHANGES',
          message: 'Informe de 1 a 7 sessões para aplicar em lote.',
        });
      }

      const { plan, sessions } = locked;
      const byId = new Map(sessions.map((s) => [s.id, s]));
      for (const item of items) {
        if (!item.sessionId || !byId.has(item.sessionId)) {
          throw new NotFoundException(
            `Sessão ${item.sessionId ?? '?'} não encontrada neste plano. Nada foi alterado.`,
          );
        }
      }

      const changedIds = new Set<string>();
      const finalById = new Map(
        sessions.map((session) => [session.id, session]),
      );
      for (const item of items) {
        const { sessionId, acknowledgeAgePolicy: _omittedAck, ...data } = item;
        void _omittedAck;
        // Itens repetidos no mesmo lote se acumulam, como no PUT sequencial.
        finalById.set(
          sessionId,
          this.applySessionChanges(finalById.get(sessionId)!, data),
        );
        changedIds.add(sessionId);
      }

      const finalSessions = sessions.map(
        (session) => finalById.get(session.id)!,
      );

      for (const item of items) {
        if (item.plannedDistance === undefined || item.plannedDistance <= 0) {
          continue;
        }
        const finalSession = finalById.get(item.sessionId)!;
        this.assertDistanceForAge(finalSession, item.acknowledgeAgePolicy, age);
      }

      // O dia é único no plano, então qualquer duplicata no estado final
      // (inclusive entre sessões fora do lote) rejeita tudo.
      const seen = new Set<string>();
      for (const session of finalSessions) {
        if (seen.has(session.day)) {
          throw new BadRequestException({
            code: 'DAY_COLLISION',
            message: `Aplicação em lote rejeitada: o dia ${session.day} ficaria com duas sessões. Inclua a contrapartida (swap) ou transforme uma delas em descanso. Nada foi alterado.`,
          });
        }
        seen.add(session.day);
      }

      this.assertWeekAgeLimits(finalSessions, age);

      const changed = finalSessions.filter((session) =>
        changedIds.has(session.id),
      );
      const saved = await manager.getRepository(TrainingSession).save(changed);
      await this.savePlannedWeeklyKm(manager, plan, finalSessions);

      const savedById = new Map(
        (Array.isArray(saved) ? saved : [saved]).map((session) => [
          session.id,
          session,
        ]),
      );
      return items.map((item) => savedById.get(item.sessionId)!);
    });
  }

  /**
   * Trava a linha do plano e só depois lê as sessões, para que edições
   * concorrentes no mesmo plano sejam serializadas. A trava é carregada sem
   * `relations`: o Postgres não aplica `FOR UPDATE` ao lado anulável do
   * `LEFT JOIN`.
   */
  private async withLockedPlan(
    manager: EntityManager,
    planId: string,
    userId: string,
  ): Promise<{ plan: TrainingPlan; sessions: TrainingSession[] } | null> {
    const plan = await manager.getRepository(TrainingPlan).findOne({
      where: { id: planId, userId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!plan) return null;

    // O plano já foi filtrado pelo usuário; a leitura das sessões por `planId`
    // é segura porque só acontece depois de a trava confirmar o dono.
    const sessions = await manager
      .getRepository(TrainingSession)
      .find({ where: { planId } });

    return { plan, sessions };
  }

  private applySessionChanges(
    session: TrainingSession,
    data: Partial<TrainingSession>,
  ): TrainingSession {
    const wasRest = session.type === 'rest';
    // O ValidationPipe com `whitelist` devolve os campos opcionais ausentes do
    // DTO como `undefined`; um PUT parcial não pode apagar dia, tipo ou
    // distância no estado final só porque o campo não foi enviado.
    const changes = Object.fromEntries(
      Object.entries(data).filter(([, value]) => value !== undefined),
    ) as Partial<TrainingSession>;
    const next = { ...session, ...changes } as TrainingSession;

    if (data.day && DAY_ORDER[data.day] !== undefined) {
      next.dayOrder = DAY_ORDER[data.day];
    }

    if (next.type === 'rest') {
      applyRestState(next);
    } else if (wasRest) {
      // Descanso legado pode ter vindo concluído do banco; virar treino não
      // pode ressuscitar a conclusão que a leitura normalizou.
      clearSessionMatchState(next);
    }

    return next;
  }

  private assertDistanceForAge(
    session: TrainingSession,
    acknowledgeAgePolicy: boolean | undefined,
    age: number | undefined,
  ): void {
    const plannedDistance = session.plannedDistance ?? 0;
    if (plannedDistance <= 0 || age === undefined || session.type === 'rest') {
      return;
    }

    const distanceKm = plannedDistance / 1000;
    const assessment = assessDistanceForAge(distanceKm, age);
    const adjustment = planAgeAdjustment(age);
    const exceedsAgeCap =
      adjustment?.maxLongRunKm !== undefined &&
      distanceKm > adjustment.maxLongRunKm;

    if ((!assessment.allowed || exceedsAgeCap) && !acknowledgeAgePolicy) {
      throw new BadRequestException({
        code: 'AGE_POLICY',
        message:
          assessment.message ??
          adjustment?.reason ??
          'Distância acima do recomendado para a sua idade.',
        recommendedMaxKm: adjustment?.maxLongRunKm ?? null,
        recommendedMinAge: assessment.recommendedMinAge,
        disclaimer: HEALTH_DISCLAIMER,
      });
    }
  }

  private assertWeekAgeLimits(
    sessions: TrainingSession[],
    age: number | undefined,
  ): void {
    const assessment = assessWeekForAge(
      sumPlannedVolumeMeters(sessions),
      countQualitySessions(sessions),
      age,
    );

    if (assessment.volumeExceeded || assessment.qualityExceeded) {
      throw new BadRequestException({
        code: 'AGE_POLICY',
        message: assessment.message,
      });
    }
  }

  private async savePlannedWeeklyKm(
    manager: EntityManager,
    plan: TrainingPlan,
    sessions: TrainingSession[],
  ): Promise<void> {
    plan.plannedWeeklyKm = sumPlannedVolumeMeters(sessions);
    await manager.getRepository(TrainingPlan).save(plan);
  }

  async regenerateForUser(userId: string, benchmarkDate?: string) {
    const goal = await findActiveGoal(this.goalRepository, userId);

    if (!goal) return { regenerated: false, reason: 'no_active_goal' };

    const age = await this.athleteProfileService.getAge(userId);
    if (isMinorAge(age)) {
      await this.generateConservativePlanForMinor(goal, new Date());
      return { regenerated: true };
    }

    const validated = assertValidBenchmarkDate(benchmarkDate, goal.targetDate);
    await this.startBenchmarkRegeneration(goal, validated);
    return { regenerated: true };
  }

  async hasCompletedSessions(userId: string, weekStart: Date) {
    const plans = await this.planRepository.find({
      where: { userId, weekStart: weekStart.toISOString() },
      relations: ['sessions'],
    });

    return plans.some((plan) =>
      (plan.sessions ?? []).some((session) => session.completed),
    );
  }

  async deleteFuturePlansForUser(userId: string, from: Date) {
    const fromIso = this.getWeekStart(from).toISOString();
    const plans = await this.planRepository.find({
      where: { userId, weekStart: MoreThanOrEqual(fromIso) },
    });

    await this.deletePlans(plans);
  }

  async deletePlansForGoal(
    userId: string,
    goalId: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.getRepository(TrainingPlan).delete({ userId, goalId });
  }

  async regenerateFromGoal(
    goal: Goal,
    options?: { startDate?: Date },
  ): Promise<generateFromGoalResult> {
    const startDate = options?.startDate ?? new Date();
    const startWeek = this.getWeekStart(startDate);

    await this.deleteFuturePlansForUser(goal.userId, startWeek);

    const profile = await this.athleteProfileService.build(
      goal.userId,
      goal,
      new Date(),
      { recentOnly: true },
    );

    const generated = await this.buildAndSavePlanWeeks(goal, profile, {
      startDate,
      includeWeekOneBenchmark: true,
    });

    this.schedulePostGenerationEffects(goal, profile, generated, startWeek);

    return { plans: generated.plans };
  }

  async generateConservativePlanForMinor(
    goal: Goal,
    now: Date = new Date(),
  ): Promise<Goal> {
    const lock = await this.acquireCycleLock(goal.id);
    if (lock === 'busy') {
      const current = await this.goalRepository.findOne({
        where: { id: goal.id, userId: goal.userId },
      });
      return current ?? goal;
    }

    const createdPlans: TrainingPlan[] = [];
    try {
      const startDate = await this.resolvePostBenchmarkStartDate(goal, now);
      const profile = await this.athleteProfileService.build(
        goal.userId,
        goal,
        now,
        { recentOnly: true },
      );
      const previousPlans = await this.planRepository.find({
        where: {
          userId: goal.userId,
          goalId: goal.id,
          kind: 'plan',
          supersededAt: IsNull(),
        },
      });

      const generated = await this.buildAndSavePlanWeeks(goal, profile, {
        startDate,
        includeWeekOneBenchmark: false,
        conservativeBase: true,
        onPlanSaved: (plan) => createdPlans.push(plan),
      });

      await this.finalizeConservativePlan(goal, previousPlans, now);
      goal.status = 'active';
      goal.benchmarkBeforePlan = true;
      this.schedulePostGenerationEffects(
        goal,
        profile,
        generated,
        this.getWeekStart(startDate),
      );
      return goal;
    } catch (err) {
      console.error('Erro ao gerar Plano conservador:', err);
      await this.failConservativePlanGeneration(goal, createdPlans);
      goal.status = 'plan_failed';
      goal.benchmarkBeforePlan = true;
      return goal;
    } finally {
      if (lock === 'acquired') await this.releaseCycleLock(goal.id);
    }
  }

  private async finalizeConservativePlan(
    goal: Goal,
    previousPlans: TrainingPlan[],
    now: Date,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const previousIds = previousPlans
        .map((plan) => plan.id)
        .filter((id): id is string => !!id);
      if (previousIds.length > 0) {
        await manager.getRepository(TrainingPlan).update(
          {
            id: In(previousIds),
            userId: goal.userId,
            goalId: goal.id,
          },
          { supersededAt: now },
        );
      }

      await this.removeBenchmarkPlans(manager, goal.userId, goal.id, false);

      await manager
        .getRepository(Goal)
        .update(
          { userId: goal.userId, status: 'active', id: Not(goal.id) },
          { status: 'superseded' },
        );

      await manager
        .getRepository(Goal)
        .update(
          { id: goal.id, userId: goal.userId },
          { status: 'active', benchmarkBeforePlan: true },
        );
    });
  }

  private async failConservativePlanGeneration(
    goal: Goal,
    createdPlans: TrainingPlan[],
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const createdIds = createdPlans
        .map((plan) => plan.id)
        .filter((id): id is string => !!id);
      if (createdIds.length > 0) {
        await manager
          .getRepository(TrainingSession)
          .delete({ planId: In(createdIds) });
        await manager
          .getRepository(TrainingPlan)
          .delete({ id: In(createdIds) });
      }

      await manager
        .getRepository(Goal)
        .update(
          { id: goal.id, userId: goal.userId },
          { status: 'plan_failed', benchmarkBeforePlan: true },
        );
    });
  }

  async generatePlanAfterBenchmark(
    goalId: string,
    userId: string,
    now: Date = new Date(),
  ): Promise<Goal | null> {
    const age = await this.athleteProfileService.getAge(userId);
    if (isMinorAge(age)) {
      const current = await this.goalRepository.findOne({
        where: { id: goalId, userId },
      });
      if (!current) return null;
      if (
        current.status !== 'pending_benchmark' &&
        current.status !== 'plan_failed'
      ) {
        return current;
      }
      return this.generateConservativePlanForMinor(current, now);
    }

    const lock = await this.acquireCycleLock(goalId);
    if (lock === 'busy') {
      return this.goalRepository.findOne({ where: { id: goalId, userId } });
    }

    try {
      const goal = await this.goalRepository.findOne({
        where: { id: goalId, userId },
      });
      if (!goal) return null;
      if (
        goal.status !== 'pending_benchmark' &&
        goal.status !== 'plan_failed'
      ) {
        return goal;
      }

      return await this.generatePlanForVerifiedBenchmark(goal, now);
    } finally {
      if (lock === 'acquired') await this.releaseCycleLock(goalId);
    }
  }

  private async generatePlanForVerifiedBenchmark(
    goal: Goal,
    now: Date,
  ): Promise<Goal> {
    const createdPlans: TrainingPlan[] = [];
    let profile: AthleteProfile;
    let generated: GeneratedPlanWeeks;
    let startDate: Date;

    try {
      startDate = await this.resolvePostBenchmarkStartDate(goal, now);
      profile = await this.athleteProfileService.build(goal.userId, goal, now, {
        recentOnly: true,
      });
      const previousPlans = await this.planRepository.find({
        where: {
          userId: goal.userId,
          goalId: goal.id,
          kind: 'plan',
          supersededAt: IsNull(),
        },
      });
      const pendingPlan = await this.findPendingBenchmarkPlan(
        goal.userId,
        goal.id,
      );

      generated = await this.buildAndSavePlanWeeks(goal, profile, {
        startDate,
        includeWeekOneBenchmark: false,
        onPlanSaved: (plan) => createdPlans.push(plan),
      });

      await this.finalizePlanAfterBenchmark(
        goal,
        previousPlans,
        pendingPlan,
        now,
      );
    } catch (err) {
      console.error('Erro ao gerar Plano após Sessão de benchmark:', err);
      await this.failPlanGeneration(goal, createdPlans);
      goal.status = 'plan_failed';
      return goal;
    }

    goal.status = 'active';
    this.schedulePostGenerationEffects(
      goal,
      profile,
      generated,
      this.getWeekStart(startDate),
    );

    return goal;
  }

  private async resolvePostBenchmarkStartDate(
    goal: Goal,
    now: Date,
  ): Promise<Date> {
    const currentWeek = this.getWeekStart(now);
    if (goal.startDate) {
      const date = new Date(goal.startDate);
      if (!Number.isNaN(date.getTime())) {
        const startWeek = this.getWeekStart(date);
        if (startWeek.getTime() >= currentWeek.getTime()) return startWeek;
      }
    }

    const completed = await this.hasCompletedSessions(goal.userId, currentWeek);
    return completed ? this.nextMonday(now) : currentWeek;
  }

  private async finalizePlanAfterBenchmark(
    goal: Goal,
    previousPlans: TrainingPlan[],
    pendingPlan: TrainingPlan | null,
    now: Date,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const previousIds = previousPlans
        .map((plan) => plan.id)
        .filter((id) => !!id);
      if (previousIds.length > 0) {
        await manager
          .getRepository(TrainingPlan)
          .update({ id: In(previousIds) }, { supersededAt: now });
      }

      await manager
        .getRepository(Goal)
        .update(
          { userId: goal.userId, status: 'active', id: Not(goal.id) },
          { status: 'superseded' },
        );

      if (pendingPlan) {
        await manager
          .getRepository(TrainingSession)
          .delete({ planId: pendingPlan.id });
        await manager
          .getRepository(TrainingPlan)
          .delete({ id: pendingPlan.id });
      }

      await manager
        .getRepository(Goal)
        .update({ id: goal.id, userId: goal.userId }, { status: 'active' });
    });
  }

  private async failPlanGeneration(
    goal: Goal,
    createdPlans: TrainingPlan[],
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const createdIds = createdPlans
        .map((plan) => plan.id)
        .filter((id) => !!id);
      if (createdIds.length > 0) {
        await manager
          .getRepository(TrainingSession)
          .delete({ planId: In(createdIds) });
        await manager
          .getRepository(TrainingPlan)
          .delete({ id: In(createdIds) });
      }

      await manager
        .getRepository(Goal)
        .update(
          { id: goal.id, userId: goal.userId },
          { status: 'plan_failed' },
        );
    });
  }

  private schedulePostGenerationEffects(
    goal: Goal,
    profile: AthleteProfile,
    generated: GeneratedPlanWeeks,
    startWeek: Date,
  ): void {
    this.enrichPlanWithAi(
      goal,
      profile,
      generated.paces,
      generated.plans,
      generated.summaries,
      generated.assessment,
      generated.targetNote,
      generated.patternNote,
    ).catch((err) => console.error('Erro ao enriquecer plano com IA:', err));

    this.backfillRecentActivities(goal.userId, startWeek);
  }

  private async buildAndSavePlanWeeks(
    goal: Goal,
    profile: AthleteProfile,
    options: ConservativeBaseOptions & {
      startDate: Date;
      includeWeekOneBenchmark: boolean;
      onPlanSaved?: (plan: TrainingPlan) => void;
    },
  ): Promise<GeneratedPlanWeeks> {
    const startWeek = this.getWeekStart(options.startDate);
    const pattern = profile.pattern;
    const preferences = this.buildWorkoutPreferences(pattern);
    const raceKm = goal.targetDistance / 1000;
    const targetDate = new Date(goal.targetDate);

    const totalWeeks = Math.max(
      Math.ceil(
        (targetDate.getTime() - startWeek.getTime()) /
          (7 * 24 * 60 * 60 * 1000),
      ),
      1,
    );

    const { paces, assessment } = this.buildPaces(goal, profile, totalWeeks, {
      conservativeBase: options.conservativeBase,
    });
    const targetNote = assessment
      ? this.describeRaceTarget(assessment, totalWeeks)
      : undefined;

    const volume = this.buildVolumePlan({
      profile,
      raceKm,
      totalWeeks,
    });
    const resolvedReferenceKm =
      profile.referenceLongestKm && profile.referenceLongestKm > 0
        ? profile.referenceLongestKm
        : singleSessionReferenceLongestKm({
            longest90dKm: profile.recentLongest90dKm ?? 0,
            longStartKm: volume.longStartKm,
          });
    const ageAdjustment = planAgeAdjustment(profile.age);
    const ageMaxLongRunKm = ageAdjustment?.maxLongRunKm;
    const ageMaxWeeklyKm = ageAdjustment?.maxWeeklyKm;
    const benchmarkComposition =
      options.includeWeekOneBenchmark &&
      (!profile.recentForm?.hasData ||
        this.isBenchmarkInconsistentMaintained(goal, profile))
        ? benchmarkCompositionForAge(profile.age)
        : null;

    const runDays = this.resolveRunDays(goal, pattern);
    const longRunDay = this.resolveLongRunDay(goal, runDays, pattern);
    const qualityCount = this.qualitySessionsPerWeek(
      profile.level,
      runDays,
      pattern,
      profile.age,
    );
    const fastStart =
      profile.hasData &&
      (profile.level === 'intermediate' || profile.level === 'advanced');
    let patternNote: string | undefined;
    const ageNote = planAgeAdjustment(profile.age)?.reason;
    const calibrationNote = this.describePlanBasis(profile, {
      conservativeBase: options.conservativeBase,
    });

    const plans: TrainingPlan[] = [];
    const summaries: PlanReviewWeek[] = [];
    const phaseWeekIndexes: Record<PlanPhase, number> = {
      base: 0,
      build: 0,
      peak: 0,
      taper: 0,
    };

    for (let weekIndex = 0; weekIndex < totalWeeks; weekIndex++) {
      const phase = resolvePhase(weekIndex, totalWeeks, fastStart);
      const isDeload = isDeloadWeek(weekIndex, totalWeeks);
      const weeklyKm = volume.weeklyKm[weekIndex];
      const longKm = volume.longKm[weekIndex];

      const workouts = this.fitWorkoutsToHistory(
        selectWeekWorkouts({
          level: profile.level,
          phase,
          phaseWeekIndex: phaseWeekIndexes[phase],
          globalWeekIndex: weekIndex,
          raceKm,
          hasSecondaryDay: qualityCount >= 2,
          deload: isDeload,
          preferences,
        }),
        paces,
        pattern,
        profile.level,
        phase,
        isDeload,
      );
      phaseWeekIndexes[phase] += 1;

      const layout = this.buildWeekLayout({
        runDays,
        longRunDay,
        daysPerWeek: this.resolveDaysPerWeek(goal, runDays, pattern),
        weekIndex,
        qualityCount,
        pattern,
      });

      if (weekIndex === 0) {
        patternNote = this.describeTrainingPattern(
          pattern,
          layout,
          qualityCount,
        );
      }

      const weekStart = new Date(startWeek);
      weekStart.setDate(weekStart.getDate() + weekIndex * 7);
      const weekStartIso = weekStart.toISOString();

      const benchmark =
        weekIndex === 0 && benchmarkComposition
          ? this.buildBenchmarkSession(benchmarkComposition, paces)
          : undefined;
      const sessions = this.buildWeekSessions({
        goal,
        phase,
        isDeload,
        weeklyKm,
        longKm,
        layout,
        workouts,
        paces,
        pattern,
        maxHeartRate: profile.maxHeartRate ?? profile.predictedMaxHeartRate,
        weekStart,
        weekIndex,
        guardReferenceKm: resolvedReferenceKm,
        ageMaxLongRunKm,
        ageMaxWeeklyKm,
        benchmark,
      });

      const plannedWeeklyKm = sumPlannedVolumeMeters(sessions);

      const plan = this.planRepository.create({
        userId: goal.userId,
        goalId: goal.id,
        weekStart: weekStartIso,
        kind: 'plan',
        supersededAt: null,
        plannedWeeklyKm,
      });

      const savedPlan = await this.planRepository.save(plan);
      options.onPlanSaved?.(savedPlan);

      for (const session of sessions) {
        session.planId = savedPlan.id;
      }

      savedPlan.sessions = await this.sessionRepository.save(sessions);
      plans.push(savedPlan);

      summaries.push({
        weekStart: weekStartIso,
        phase,
        weeklyKm: Math.round(weeklyKm),
        longKm: Math.round(longKm * 10) / 10,
        workouts: [workouts.primary.label, workouts.secondary?.label].filter(
          (w): w is string => !!w,
        ),
        sessions: (savedPlan.sessions ?? []).map((session) =>
          this.toPlanReviewSession(session),
        ),
      });
    }

    const firstWeekNotes = [calibrationNote, patternNote, targetNote, ageNote]
      .filter((part): part is string => !!part)
      .join('\n\n');

    if (firstWeekNotes && plans.length > 0) {
      await this.planRepository.update(plans[0].id, {
        coachNotes: firstWeekNotes,
      });
      plans[0].coachNotes = firstWeekNotes;
    }

    return { plans, summaries, paces, assessment, targetNote, patternNote };
  }

  private nextMonday(date: Date): Date {
    const next = new Date(date);
    const day = next.getDay();
    const daysToAdd = day === 0 ? 1 : 8 - day;
    next.setDate(next.getDate() + daysToAdd);
    next.setHours(0, 0, 0, 0);
    return next;
  }

  private recentActivitiesFor(
    userId: string,
    now: Date = new Date(),
  ): Promise<Activity[]> {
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

  private backfillRecentActivities(userId: string, startWeek: Date): void {
    const since = new Date(startWeek);
    since.setDate(since.getDate() - 1);

    this.activityRepository
      .find({
        where: {
          user: { id: userId },
          start_date: MoreThanOrEqual(since),
        },
        order: { start_date: 'DESC' },
        take: 50,
      })
      .then(async (activities) => {
        for (const activity of activities) {
          const sport = activity.sport_type ?? activity.type;
          if (!RUN_SPORTS.includes(sport ?? '')) continue;

          try {
            const linked = await this.sessionRepository.count({
              where: { activityId: activity.id },
            });
            if (linked > 0) continue;

            await this.activityMatcher.matchActivity(userId, activity);
          } catch (err) {
            console.error(
              'Erro ao vincular atividade no backfill:',
              (err as Error).message,
            );
          }
        }
      })
      .catch((err: Error) =>
        console.error('Erro ao buscar atividades para backfill:', err.message),
      );
  }

  private async deletePlans(plans: TrainingPlan[]) {
    if (plans.length === 0) return;
    const ids = plans.map((p) => p.id);
    await this.sessionRepository.delete({ planId: In(ids) });
    await this.planRepository.delete({ id: In(ids) });
  }

  private buildVolumePlan(opts: {
    profile: AthleteProfile;
    raceKm: number;
    totalWeeks: number;
  }): { weeklyKm: number[]; longKm: number[]; longStartKm: number } {
    const { profile, raceKm, totalWeeks } = opts;
    const pattern = profile.pattern;

    const model = buildVolumePlanModel({
      raceKm,
      level: profile.level,
      age: profile.age,
      totalWeeks,
      hasRecentForm: !!profile.recentForm?.hasData,
      recentWeeklyKm: profile.recentWeeklyKm,
      demonstratedPeakWeeklyKm: profile.recentForm?.peakWeeklyKm ?? 0,
      patternLongKm: pattern?.longRun?.km ?? 0,
      recentLongest90dKm: profile.recentLongest90dKm ?? 0,
    });

    return {
      weeklyKm: model.weeklyKm,
      longKm: model.longKm,
      longStartKm: model.longStartKm,
    };
  }

  private buildWeekSessions(opts: {
    goal: Goal;
    phase: PlanPhase;
    isDeload: boolean;
    weeklyKm: number;
    longKm: number;
    layout: WeekLayout[];
    workouts: { primary: QualityWorkout; secondary?: QualityWorkout };
    paces: PaceSet;
    pattern?: TrainingPattern;
    maxHeartRate?: number;
    weekStart: Date;
    weekIndex: number;
    guardReferenceKm: number;
    ageMaxLongRunKm?: number;
    ageMaxWeeklyKm?: number;
    benchmark?: { distanceMeters: number; pace: number; notes: string };
  }): TrainingSession[] {
    const {
      goal,
      phase,
      isDeload,
      weeklyKm,
      longKm,
      layout,
      workouts,
      paces,
      pattern,
      maxHeartRate,
      weekStart,
      weekIndex,
      guardReferenceKm,
      ageMaxLongRunKm,
      ageMaxWeeklyKm,
      benchmark,
    } = opts;

    const q1 = this.qualityTotals(workouts.primary, paces);
    const q2 = workouts.secondary
      ? this.qualityTotals(workouts.secondary, paces)
      : undefined;

    const normalizedLayout = layout.map((entry) =>
      entry.role === 'quality2' && !workouts.secondary
        ? { day: entry.day, role: 'easy' as const }
        : entry,
    );

    const easyDays = normalizedLayout.filter((d) => d.role === 'easy');
    const recoveryDays = normalizedLayout.filter((d) => d.role === 'recovery');
    const qualityDays = normalizedLayout.filter(
      (d) => d.role === 'quality1' || d.role === 'quality2',
    );

    const benchmarkReplacesQ1 =
      !!benchmark && qualityDays.some((d) => d.role === 'quality1');
    const usesQ1 =
      qualityDays.some((d) => d.role === 'quality1') && !benchmarkReplacesQ1;
    const usesQ2 = qualityDays.some((d) => d.role === 'quality2') && !!q2;
    const benchmarkKm = benchmark ? benchmark.distanceMeters / 1000 : 0;

    const deloadFactor = (workout: QualityWorkout) =>
      isDeload && !workout.fromHistory ? 0.6 : 1;

    const qualityMainBase =
      (usesQ1 ? q1.mainKm * deloadFactor(workouts.primary) : 0) +
      (usesQ2 && q2 ? q2.mainKm * deloadFactor(workouts.secondary!) : 0);

    const qualityCapScale = qualityMainScale(
      weeklyKm,
      qualityMainBase,
      MAX_QUALITY_MAIN_RATIO,
    );
    let qualityScale = qualityCapScale;

    const qualityTotalWith = (scaleValue: number) =>
      (usesQ1
        ? q1.wu +
          q1.extra +
          q1.cd +
          q1.mainKm * deloadFactor(workouts.primary) * scaleValue
        : 0) +
      (usesQ2 && q2
        ? q2.wu +
          q2.extra +
          q2.cd +
          q2.mainKm * deloadFactor(workouts.secondary!) * scaleValue
        : 0);

    const recoveryWeight = 0.75;
    const easyCount = easyDays.length + recoveryDays.length;
    const unitWeight = easyDays.length + recoveryDays.length * recoveryWeight;

    let qualityTotal = qualityTotalWith(qualityScale);
    let easyRemaining = weeklyKm - longKm - qualityTotal - benchmarkKm;

    const shrinkQualityToFit = (available: number) => {
      if (qualityTotal <= 0 || available >= qualityTotal) return;

      const fixed = qualityTotalWith(0);
      const variable = qualityTotal - fixed;
      if (variable <= 0) return;
      if (available <= fixed) {
        qualityScale = Math.min(qualityScale, 0.25);
        qualityTotal = qualityTotalWith(qualityScale);
      } else {
        const shrinkRatio = (available - fixed) / variable;
        qualityScale = Math.max(0.25, qualityScale * shrinkRatio);
        qualityTotal = qualityTotalWith(qualityScale);
      }

      easyRemaining = weeklyKm - longKm - qualityTotal - benchmarkKm;
    };

    const targetEasyKm = pattern?.easyKm ?? 0;
    if (easyCount > 0 && targetEasyKm > 0) {
      shrinkQualityToFit(
        weeklyKm - longKm - benchmarkKm - targetEasyKm * unitWeight,
      );
    }

    if (easyCount > 0 && easyRemaining < easyCount * MIN_EASY_KM) {
      shrinkQualityToFit(
        weeklyKm - longKm - benchmarkKm - easyCount * MIN_EASY_KM,
      );
    }

    const perUnitKm =
      unitWeight > 0 ? Math.max(0, easyRemaining) / unitWeight : 0;

    const sessions: TrainingSession[] = [];
    const raceDay = this.findRaceDay(goal, weekStart);

    for (const { day, role } of normalizedLayout) {
      if (raceDay === day) {
        sessions.push(
          this.createSession({
            day,
            type: 'race',
            distance: goal.targetDistance,
            pace: paces.goal,
            notes: `Dia da prova: ${goal.title}. Aquecimento leve e confie no plano. Pace alvo ${this.formatPace(paces.goal)}/km.${goal.targetTime ? ` Tempo alvo: ${formatRaceTime(goal.targetTime)}.` : ''}`,
          }),
        );
        continue;
      }

      const proximity = this.raceProximity(goal, weekStart, day);

      if (proximity === 'after') {
        sessions.push(
          this.createSession({
            day,
            type: 'rest',
            distance: 0,
            pace: 0,
            notes: 'Pós-prova: descanse e comemore. Recuperação total.',
          }),
        );
        continue;
      }

      if (role === 'rest') {
        sessions.push(
          this.createSession({
            day,
            type: 'rest',
            distance: 0,
            pace: 0,
            notes: 'Descanso — recuperação também é treino.',
          }),
        );
        continue;
      }

      if (role === 'long') {
        if (proximity === 'dayBefore') {
          sessions.push(
            this.createSession({
              day,
              type: 'easy',
              distance: 4000,
              pace: paces.easy,
              notes:
                'Trote leve de 4.0km na véspera da prova, com 4 retas de 20s no final para soltar as pernas. Confie no trabalho feito.',
            }),
          );
          continue;
        }

        const { distance, notes } = this.longRunSession({
          km: longKm,
          paces,
          raceKm: goal.targetDistance / 1000,
          phase,
          weekIndex,
        });
        sessions.push(
          this.createSession({
            day,
            type: 'long_run',
            distance,
            pace: paces.easy,
            notes,
          }),
        );
        continue;
      }

      if (role === 'quality1' && benchmark) {
        sessions.push(
          this.createSession({
            day,
            type: 'benchmark',
            distance: benchmark.distanceMeters,
            pace: benchmark.pace,
            notes: benchmark.notes,
          }),
        );
        continue;
      }

      if (role === 'quality1' || role === 'quality2') {
        const workout =
          role === 'quality1' ? workouts.primary : workouts.secondary;
        if (workout) {
          sessions.push(
            this.qualitySession(day, workout, paces, isDeload, qualityScale),
          );
          continue;
        }
      }

      const isRecovery = role === 'recovery';
      const km = isRecovery ? perUnitKm * recoveryWeight : perUnitKm;
      const distance = Math.max(2000, Math.round((km * 1000) / 100) * 100);
      const pace = isRecovery ? paces.recovery : paces.easy;
      const notes = isRecovery
        ? `Recuperação de ${(distance / 1000).toFixed(1)}km bem leve (${this.formatPace(pace)}/km) — solte as pernas.`
        : `Corrida leve de ${(distance / 1000).toFixed(1)}km em ritmo de conversa (${this.formatPace(pace)}/km).`;

      sessions.push(
        this.createSession({
          day,
          type: isRecovery ? 'recovery' : 'easy',
          distance,
          pace,
          notes,
        }),
      );
    }

    const finalized = sessions.map((session) => {
      session.plannedDistance = capSessionDistanceMeters(
        session.plannedDistance,
        {
          type: session.type,
          referenceLongestKm: guardReferenceKm,
          ageMaxLongRunKm,
        },
      );

      if (
        session.notes &&
        qualityScale < 0.999 &&
        session.type === 'interval'
      ) {
        session.notes = session.notes
          .replace(
            /(\d+) repetições de ([\d.,]+)(km|m)/,
            (_match, reps: string, size: string, unit: string) =>
              `${Math.max(2, Math.round(Number(reps) * qualityScale))} repetições de ${size}${unit}`,
          )
          .replace(
            /(\d+)x([\d.,]+)m no pace/,
            (_match, reps: string, size: string) =>
              `${Math.max(1, Math.round(Number(reps) * qualityScale))}x${size}m no pace`,
          );
      }

      const zone = zoneForSessionType(session.type);
      if (!zone) return session;

      const paceText = this.formatPace(session.plannedPace);
      const pacePart = [
        'interval',
        'tempo',
        'fartlek',
        'race',
        'benchmark',
      ].includes(session.type)
        ? `${session.type === 'interval' ? 'Pace médio por tiro' : 'Pace alvo'}: ${paceText}/km.`
        : `Ritmo de conversa: ${paceText}/km.`;

      session.notes = `${session.notes} ${pacePart} ${formatZone(zone, maxHeartRate)}.`;
      return session;
    });

    fitSessionsToWeeklyCap(finalized, ageMaxWeeklyKm);
    return finalized;
  }

  private qualitySession(
    day: string,
    workout: QualityWorkout,
    paces: PaceSet,
    isDeload: boolean,
    qualityScale: number,
  ): TrainingSession {
    const totals = this.qualityTotals(workout, paces);
    const scale = (isDeload && !workout.fromHistory ? 0.6 : 1) * qualityScale;
    const mainKm = totals.mainKm * scale;
    const distance = Math.max(
      3000,
      Math.round(
        ((totals.wu + totals.extra + totals.cd + mainKm) * 1000) / 100,
      ) * 100,
    );

    const pace = this.clamp(
      Math.round(paces[workout.paceRef] + workout.paceAdjust),
      MIN_PACE,
      MAX_PACE,
    );

    let notes = workout.notes
      .replace('{pace}', this.formatPace(pace))
      .replace('{goalPace}', this.formatPace(paces.goal))
      .replace('{mainMin}', String(workout.mainMinutes ?? ''));

    if (isDeload) {
      notes = `Semana de deload — volume reduzido. ${notes}`;
    }

    notes = `Aquecimento ${totals.wu}km + ${notes} + desaquecimento ${totals.cd}km.`;

    return this.createSession({
      day,
      type: workout.type,
      distance,
      pace,
      notes,
    });
  }

  private buildWorkoutPreferences(
    pattern?: TrainingPattern,
  ): WorkoutPreferences | undefined {
    if (!pattern?.hasData) return undefined;

    const qualityTypes = (
      Object.keys(pattern.typicalQuality) as QualityRunType[]
    ).filter((type) => !!pattern.typicalQuality[type]);
    if (qualityTypes.length === 0) return undefined;

    const ranked = [...qualityTypes].sort(
      (a, b) => pattern.typeMix[b] - pattern.typeMix[a],
    );

    const typicalReps: WorkoutPreferences['typicalReps'] = {};
    const typicalMainKm: WorkoutPreferences['typicalMainKm'] = {};

    for (const type of qualityTypes) {
      const typical = pattern.typicalQuality[type];
      if (!typical) continue;

      if (typical.reps.length > 0) typicalReps[type] = typical.reps;
      typicalMainKm[type] = Math.max(1, typical.km - 3.5);
    }

    return {
      primaryType: ranked[0],
      secondaryType: ranked[1],
      typicalReps,
      typicalMainKm,
    };
  }

  private fitWorkoutsToHistory(
    workouts: { primary: QualityWorkout; secondary?: QualityWorkout },
    paces: PaceSet,
    pattern: TrainingPattern | undefined,
    level: AthleteLevel,
    phase: PlanPhase,
    isDeload: boolean,
  ): { primary: QualityWorkout; secondary?: QualityWorkout } {
    const fit = (workout?: QualityWorkout): QualityWorkout | undefined => {
      if (!workout) return undefined;
      if (workout.key.startsWith('race-specific')) return workout;

      const fromHistory = this.historyWorkoutFor(
        workout,
        pattern,
        paces,
        phase,
        isDeload,
      );
      if (fromHistory) return fromHistory;

      const typical = pattern?.typicalQuality[workout.type];
      if (!typical || typical.km <= 0) return workout;

      const cap = typical.km * 1.35;
      const pool = new Map(
        [
          ...phaseWorkoutPool(level, phase),
          ...workoutsOfType(workout.type),
        ].map((candidate) => [candidate.key, candidate]),
      );
      const entries = [...pool.values()]
        .filter((candidate) => candidate.type === workout.type)
        .map((candidate) => ({
          candidate,
          total: this.qualityTotals(candidate, paces).total,
        }));

      const selected =
        entries.find((entry) => entry.candidate.key === workout.key) ??
        entries[0];
      if (!selected) return workout;
      if (selected.total <= cap) return workout;

      const smaller = entries
        .filter((entry) => entry.total <= cap)
        .sort((a, b) => b.total - a.total)[0];

      if (smaller) return smaller.candidate;

      return entries.sort((a, b) => a.total - b.total)[0]?.candidate ?? workout;
    };

    return {
      primary: fit(workouts.primary) ?? workouts.primary,
      secondary: fit(workouts.secondary),
    };
  }

  private historyWorkoutFor(
    workout: QualityWorkout,
    pattern: TrainingPattern | undefined,
    paces: PaceSet,
    phase: PlanPhase,
    isDeload: boolean,
  ): QualityWorkout | undefined {
    if (workout.type !== 'interval') return undefined;

    const typical = pattern?.typicalQuality.interval;
    const repSet = typical?.repSets?.[0];
    if (!typical || !repSet || !typical.repPace) return undefined;

    if (typical.repPace >= paces.threshold - 10) return undefined;

    const plannedMainKm = repSet.count * repSet.sizeKm;
    if (typical.km > 0 && plannedMainKm > typical.km * 1.35) return undefined;

    return historyIntervalWorkout({ repSet, phase, deload: isDeload });
  }

  private describeTrainingPattern(
    pattern: TrainingPattern | undefined,
    layout: WeekLayout[],
    qualityCount: number,
  ): string | undefined {
    if (!pattern?.hasData) return undefined;

    const format = (days: string[]) => days.filter(Boolean).join('/');
    const qualityDays = layout
      .filter((entry) => entry.role === 'quality1' || entry.role === 'quality2')
      .map((entry) => entry.day);
    const recoveryDays = layout
      .filter((entry) => entry.role === 'recovery')
      .map((entry) => entry.day);
    const easyDays = layout
      .filter((entry) => entry.role === 'easy')
      .map((entry) => entry.day);
    const longDay = layout.find((entry) => entry.role === 'long')?.day;

    const structure = [
      qualityDays.length > 0
        ? `${qualityCount}x qualidade (${format(qualityDays)})`
        : undefined,
      recoveryDays.length > 0
        ? `regenerativo ${format(recoveryDays)}`
        : undefined,
      easyDays.length > 0 ? `leve ${format(easyDays)}` : undefined,
      longDay ? `longão ${longDay}` : undefined,
    ]
      .filter((part): part is string => !!part)
      .join(', ');

    const historicalQuality = pattern.preferredQualityDays;
    const adjusted =
      historicalQuality.length > 0 &&
      qualityDays.some((day) => !historicalQuality.includes(day));

    const base = `Seu histórico mostra cerca de ${pattern.runsPerWeek}x corrida por semana e longão${pattern.preferredLongRunDay ? ` em ${pattern.preferredLongRunDay}` : 's'}. Mantive sua estrutura: ${structure}.`;

    if (adjusted) {
      return `${base} Ajustei os dias de qualidade (seu histórico: ${format(historicalQuality)}) para garantir recuperação entre os estímulos.`;
    }

    return base;
  }

  private describePlanBasis(
    profile: AthleteProfile,
    options?: ConservativeBaseOptions,
  ): string | undefined {
    if (options?.conservativeBase) {
      return 'Como sua idade não permite a Sessão de benchmark, seu Plano foi gerado com a base conservadora da sua faixa de idade.';
    }

    const recent = profile.recentForm;
    const verifiedPace = profile.verifiedBenchmark?.pace;
    const verifiedNote = verifiedPace
      ? ` Benchmark de 3 km verificado: ${this.formatPace(verifiedPace)}/km.`
      : '';

    if (recent?.hasData) {
      return `Plano calibrado pelas suas últimas ${recent.weeks} semanas de treino (${recent.weeklyKm} km/semana, longão de ${recent.longestKm} km, ${recent.runs} corridas).${verifiedNote}`;
    }

    if (verifiedPace) {
      return `Sem corridas nas últimas 3 semanas: o plano parte do Benchmark de 3 km verificado (${this.formatPace(verifiedPace)}/km) e das suas escolhas, com progressão conservadora.`;
    }

    return 'Sem corridas recentes: o plano parte da base conservadora do seu nível, com progressão conservadora.';
  }

  private longRunSession(opts: {
    km: number;
    paces: PaceSet;
    raceKm: number;
    phase: PlanPhase;
    weekIndex: number;
  }): { distance: number; notes: string } {
    const { km, paces, raceKm, phase, weekIndex } = opts;
    const distance = Math.max(0, Math.round((km * 1000) / 100) * 100);
    const easyStr = this.formatPace(paces.easy);
    const goalStr = this.formatPace(paces.goal);
    const distKm = (distance / 1000).toFixed(1);

    if (distance === 0) {
      return {
        distance,
        notes: 'Descanso — recuperação também é treino.',
      };
    }

    const canBlock =
      (phase === 'build' || phase === 'peak') && distance >= 10000;
    const hasBlock = canBlock && weekIndex % 2 === 0;

    if (hasBlock && raceKm <= 11) {
      const blockKm = Math.min(3, Math.round(distance * 0.25) / 1000) * 1;
      const block = Math.max(2, Math.round(blockKm * 10) / 10);
      return {
        distance,
        notes: `Longão de ${distKm}km em ritmo de conversa (${easyStr}/km). Últimos ${block.toFixed(1)}km no pace da prova (${goalStr}/km).`,
      };
    }

    if (hasBlock && raceKm <= 22) {
      const block = Math.max(3, Math.round(km * 0.25 * 10) / 10);
      return {
        distance,
        notes: `Longão de ${distKm}km em ritmo de conversa (${easyStr}/km), com 2x${block.toFixed(1)}km no pace da prova (${goalStr}/km) e 1km leve entre os blocos.`,
      };
    }

    if (hasBlock && raceKm > 22) {
      const block = Math.max(5, Math.round(km * 0.3 * 10) / 10);
      return {
        distance,
        notes: `Longão de ${distKm}km em ritmo de conversa (${easyStr}/km). Bloco final de ${block.toFixed(1)}km no pace da prova (${goalStr}/km).`,
      };
    }

    return {
      distance,
      notes: `Longão de ${distKm}km em ritmo de conversa (${easyStr}/km). Progressivo: comece bem leve e feche um pouco mais forte.`,
    };
  }

  private createSession(opts: {
    day: string;
    type: string;
    distance: number;
    pace: number;
    notes: string;
  }): TrainingSession {
    const isRest = opts.type === 'rest';
    const distance = Number.isFinite(opts.distance)
      ? Math.max(0, opts.distance)
      : 0;
    const pace = isRest
      ? 0
      : this.clamp(
          Number.isFinite(opts.pace) && opts.pace > 0 ? opts.pace : MIN_PACE,
          MIN_PACE,
          MAX_PACE,
        );

    return this.sessionRepository.create({
      day: opts.day,
      dayOrder: DAY_ORDER[opts.day] ?? 0,
      type: opts.type,
      plannedDistance: distance,
      plannedPace: Math.round(pace),
      notes: opts.notes,
      completed: false,
    });
  }

  private buildBenchmarkSession(
    composition: BenchmarkComposition,
    paces: PaceSet,
  ): { distanceMeters: number; pace: number; notes: string } {
    return {
      distanceMeters: Math.round(composition.totalKm * 1000),
      pace: paces.interval,
      notes: `Sessão de benchmark: ${this.formatKm(composition.warmupKm)} km de aquecimento leve + ${this.formatKm(composition.strongKm)} km fortes no pace de intervalo + ${this.formatKm(composition.cooldownKm)} km de desaquecimento leve.`,
    };
  }

  private buildWeekLayout(opts: {
    runDays: string[];
    longRunDay: string;
    daysPerWeek: number;
    weekIndex: number;
    qualityCount: number;
    pattern?: TrainingPattern;
  }): WeekLayout[] {
    const {
      runDays,
      longRunDay,
      daysPerWeek,
      weekIndex,
      qualityCount,
      pattern,
    } = opts;

    let trainingDays = Array.from(
      new Set([...runDays, longRunDay].filter((d) => d in DAY_ORDER)),
    ).sort((a, b) => DAY_ORDER[a] - DAY_ORDER[b]);

    if (trainingDays.length > daysPerWeek) {
      const removable = trainingDays.filter((d) => d !== longRunDay);
      const toRemove = trainingDays.length - daysPerWeek;
      const seed = weekIndex * 7;
      for (let i = 0; i < toRemove && removable.length > 0; i++) {
        const idx = (seed + i) % removable.length;
        trainingDays = trainingDays.filter((d) => d !== removable[idx]);
        removable.splice(idx, 1);
      }
      trainingDays.sort((a, b) => DAY_ORDER[a] - DAY_ORDER[b]);
    }

    const candidates = trainingDays.filter((d) => d !== longRunDay);
    const dist = (a: string, b: string) =>
      Math.min(
        (DAY_ORDER[a] - DAY_ORDER[b] + 7) % 7,
        (DAY_ORDER[b] - DAY_ORDER[a] + 7) % 7,
      );

    const qualityPreference = (day: string) =>
      pattern?.qualityDayRate[day] ?? 0;
    const runPreference = (day: string) => pattern?.weekdayRate[day] ?? 0;

    const pickQualityDay = (
      pool: string[],
      base: string,
      used: Set<string>,
      forbidden: string[] = [],
    ): string | undefined => {
      const eligible = pool.filter(
        (day) =>
          !used.has(day) && !forbidden.includes(day) && dist(day, base) >= 2,
      );
      const fallback = pool.filter(
        (day) => !used.has(day) && !forbidden.includes(day),
      );
      const options = eligible.length > 0 ? eligible : fallback;

      return [...options].sort((a, b) => {
        const preferenceGap = qualityPreference(b) - qualityPreference(a);
        if (preferenceGap !== 0) return preferenceGap;

        const spacingGap =
          Math.abs(dist(a, base) - 3) - Math.abs(dist(b, base) - 3);
        if (spacingGap !== 0) return spacingGap;

        return DAY_ORDER[a] - DAY_ORDER[b];
      })[0];
    };

    const used = new Set<string>([longRunDay]);
    const quality1 =
      pickQualityDay(candidates, longRunDay, used) ?? candidates[0];

    let quality2: string | undefined;
    if (qualityCount >= 2 && candidates.length >= 2) {
      quality2 = pickQualityDay(candidates, quality1, used, [quality1]);
    }

    used.add(quality1);
    if (quality2) used.add(quality2);

    const adjacencyBase = quality2 ?? quality1;
    const recovery = candidates
      .filter(
        (day) =>
          !used.has(day) &&
          (dist(day, longRunDay) === 1 || dist(day, adjacencyBase) === 1),
      )
      .sort((a, b) => {
        const rankA = dist(a, longRunDay) === 1 ? 0 : 1;
        const rankB = dist(b, longRunDay) === 1 ? 0 : 1;
        if (rankA !== rankB) return rankA - rankB;

        const preferenceGap = runPreference(b) - runPreference(a);
        if (preferenceGap !== 0) return preferenceGap;

        return DAY_ORDER[a] - DAY_ORDER[b];
      })[0];

    const layout: WeekLayout[] = ALL_DAY_SHORTS.map((day) => {
      if (!trainingDays.includes(day)) return { day, role: 'rest' as const };
      if (day === longRunDay) return { day, role: 'long' as const };
      if (day === quality1) return { day, role: 'quality1' as const };
      if (quality2 && day === quality2) {
        return { day, role: 'quality2' as const };
      }
      if (recovery && day === recovery) {
        return { day, role: 'recovery' as const };
      }
      return { day, role: 'easy' as const };
    });

    return layout;
  }

  private qualityTotals(workout: QualityWorkout, paces: PaceSet) {
    const mainKm = this.workoutMainKm(workout, paces);

    let wu = 2;
    let cd = 1.5;
    let extra = 0;

    if (workout.type === 'fartlek' || workout.key === 'easy-strides') {
      wu = 1.5;
      cd = 1;
    }

    if (workout.type === 'interval') {
      extra = mainKm <= 5 ? mainKm * 0.5 : mainKm * 0.25;
    }

    if (workout.type === 'tempo' && workout.label.startsWith('2x')) {
      extra = 0.5;
    }

    return { wu, cd, extra, mainKm, total: wu + cd + extra + mainKm };
  }

  private workoutMainKm(workout: QualityWorkout, paces: PaceSet): number {
    if (workout.mainKm !== undefined) return workout.mainKm;

    if (workout.mainMinutes !== undefined) {
      return (workout.mainMinutes * 60) / paces[workout.paceRef];
    }

    if (workout.hardMinutes !== undefined) {
      return (
        (workout.hardMinutes * 60) / paces.interval +
        (workout.hardMinutes * 60) / paces.easy
      );
    }

    return 4;
  }

  private isBenchmarkInconsistentMaintained(
    goal: Goal,
    profile: AthleteProfile,
  ): boolean {
    if (goal.threeKmVerifiedAt || !(goal.threeKmTime > 0)) return false;
    if (profile.level !== 'beginner' && profile.level !== 'novice') {
      return false;
    }
    const runEfforts = (profile.recentBestEfforts ?? []).filter(
      (effort) => effort.source !== 'benchmark',
    );
    const reference = selectReferencePerformance(runEfforts);
    if (!reference) return false;
    const equivalent3Km = resolveThreeKmEquivalent(reference.vdot);
    if (equivalent3Km === undefined) return false;
    return assessBenchmarkConsistency(goal.threeKmTime, equivalent3Km)
      .inconsistent;
  }

  private buildPaces(
    goal: Goal,
    profile: AthleteProfile,
    totalWeeks: number,
    options?: ConservativeBaseOptions,
  ): { paces: PaceSet; assessment?: RaceTargetAssessment } {
    if (options?.conservativeBase) {
      const fallback = fallbackPacesForLevel(profile.level, {
        targetDistanceMeters: goal.targetDistance,
        targetTime: goal.targetTime,
        totalWeeks,
      });
      return {
        paces: fallback.paces,
        assessment: fallback.assessment,
      };
    }

    const runEfforts = (profile.recentBestEfforts ?? []).filter(
      (effort) => effort.source !== 'benchmark',
    );
    const verifiedBenchmark =
      profile.verifiedBenchmark ??
      (goal.threeKmVerifiedAt && goal.threeKmTime > 0
        ? {
            time: goal.threeKmTime,
            pace: Math.round((goal.threeKmTime / 3) * 10) / 10,
            level: profile.level,
            verifiedAt: new Date(goal.threeKmVerifiedAt).toISOString(),
          }
        : undefined);

    const benchmarkInconsistentMaintained =
      this.isBenchmarkInconsistentMaintained(goal, profile);

    const resolved = resolvePlanPaces({
      level: profile.level,
      targetDistanceMeters: goal.targetDistance,
      targetTime: goal.targetTime,
      totalWeeks,
      recentFormHasData: !!profile.recentForm?.hasData,
      runBestEfforts: runEfforts,
      verifiedBenchmark: verifiedBenchmark
        ? {
            timeSeconds: verifiedBenchmark.time,
            verifiedAt: verifiedBenchmark.verifiedAt,
          }
        : null,
      benchmarkInconsistentMaintained,
      easyPaceDemonstrated: profile.pattern?.easyPace,
    });

    return {
      paces: resolved.paces,
      assessment: resolved.assessment,
    };
  }

  private describeRaceTarget(
    assessment: RaceTargetAssessment,
    totalWeeks: number,
  ): string {
    const target = formatRaceTime(assessment.targetTime);
    const predicted = formatRaceTime(assessment.predictedTime);
    const targetPace = this.formatPace(assessment.targetPace);
    const predictedPace = this.formatPace(assessment.predictedPace);
    const weeks = `${totalWeeks} semana${totalWeeks > 1 ? 's' : ''}`;

    if (assessment.verdict === 'conservadora') {
      return `Meta de tempo: ${target} (${targetPace}/km). Seu potencial atual estimado é ${predicted} (${predictedPace}/km) — meta conservadora, com folga para executar bem.`;
    }

    if (assessment.verdict === 'realista') {
      return `Meta de tempo: ${target} (${targetPace}/km). Seu potencial atual estimado é ${predicted} (${predictedPace}/km) — meta realista para as ${weeks} de plano.`;
    }

    const need = Math.round(assessment.requiredImprovement * 100);
    const cap = Math.round(assessment.maxImprovement * 100);
    const realisticPace = this.formatPace(assessment.realisticPace);

    if (assessment.verdict === 'agressiva') {
      return `Meta de tempo: ${target} (${targetPace}/km) é agressiva: exige cerca de ${need}% de melhora, acima do ganho esperado para o seu nível (~${cap}% em ${weeks}). O plano vai trabalhar no pace realista de ${realisticPace}/km e o coach acompanha sua evolução.`;
    }

    return `Meta de tempo: ${target} (${targetPace}/km) está fora do alcance para este ciclo: exige cerca de ${need}% de melhora contra ~${cap}% esperados em ${weeks} (potencial atual: ${predicted} / ${predictedPace}/km). O plano usará o pace realista de ${realisticPace}/km — reavalie a meta depois dos próximos testes.`;
  }

  private resolveRunDays(goal: Goal, pattern?: TrainingPattern): string[] {
    const days = (goal.runDays ?? [])
      .map((d) => FULL_TO_SHORT[d] ?? d)
      .filter((d) => d in DAY_ORDER);

    let resolved: string[];

    if (days.length > 0) {
      resolved = Array.from(new Set(days));
    } else {
      const preferred = (pattern?.preferredRunDays ?? []).filter(
        (d) => d in DAY_ORDER,
      );
      resolved =
        preferred.length > 0
          ? preferred
          : this.defaultRunDays(goal.daysPerWeek);
    }

    const longDay = goal.longRunDay
      ? (FULL_TO_SHORT[goal.longRunDay] ?? goal.longRunDay)
      : undefined;

    if (
      longDay &&
      longDay in DAY_ORDER &&
      !resolved.includes(longDay) &&
      resolved.length < 7
    ) {
      resolved = [...resolved, longDay];
    }

    return resolved;
  }

  private defaultRunDays(daysPerWeek?: number): string[] {
    const desired = Math.max(2, Math.min(Math.round(daysPerWeek ?? 4), 7));
    const templates: Record<number, string[]> = {
      2: ['Ter', 'Sáb'],
      3: ['Seg', 'Qua', 'Sáb'],
      4: ['Seg', 'Ter', 'Qui', 'Sex'],
      5: ['Seg', 'Ter', 'Qua', 'Qui', 'Sex'],
      6: ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'],
      7: [...ALL_DAY_SHORTS],
    };

    return templates[desired] ?? templates[4];
  }

  private resolveLongRunDay(
    goal: Goal,
    runDays: string[],
    pattern?: TrainingPattern,
  ): string {
    const longDay = goal.longRunDay
      ? (FULL_TO_SHORT[goal.longRunDay] ?? goal.longRunDay)
      : undefined;

    if (longDay && longDay in DAY_ORDER) return longDay;

    const preferred = pattern?.preferredLongRunDay;
    if (preferred && preferred in DAY_ORDER) {
      if ((goal.runDays ?? []).length === 0 || runDays.includes(preferred)) {
        return preferred;
      }
    }

    if (runDays.includes('Sáb')) return 'Sáb';
    if (runDays.includes('Dom')) return 'Dom';
    return runDays[runDays.length - 1];
  }

  private resolveDaysPerWeek(
    goal: Goal,
    runDays: string[],
    pattern?: TrainingPattern,
  ): number {
    const formDays = (goal.runDays ?? []).filter((d) => {
      const short = FULL_TO_SHORT[d] ?? d;
      return short in DAY_ORDER;
    }).length;

    let days: number;

    if (formDays > 0) {
      days = formDays;
    } else if (pattern?.hasData && pattern.runsPerWeek > 0) {
      days = Math.round(pattern.runsPerWeek);
    } else if (goal.daysPerWeek && goal.daysPerWeek > 0) {
      days = goal.daysPerWeek;
    } else {
      days = runDays.length;
    }

    return Math.max(2, Math.min(days, 7));
  }

  private qualitySessionsPerWeek(
    level: AthleteLevel,
    runDays: string[],
    pattern?: TrainingPattern,
    age?: number,
  ): number {
    const cap = runDays.length <= 3 ? 1 : 2;

    let result: number;
    if (level === 'beginner') {
      result = 1;
    } else {
      const historical =
        pattern?.hasData && pattern.qualityPerWeek > 0
          ? Math.round(pattern.qualityPerWeek)
          : undefined;

      const fallback = level === 'novice' ? 1 : 2;
      const desired = historical ?? fallback;

      result = Math.max(1, Math.min(cap, desired));
    }

    const adjustment = planAgeAdjustment(age);
    if (adjustment?.maxQualitySessions !== undefined) {
      result = Math.min(result, adjustment.maxQualitySessions);
    }

    return result;
  }

  private raceProximity(
    goal: Goal,
    weekStart: Date,
    day: string,
  ): 'before' | 'dayBefore' | 'after' {
    const race = new Date(goal.targetDate);
    race.setHours(0, 0, 0, 0);

    const date = new Date(weekStart);
    date.setDate(date.getDate() + (DAY_ORDER[day] ?? 0));
    date.setHours(0, 0, 0, 0);

    const diffDays = Math.round(
      (date.getTime() - race.getTime()) / (24 * 60 * 60 * 1000),
    );

    if (diffDays === -1) return 'dayBefore';
    if (diffDays > 0) return 'after';
    return 'before';
  }

  private findRaceDay(goal: Goal, weekStart: Date): string | undefined {
    const race = new Date(goal.targetDate);
    const start = new Date(weekStart);
    const end = new Date(weekStart);
    end.setDate(end.getDate() + 7);

    if (race < start || race >= end) return undefined;
    return ALL_DAY_SHORTS[race.getDay()];
  }

  private getWeekStart(date: Date): Date {
    const start = new Date(date);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    start.setHours(0, 0, 0, 0);
    return start;
  }

  private clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
  }

  private formatPace(secondsPerKm: number): string {
    const safe = this.clamp(Math.round(secondsPerKm), MIN_PACE, MAX_PACE);
    const min = Math.floor(safe / 60);
    const sec = safe % 60;
    return `${min}:${sec.toString().padStart(2, '0')}`;
  }

  private toPlanReviewSession(session: TrainingSession): PlanReviewSession {
    return {
      day: session.day,
      type: session.type,
      km: Math.round((session.plannedDistance / 1000) * 10) / 10,
      paceSegKm: Math.round(session.plannedPace),
    };
  }

  private schedulePlanAnnotationBackfill(plan: TrainingPlan): void {
    if (plan.kind === 'benchmark') return;
    if (!this.aiService.isConfigured()) return;
    if (plan.focus || plan.coachNotes) return;

    this.backfillPlanReview(plan).catch((err) =>
      console.error('Erro ao completar anotação do plano com IA:', err),
    );
  }

  private async backfillPlanReview(plan: TrainingPlan): Promise<void> {
    if (!plan.goalId) return;
    if (!(await this.aiProviderState.tryStartPlanReview(plan.id))) return;

    const goal = await this.goalRepository.findOne({
      where: { id: plan.goalId, userId: plan.userId },
    });
    if (!goal) return;

    const now = new Date();
    const profile = await this.athleteProfileService.build(
      plan.userId,
      goal,
      now,
      { recentOnly: true },
    );
    const recentActivities = await this.recentActivitiesFor(plan.userId, now);
    const recentActivitySummary = buildRecentActivitySummary({
      activities: recentActivities,
      profile,
      now,
    });

    const remainingWeeks = Math.max(
      Math.ceil(
        (new Date(goal.targetDate).getTime() -
          new Date(plan.weekStart).getTime()) /
          WEEK_MS,
      ),
      1,
    );
    const { paces, assessment } = this.buildPaces(
      goal,
      profile,
      remainingWeeks,
    );

    const sessions = plan.sessions ?? [];
    const week: PlanReviewWeek = {
      weekStart: plan.weekStart,
      phase: null,
      weeklyKm: Math.round(sumPlannedVolumeMeters(sessions) / 1000),
      longKm:
        Math.round(
          (sessions.reduce(
            (longest, session) =>
              session.type === 'rest'
                ? longest
                : Math.max(longest, session.plannedDistance ?? 0),
            0,
          ) /
            1000) *
            10,
        ) / 10,
      workouts: [],
      sessions: sessions.map((session) => this.toPlanReviewSession(session)),
    };

    const context = buildPlanReviewContext(
      goal,
      profile,
      paces,
      assessment,
      undefined,
      [week],
      recentActivitySummary,
    );

    const review = await this.aiService.generatePlanReview(context);
    if (!review) return;

    const annotations = buildPlanAnnotations({
      review,
      plans: [plan],
      weekOneNotes: [],
    });

    await this.applyPlanAnnotations(annotations);
  }

  private async applyPlanAnnotations(
    annotations: PlanAnnotations,
  ): Promise<void> {
    for (const annotation of annotations.plans) {
      await this.planRepository.update(annotation.planId, annotation.patch);
    }

    for (const annotation of annotations.sessions) {
      await this.sessionRepository.update(
        annotation.sessionId,
        annotation.patch,
      );
    }
  }

  private async enrichPlanWithAi(
    goal: Goal,
    profile: AthleteProfile,
    paces: PaceSet,
    plans: TrainingPlan[],
    summaries: PlanReviewWeek[],
    assessment?: RaceTargetAssessment,
    targetNote?: string,
    patternNote?: string,
  ) {
    if (!this.aiService.isConfigured() || plans.length === 0) return;

    const now = new Date();
    const recentActivities = await this.recentActivitiesFor(goal.userId, now);
    const recentActivitySummary = buildRecentActivitySummary({
      activities: recentActivities,
      profile,
      now,
    });
    const context = buildPlanReviewContext(
      goal,
      profile,
      paces,
      assessment,
      patternNote,
      summaries,
      recentActivitySummary,
    );

    const review = await this.aiService.generatePlanReview(context);
    if (!review) return;

    const annotations = buildPlanAnnotations({
      review,
      plans,
      weekOneNotes: [patternNote, targetNote],
    });

    await this.applyPlanAnnotations(annotations);
  }

  // ---------------------------------------------------------------------------
  // Calibração do plano (F07-T05)
  // ---------------------------------------------------------------------------

  async getCalibration(
    userId: string,
    now: Date = new Date(),
  ): Promise<PlanCalibrationView> {
    const { goal, plans, week1 } = await this.resolveCalibrationContext(userId);
    if (!goal || !week1) {
      return {
        state: 'no_plan',
        weekStart: null,
        missingEvidence: null,
        applicable: false,
        calibration: null,
      };
    }

    const weekStart = formatLocalCalibrationDate(week1.weekStart);
    const weekOneStart = parseCalibrationLocalDate(week1.weekStart);
    if (now.getTime() < weekOneStart.getTime()) {
      return {
        state: 'not_started',
        weekStart,
        missingEvidence: null,
        applicable: false,
        calibration: null,
      };
    }

    const row = await this.findCalibrationRow(week1.id, userId);
    if (row) {
      if (row.status === 'partial') {
        const weekOneEnd = new Date(weekOneStart.getTime());
        weekOneEnd.setDate(weekOneEnd.getDate() + 7);
        if (now.getTime() >= weekOneEnd.getTime()) {
          return this.finalizeCalibration({
            row,
            userId,
            goal,
            plans,
            week1,
            weekStart,
            now,
          });
        }
        return this.refreshPartialCalibration({
          row,
          userId,
          goal,
          plans,
          week1,
          weekStart,
          now,
        });
      }

      return this.viewForCalibrationRow(
        row,
        weekStart,
        this.isCalibrationApplicable(row, plans, week1, now),
      );
    }

    const evidenceOptions = this.calibrationEvidenceOptions(goal);
    const missingEvidence = buildCalibrationMissingEvidence(
      week1.sessions,
      evidenceOptions,
    );
    if (!hasCalibrationEvidence(week1.sessions, evidenceOptions)) {
      return {
        state: 'not_enough_evidence',
        weekStart,
        missingEvidence,
        applicable: false,
        calibration: null,
      };
    }

    const planId = week1.id;
    if (!(await this.tryAcquireCalibrationLock(planId))) {
      const concurrent = await this.findCalibrationRow(planId, userId);
      if (concurrent) {
        return this.viewForCalibrationRow(
          concurrent,
          weekStart,
          this.isCalibrationApplicable(concurrent, plans, week1, now),
        );
      }
      return {
        state: 'failed',
        weekStart,
        missingEvidence: null,
        applicable: false,
        calibration: null,
      };
    }

    try {
      const weekOneEnd = new Date(weekOneStart.getTime());
      weekOneEnd.setDate(weekOneEnd.getDate() + 7);
      const finalize = now.getTime() >= weekOneEnd.getTime();
      const generated = await this.generateCalibrationRow({
        existing: null,
        userId,
        goal,
        plans,
        week1,
        now,
        finalize,
      });
      return this.viewForCalibrationRow(
        generated,
        weekStart,
        this.isCalibrationApplicable(generated, plans, week1, now),
      );
    } finally {
      await this.releaseCalibrationLock(planId);
    }
  }

  async retryCalibration(
    userId: string,
    now: Date = new Date(),
  ): Promise<PlanCalibrationView> {
    const { goal, plans, week1 } = await this.resolveCalibrationContext(userId);
    if (!goal || !week1) {
      return {
        state: 'no_plan',
        weekStart: null,
        missingEvidence: null,
        applicable: false,
        calibration: null,
      };
    }

    const weekStart = formatLocalCalibrationDate(week1.weekStart);
    const weekOneStart = parseCalibrationLocalDate(week1.weekStart);
    if (now.getTime() < weekOneStart.getTime()) {
      return {
        state: 'not_started',
        weekStart,
        missingEvidence: null,
        applicable: false,
        calibration: null,
      };
    }

    const row = await this.findCalibrationRow(week1.id, userId);
    if (
      row &&
      (row.status === 'final' ||
        row.status === 'applied' ||
        row.status === 'rejected')
    ) {
      return this.viewForCalibrationRow(
        row,
        weekStart,
        this.isCalibrationApplicable(row, plans, week1, now),
      );
    }

    const evidenceOptions = this.calibrationEvidenceOptions(goal);
    const missingEvidence = buildCalibrationMissingEvidence(
      week1.sessions,
      evidenceOptions,
    );
    if (!row && !hasCalibrationEvidence(week1.sessions, evidenceOptions)) {
      return {
        state: 'not_enough_evidence',
        weekStart,
        missingEvidence,
        applicable: false,
        calibration: null,
      };
    }

    const planId = week1.id;
    if (!(await this.tryAcquireCalibrationLock(planId))) {
      if (row) {
        return this.viewForCalibrationRow(
          row,
          weekStart,
          this.isCalibrationApplicable(row, plans, week1, now),
        );
      }
      return {
        state: 'failed',
        weekStart,
        missingEvidence: null,
        applicable: false,
        calibration: null,
      };
    }

    try {
      const weekOneEnd = new Date(weekOneStart.getTime());
      weekOneEnd.setDate(weekOneEnd.getDate() + 7);
      const finalize = now.getTime() >= weekOneEnd.getTime();
      const generated = await this.generateCalibrationRow({
        existing: row,
        userId,
        goal,
        plans,
        week1,
        now,
        finalize,
      });
      return this.viewForCalibrationRow(
        generated,
        weekStart,
        this.isCalibrationApplicable(generated, plans, week1, now),
      );
    } finally {
      await this.releaseCalibrationLock(planId);
    }
  }

  async decideCalibration(
    userId: string,
    calibrationId: string,
    decision: unknown,
    reason?: unknown,
    now: Date = new Date(),
  ): Promise<PlanCalibrationView> {
    if (!isCalibrationUuid(calibrationId)) {
      throw new NotFoundException({
        code: 'CALIBRATION_NOT_FOUND',
        message: 'Calibração do plano não encontrada.',
      });
    }

    const saved = await this.planCalibrationRepository.manager.transaction(
      async (manager) => {
        const repository = manager.getRepository(PlanCalibration);
        const locked = await repository.findOne({
          where: { id: calibrationId, userId },
          lock: { mode: 'pessimistic_write' },
        });

        if (!locked) {
          throw new NotFoundException({
            code: 'CALIBRATION_NOT_FOUND',
            message: 'Calibração do plano não encontrada.',
          });
        }

        const validated = this.validateCalibrationDecision(decision, reason);

        if (locked.status === 'applied' || locked.status === 'rejected') {
          throw new BadRequestException({
            code: 'CALIBRATION_DECIDED',
            message: 'Esta Calibração do plano já foi decidida.',
          });
        }

        if (
          (locked.status !== 'partial' && locked.status !== 'final') ||
          !locked.content
        ) {
          throw new BadRequestException({
            code: 'CALIBRATION_NOT_READY',
            message:
              'Esta Calibração do plano ainda não tem uma proposta para decidir.',
          });
        }

        if (validated.decision === 'applied') {
          return this.applyCalibrationInTransaction(
            manager,
            repository,
            locked,
            userId,
            now,
          );
        }

        const { goal, plans, week1 } =
          await this.resolveCalibrationContext(userId);
        if (
          !goal ||
          !week1 ||
          week1.id !== locked.planId ||
          !this.hasCalibrationTargetSession(plans, week1, now)
        ) {
          throw this.calibrationNotApplicable();
        }

        locked.status = 'rejected';
        locked.decisionReason = validated.reason;
        locked.decidedAt = now;
        return repository.save(locked);
      },
    );

    return this.viewForCalibrationRow(
      saved,
      formatLocalCalibrationDate(saved.weekStart),
      false,
    );
  }

  private calibrationNotApplicable(): BadRequestException {
    return new BadRequestException({
      code: 'CALIBRATION_NOT_APPLICABLE',
      message:
        'Esta Calibração do plano não está mais disponível para decisão.',
    });
  }

  private async applyCalibrationInTransaction(
    manager: EntityManager,
    calibrationRepository: Repository<PlanCalibration>,
    locked: PlanCalibration,
    userId: string,
    now: Date,
  ): Promise<PlanCalibration> {
    const goal = await findActiveGoal(this.goalRepository, userId);
    if (!goal) throw this.calibrationNotApplicable();

    const planRepository = manager.getRepository(TrainingPlan);
    const sessionRepository = manager.getRepository(TrainingSession);

    const listed = await planRepository.find({
      where: { userId, goalId: goal.id },
      order: { weekStart: 'ASC' },
    });
    const ordered = orderedActiveGoalPlans(listed, goal);
    if (ordered.length === 0) throw this.calibrationNotApplicable();
    if (ordered[0].id !== locked.planId) {
      throw this.calibrationNotApplicable();
    }

    const lockedPlans: TrainingPlan[] = [];
    for (const listedPlan of ordered) {
      const plan = await planRepository.findOne({
        where: { id: listedPlan.id, userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!plan) throw this.calibrationNotApplicable();
      lockedPlans.push(plan);
    }
    const plans = orderedActiveGoalPlans(lockedPlans, goal);
    if (plans.length !== ordered.length || plans[0]?.id !== locked.planId) {
      throw this.calibrationNotApplicable();
    }

    for (const plan of plans) {
      const sessions = await sessionRepository.find({
        where: { planId: plan.id },
        order: { dayOrder: 'ASC' },
      });
      plan.sessions = sessions;
    }

    const week1 = plans[0];
    if (!week1 || !this.hasCalibrationTargetSession(plans, week1, now)) {
      throw this.calibrationNotApplicable();
    }

    // Sessões/planos alvo que sumiram ou mudaram de dono desde a proposta
    // tornam a Calibração inaplicável; mudanças de conteúdo são recalculadas
    // no estado atual logo abaixo.
    const proposal = locked.content;
    if (!proposal) {
      throw new BadRequestException({
        code: 'CALIBRATION_NOT_READY',
        message:
          'Esta Calibração do plano ainda não tem uma proposta para decidir.',
      });
    }
    for (const week of proposal.changes?.weeks ?? []) {
      const plan = plans.find(
        (item) =>
          formatLocalCalibrationDate(item.weekStart) ===
          formatLocalCalibrationDate(week.weekStart),
      );
      if (!plan) throw this.calibrationNotApplicable();
      const sessionIds = new Set(
        (plan.sessions ?? []).map((session) => session.id),
      );
      if (week.sessions.some((session) => !sessionIds.has(session.sessionId))) {
        throw this.calibrationNotApplicable();
      }
    }

    const draft = await this.prepareCalibrationDraft(
      userId,
      goal,
      plans,
      week1,
      now,
    );
    const content = this.buildCalibrationContentFromProfile(
      draft.profile,
      goal,
      plans,
      week1,
      now,
    );
    const age = draft.profile.age;

    const touched: Array<{
      plan: TrainingPlan;
      finalSessions: TrainingSession[];
      changedSessions: TrainingSession[];
    }> = [];

    for (const plan of plans) {
      const hasTargetSessions = (plan.sessions ?? []).some((session) =>
        isCalibrationTargetSession(plan, session, week1.weekStart, now),
      );
      if (!hasTargetSessions) continue;

      const weekDiff = content.changes.weeks.find(
        (week) =>
          formatLocalCalibrationDate(week.weekStart) ===
          formatLocalCalibrationDate(plan.weekStart),
      );
      const application = applyCalibrationDiffToPlan(
        {
          weekStart: plan.weekStart,
          frozenAt: calibrationPlanFrozenAt(plan),
        },
        plan.sessions ?? [],
        weekDiff,
      );
      if (application.missingSessionIds.length > 0) {
        throw this.calibrationNotApplicable();
      }
      for (const changed of application.changedSessions) {
        this.assertDistanceForAge(changed, false, age);
      }
      this.assertWeekAgeLimits(application.sessions, age);
      if (application.changedSessions.length > 0) {
        touched.push({
          plan,
          finalSessions: application.sessions,
          changedSessions: application.changedSessions,
        });
      }
    }

    for (const item of touched) {
      await sessionRepository.save(item.changedSessions);
      await this.savePlannedWeeklyKm(manager, item.plan, item.finalSessions);
    }

    locked.status = 'applied';
    locked.decisionReason = null;
    locked.decidedAt = now;
    return calibrationRepository.save(locked);
  }

  private async resolveCalibrationContext(userId: string): Promise<{
    goal: Goal | null;
    plans: TrainingPlan[];
    week1: TrainingPlan | null;
  }> {
    const goal = await findActiveGoal(this.goalRepository, userId);
    if (!goal) return { goal: null, plans: [], week1: null };

    const found = await this.planRepository.find({
      where: { userId, goalId: goal.id },
      relations: ['sessions'],
      order: { weekStart: 'ASC' },
    });
    const plans = orderedActiveGoalPlans(found, goal);

    return { goal, plans, week1: plans[0] ?? null };
  }

  private calibrationEvidenceOptions(goal: Goal) {
    return { benchmarkBeforePlan: !!goal.benchmarkBeforePlan };
  }

  private findCalibrationRow(
    planId: string,
    userId: string,
  ): Promise<PlanCalibration | null> {
    return this.planCalibrationRepository.findOne({
      where: { planId, userId },
    });
  }

  private hasCalibrationTargetSession(
    plans: TrainingPlan[],
    week1: TrainingPlan,
    now: Date,
  ): boolean {
    return plans.some((plan) =>
      (plan.sessions ?? []).some((session) =>
        isCalibrationTargetSession(plan, session, week1.weekStart, now),
      ),
    );
  }

  private isCalibrationApplicable(
    row: PlanCalibration,
    plans: TrainingPlan[],
    week1: TrainingPlan,
    now: Date,
  ): boolean {
    if (row.status !== 'partial' && row.status !== 'final') return false;
    return this.hasCalibrationTargetSession(plans, week1, now);
  }

  private viewForCalibrationRow(
    row: PlanCalibration,
    weekStart: string,
    applicable: boolean,
  ): PlanCalibrationView {
    return {
      state: row.status,
      weekStart,
      missingEvidence: null,
      applicable,
      calibration: {
        id: row.id,
        weekStart: row.weekStart,
        status: row.status,
        generatedAt: row.generatedAt
          ? new Date(row.generatedAt).toISOString()
          : null,
        finalizedAt: row.finalizedAt
          ? new Date(row.finalizedAt).toISOString()
          : null,
        content: row.content ?? null,
        decision:
          row.decidedAt &&
          (row.status === 'applied' || row.status === 'rejected')
            ? {
                decision: row.status,
                reason: row.decisionReason ?? null,
                decidedAt: new Date(row.decidedAt).toISOString(),
              }
            : null,
      },
    };
  }

  private async refreshPartialCalibration(input: {
    row: PlanCalibration;
    userId: string;
    goal: Goal;
    plans: TrainingPlan[];
    week1: TrainingPlan;
    weekStart: string;
    now: Date;
  }): Promise<PlanCalibrationView> {
    const { row, userId, goal, plans, week1, weekStart, now } = input;
    const planId = week1.id;

    if (!(await this.tryAcquireCalibrationLock(planId))) {
      return this.viewForCalibrationRow(
        row,
        weekStart,
        this.isCalibrationApplicable(row, plans, week1, now),
      );
    }

    try {
      const draft = await this.prepareCalibrationDraft(
        userId,
        goal,
        plans,
        week1,
        now,
      );
      if (draft.inputHash === row.inputHash) {
        return this.viewForCalibrationRow(
          row,
          weekStart,
          this.isCalibrationApplicable(row, plans, week1, now),
        );
      }

      const content = this.buildCalibrationContentFromProfile(
        draft.profile,
        goal,
        plans,
        week1,
        now,
      );
      row.status = 'partial';
      row.content = content;
      row.inputHash = draft.inputHash;
      row.generatedAt = now;
      row.finalizedAt = null;
      const saved = await this.planCalibrationRepository.save(row);
      return this.viewForCalibrationRow(
        saved ?? row,
        weekStart,
        this.isCalibrationApplicable(saved ?? row, plans, week1, now),
      );
    } catch (err) {
      console.error(
        'Erro ao atualizar Calibração do plano:',
        (err as Error).message,
      );
      const failed = await this.markCalibrationFailed(row);
      return this.viewForCalibrationRow(
        failed,
        weekStart,
        this.isCalibrationApplicable(failed, plans, week1, now),
      );
    } finally {
      await this.releaseCalibrationLock(planId);
    }
  }

  private async finalizeCalibration(input: {
    row: PlanCalibration;
    userId: string;
    goal: Goal;
    plans: TrainingPlan[];
    week1: TrainingPlan;
    weekStart: string;
    now: Date;
  }): Promise<PlanCalibrationView> {
    const { row, userId, goal, plans, week1, weekStart, now } = input;
    const planId = week1.id;

    if (!(await this.tryAcquireCalibrationLock(planId))) {
      return this.viewForCalibrationRow(
        row,
        weekStart,
        this.isCalibrationApplicable(row, plans, week1, now),
      );
    }

    try {
      const generated = await this.generateCalibrationRow({
        existing: row,
        userId,
        goal,
        plans,
        week1,
        now,
        finalize: true,
      });
      return this.viewForCalibrationRow(
        generated,
        weekStart,
        this.isCalibrationApplicable(generated, plans, week1, now),
      );
    } finally {
      await this.releaseCalibrationLock(planId);
    }
  }

  private async generateCalibrationRow(input: {
    existing: PlanCalibration | null;
    userId: string;
    goal: Goal;
    plans: TrainingPlan[];
    week1: TrainingPlan;
    now: Date;
    finalize: boolean;
  }): Promise<PlanCalibration> {
    const { existing, userId, goal, plans, week1, now, finalize } = input;
    const row =
      existing ??
      this.planCalibrationRepository.create({
        userId,
        planId: week1.id,
        weekStart: week1.weekStart,
        status: 'partial',
      });

    try {
      const draft = await this.prepareCalibrationDraft(
        userId,
        goal,
        plans,
        week1,
        now,
      );
      const content = this.buildCalibrationContentFromProfile(
        draft.profile,
        goal,
        plans,
        week1,
        now,
      );
      row.status = finalize ? 'final' : 'partial';
      row.content = content;
      row.inputHash = draft.inputHash;
      row.generatedAt = now;
      row.finalizedAt = finalize ? now : null;
      const saved = await this.planCalibrationRepository.save(row);
      return saved ?? row;
    } catch (err) {
      console.error(
        'Erro ao gerar Calibração do plano:',
        (err as Error).message,
      );
      return this.markCalibrationFailed(row);
    }
  }

  private async markCalibrationFailed(
    row: PlanCalibration,
  ): Promise<PlanCalibration> {
    row.status = 'failed';
    row.content = null;
    row.inputHash = null;
    row.generatedAt = null;
    row.finalizedAt = null;
    const saved = await this.planCalibrationRepository.save(row);
    return saved ?? row;
  }

  private async prepareCalibrationDraft(
    userId: string,
    goal: Goal,
    plans: TrainingPlan[],
    week1: TrainingPlan,
    now: Date,
  ): Promise<{ profile: AthleteProfile; inputHash: string }> {
    const profile = await this.athleteProfileService.build(userId, goal, now, {
      recentOnly: true,
    });
    const sessions = week1.sessions ?? [];
    const activityIds = sessions
      .map((session) => session.activityId)
      .filter((id): id is string => Boolean(id));
    let activities: Activity[] = [];
    if (activityIds.length > 0) {
      activities = await this.activityRepository.find({
        where: { id: In(activityIds), user: { id: userId } },
      });
    }

    const futurePlans = plans.filter(
      (plan) =>
        parseCalibrationLocalDate(plan.weekStart).getTime() >
        parseCalibrationLocalDate(week1.weekStart).getTime(),
    );

    const inputHash = buildCalibrationInputHash({
      goal,
      profile,
      weekOne: {
        weekStart: week1.weekStart,
        sessions,
        activities,
      },
      futurePlans: futurePlans.map((plan) => ({
        weekStart: plan.weekStart,
        frozenAt: calibrationPlanFrozenAt(plan),
        sessions: plan.sessions ?? [],
      })),
      policy: {
        age: profile.age ?? null,
        adjustment: planAgeAdjustment(profile.age) ?? null,
      },
      now,
    });

    return { profile, inputHash };
  }

  private buildCalibrationContentFromProfile(
    profile: AthleteProfile,
    goal: Goal,
    plans: TrainingPlan[],
    week1: TrainingPlan,
    now: Date,
  ): PlanCalibrationContent {
    const weekOneStart = parseCalibrationLocalDate(week1.weekStart);
    const totalWeeks = Math.max(
      Math.ceil(
        (new Date(goal.targetDate).getTime() - weekOneStart.getTime()) /
          WEEK_MS,
      ),
      1,
    );
    const { paces: pacesAfter } = this.buildPaces(goal, profile, totalWeeks);
    const pacesBefore = this.deriveCalibrationPacesBefore(
      plans,
      pacesAfter,
      goal,
    );
    const volume = this.buildVolumePlan({
      profile,
      raceKm: goal.targetDistance / 1000,
      totalWeeks,
    });
    const resolvedReferenceKm =
      profile.referenceLongestKm && profile.referenceLongestKm > 0
        ? profile.referenceLongestKm
        : singleSessionReferenceLongestKm({
            longest90dKm: profile.recentLongest90dKm ?? 0,
            longStartKm: volume.longStartKm,
          });
    const ageAdjustment = planAgeAdjustment(profile.age);
    const ageMaxLongRunKm = ageAdjustment?.maxLongRunKm;
    const ageMaxWeeklyKm = ageAdjustment?.maxWeeklyKm;
    const fastStart =
      profile.hasData &&
      (profile.level === 'intermediate' || profile.level === 'advanced');
    const pattern = profile.pattern;
    const preferences = this.buildWorkoutPreferences(pattern);
    const raceKm = goal.targetDistance / 1000;

    const phaseIndexes: Record<PlanPhase, number>[] = [];
    const counters: Record<PlanPhase, number> = {
      base: 0,
      build: 0,
      peak: 0,
      taper: 0,
    };
    for (let weekIndex = 0; weekIndex < totalWeeks; weekIndex++) {
      const phase = resolvePhase(weekIndex, totalWeeks, fastStart);
      phaseIndexes.push({ ...counters });
      counters[phase] += 1;
    }

    const proposed = new Map<string, PlanCalibrationSessionSnapshot>();

    for (const plan of plans) {
      const planStart = parseCalibrationLocalDate(plan.weekStart);
      const weekIndex = Math.round(
        (planStart.getTime() - weekOneStart.getTime()) / WEEK_MS,
      );
      if (weekIndex <= 0 || calibrationPlanFrozenAt(plan)) continue;
      const targetSessions = (plan.sessions ?? []).filter((session) =>
        isCalibrationTargetSession(plan, session, week1.weekStart, now),
      );
      if (targetSessions.length === 0) continue;
      if (weekIndex >= totalWeeks) continue;

      const phase = resolvePhase(weekIndex, totalWeeks, fastStart);
      const isDeload = isDeloadWeek(weekIndex, totalWeeks);
      const weeklyKm = volume.weeklyKm[weekIndex] ?? 0;
      const longKm = volume.longKm[weekIndex] ?? 0;
      const layout = this.calibrationWeekLayout(plan);
      const qualityCount = layout.filter(
        (entry) => entry.role === 'quality1' || entry.role === 'quality2',
      ).length;
      const selected = this.fitWorkoutsToHistory(
        selectWeekWorkouts({
          level: profile.level,
          phase,
          phaseWeekIndex: phaseIndexes[weekIndex]?.[phase] ?? 0,
          globalWeekIndex: weekIndex,
          raceKm,
          hasSecondaryDay: qualityCount >= 2,
          deload: isDeload,
          preferences,
        }),
        pacesAfter,
        pattern,
        profile.level,
        phase,
        isDeload,
      );
      const workouts = this.calibrationWorkouts(
        plan,
        selected,
        pacesAfter,
        pattern,
        profile.level,
        phase,
        isDeload,
      );
      const generated = this.buildWeekSessions({
        goal,
        phase,
        isDeload,
        weeklyKm,
        longKm,
        layout,
        workouts,
        paces: pacesAfter,
        pattern,
        maxHeartRate: profile.maxHeartRate ?? profile.predictedMaxHeartRate,
        weekStart: planStart,
        weekIndex,
        guardReferenceKm: resolvedReferenceKm,
        ageMaxLongRunKm,
        ageMaxWeeklyKm,
      });
      const adjusted = applyCalibrationAgePolicy(generated, {
        guardReferenceKm: resolvedReferenceKm,
        ageMaxLongRunKm,
        ageMaxWeeklyKm,
      });
      const byDay = new Map(adjusted.map((session) => [session.day, session]));

      for (const target of targetSessions) {
        const gen = byDay.get(target.day);
        if (!gen || gen.type !== target.type || !target.id) continue;
        proposed.set(target.id, {
          day: target.day,
          type: target.type,
          plannedDistance: gen.plannedDistance,
          plannedPace: gen.plannedPace,
          notes: gen.notes ?? null,
        });
      }
    }

    return buildPlanCalibrationContent({
      weekOneStart: week1.weekStart,
      now,
      pacesBefore,
      pacesAfter,
      plans: plans.map((plan) => ({
        weekStart: plan.weekStart,
        frozenAt: calibrationPlanFrozenAt(plan),
        sessions: plan.sessions ?? [],
      })),
      proposed,
    });
  }

  private calibrationWeekLayout(plan: TrainingPlan): WeekLayout[] {
    const sessions = [...(plan.sessions ?? [])].sort(
      (a, b) => (a.dayOrder ?? 0) - (b.dayOrder ?? 0),
    );
    let qualityIndex = 0;

    return sessions.map((session) => {
      let role: SessionRole = 'easy';
      if (session.type === 'rest') role = 'rest';
      else if (session.type === 'long_run') role = 'long';
      else if (session.type === 'recovery') role = 'recovery';
      else if (session.type === 'easy') role = 'easy';
      else if (session.type === 'race') role = 'rest';
      else if (
        CALIBRATION_QUALITY_TYPES.includes(session.type) ||
        session.type === 'benchmark'
      ) {
        role = qualityIndex === 0 ? 'quality1' : 'quality2';
        qualityIndex += 1;
      }
      return { day: session.day, role };
    });
  }

  private calibrationWorkouts(
    plan: TrainingPlan,
    selected: { primary: QualityWorkout; secondary?: QualityWorkout },
    paces: PaceSet,
    pattern: TrainingPattern | undefined,
    level: AthleteLevel,
    phase: PlanPhase,
    isDeload: boolean,
  ): { primary: QualityWorkout; secondary?: QualityWorkout } {
    const existingQuality = [...(plan.sessions ?? [])]
      .filter((session) => CALIBRATION_QUALITY_TYPES.includes(session.type))
      .sort((a, b) => (a.dayOrder ?? 0) - (b.dayOrder ?? 0));

    const candidateFor = (
      type: string,
      preferred?: QualityWorkout,
    ): QualityWorkout => {
      if (preferred && preferred.type === type) return preferred;
      const pools = [
        ...phaseWorkoutPool(level, phase),
        ...workoutsOfType(type as 'interval' | 'tempo' | 'fartlek'),
      ];
      const found = pools.find((workout) => workout.type === type);
      if (found) return found;
      return (
        preferred ??
        phaseWorkoutPool(level, phase)[0] ??
        workoutsOfType('interval')[0]
      );
    };

    let primary = selected.primary;
    let secondary = selected.secondary;
    if (existingQuality[0]) {
      primary = candidateFor(existingQuality[0].type, selected.primary);
    }
    if (existingQuality[1]) {
      secondary = candidateFor(
        existingQuality[1].type,
        selected.secondary ?? primary,
      );
    }

    return this.fitWorkoutsToHistory(
      { primary, secondary },
      paces,
      pattern,
      level,
      phase,
      isDeload,
    );
  }

  private deriveCalibrationPacesBefore(
    plans: TrainingPlan[],
    afterPaces: PaceSet,
    goal: Goal,
  ): PlanCalibrationPaces {
    const sessions = plans.flatMap((plan) => plan.sessions ?? []);
    const median = (values: number[]): number | undefined => {
      const valid = values.filter(
        (value) => Number.isFinite(value) && value > 0,
      );
      if (valid.length === 0) return undefined;
      const sorted = [...valid].sort((a, b) => a - b);
      const middle = Math.floor(sorted.length / 2);
      const value =
        sorted.length % 2 === 0
          ? (sorted[middle - 1] + sorted[middle]) / 2
          : sorted[middle];
      return Math.round(value);
    };
    const collect = (types: string[]) =>
      sessions
        .filter(
          (session) =>
            types.includes(session.type) &&
            (session.plannedPace ?? 0) > 0 &&
            session.type !== 'rest',
        )
        .map((session) => Math.round(session.plannedPace ?? 0));

    const easy = median(collect(['easy', 'long_run'])) ?? afterPaces.easy;
    const recovery = median(collect(['recovery'])) ?? afterPaces.recovery;
    const threshold =
      median(collect(['tempo', 'fartlek'])) ?? afterPaces.threshold;
    const interval =
      median(collect(['interval', 'benchmark'])) ?? afterPaces.interval;
    const racePace =
      median(collect(['race'])) ??
      (goal.targetTime && goal.targetTime > 0 && goal.targetDistance > 0
        ? Math.round(goal.targetTime / (goal.targetDistance / 1000))
        : afterPaces.goal);
    const rep =
      afterPaces.interval > 0
        ? Math.round(interval * (afterPaces.rep / afterPaces.interval))
        : afterPaces.rep;

    return {
      easy,
      recovery,
      threshold,
      interval,
      rep,
      goal: racePace,
    };
  }

  private validateCalibrationDecision(
    decision: unknown,
    reason: unknown,
  ): { decision: 'applied' | 'rejected'; reason: string | null } {
    if (decision !== 'applied' && decision !== 'rejected') {
      throw new BadRequestException({
        code: 'INVALID_CALIBRATION_DECISION',
        message: 'Escolha uma decisão válida para a Calibração do plano.',
      });
    }

    let normalized: string | null = null;
    if (reason !== undefined) {
      if (typeof reason !== 'string') {
        throw new BadRequestException({
          code: 'INVALID_CALIBRATION_DECISION',
          message:
            'O motivo da recusa deve ser um texto de até 500 caracteres.',
        });
      }
      const trimmed = reason.trim();
      if (trimmed.length > 500) {
        throw new BadRequestException({
          code: 'INVALID_CALIBRATION_DECISION',
          message: 'O motivo da recusa deve ter até 500 caracteres.',
        });
      }
      normalized = trimmed.length > 0 ? trimmed : null;
    }

    return {
      decision,
      reason: decision === 'rejected' ? normalized : null,
    };
  }

  private async tryAcquireCalibrationLock(planId: string): Promise<boolean> {
    return (
      (await this.acquireRedisLock(
        `${PLAN_CALIBRATION_LOCK_PREFIX}${planId}`,
        PLAN_CALIBRATION_LOCK_TTL_SECONDS,
      )) !== 'busy'
    );
  }

  private async releaseCalibrationLock(planId: string): Promise<void> {
    await this.releaseRedisLock(`${PLAN_CALIBRATION_LOCK_PREFIX}${planId}`);
  }
}

function orderedActiveGoalPlans(
  plans: TrainingPlan[],
  goal: Goal,
): TrainingPlan[] {
  return plans
    .filter(
      (plan) =>
        planBelongsToActiveGoal(plan, goal) &&
        plan.kind !== 'benchmark' &&
        plan.supersededAt == null,
    )
    .sort(
      (a, b) =>
        parseCalibrationLocalDate(a.weekStart).getTime() -
        parseCalibrationLocalDate(b.weekStart).getTime(),
    );
}

function calibrationPlanFrozenAt(plan: TrainingPlan): Date | string | null {
  return (
    (plan as TrainingPlan & { frozenAt?: Date | string | null }).frozenAt ??
    null
  );
}

function isCalibrationUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}
