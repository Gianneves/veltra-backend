import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  FindOptionsOrder,
  In,
  MoreThanOrEqual,
  Repository,
} from 'typeorm';
import { TrainingPlan } from './entities/training-plan.entity';
import { TrainingSession } from './entities/training-session.entity';
import { Activity } from 'src/activities/entities/activity.entity';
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
import {
  RaceTargetAssessment,
  assessRaceTarget,
  buildRaceReferences,
  formatRaceTime,
  predictRacePace,
} from './race-target';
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
import { computeProgressionFreezeWeek } from './progression-freeze';
import {
  PlanReviewPaces,
  PlanReviewSession,
  PlanReviewWeek,
  buildPlanReviewContext,
} from './plan-review-context';

export interface generateFromGoalResult {
  plans: TrainingPlan[];
}

export interface ProgressionFreezeWeek {
  weekStart: string;
  plannedKm: number;
}

export interface ProgressionFreezePreview {
  before: { weeks: ProgressionFreezeWeek[] };
  changes: { weeks: ProgressionFreezeWeek[] };
}

export type ProgressionFreezeResult = ProgressionFreezePreview;

const NO_FUTURE_WEEK_MESSAGE =
  'Não encontrei semanas seguintes no seu plano para congelar a progressão. Nada foi alterado.';
const NO_FREEZE_BASE_MESSAGE =
  'Não encontrei o plano da semana do relato com volume para congelar a progressão. Nada foi alterado.';
const DEFAULT_FROZEN_REASON =
  'Progressão congelada por orientação do coach para proteger a recuperação.';

interface PaceSet extends PlanReviewPaces {
  recovery: number;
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

const SESSIONS_ORDER = {
  sessions: { dayOrder: 'ASC' },
} as unknown as FindOptionsOrder<TrainingPlan>;

const DISTANCE_TARGETS: { minKm: number; key: string }[] = [
  { minKm: 42, key: '42.2' },
  { minKm: 21, key: '21.1' },
  { minKm: 10, key: '10' },
  { minKm: 5, key: '5' },
];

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
    private readonly activityMatcher: ActivityMatcherService,
    private readonly dataSource: DataSource,
  ) {}

  async findCurrent(userId: string) {
    const now = new Date();
    const weekStart = this.getWeekStart(now);

    const plan = await this.planRepository.findOne({
      where: { userId, weekStart: weekStart.toISOString() },
      relations: ['sessions'],
      order: SESSIONS_ORDER,
    });

    if (!plan) return null;

    const normalized = normalizePlanReadState(plan);
    this.schedulePlanAnnotationBackfill(normalized);
    return normalized;
  }

  async findAll(userId: string) {
    const plans = await this.planRepository.find({
      where: { userId },
      relations: ['sessions'],
      order: { weekStart: 'ASC', ...SESSIONS_ORDER },
    });

    const normalized = plans.map((plan) => normalizePlanReadState(plan));
    const weekStart = this.getWeekStart(new Date()).toISOString();
    const current = normalized.find((plan) => plan.weekStart === weekStart);

    if (current) this.schedulePlanAnnotationBackfill(current);

    return normalized;
  }

  async findByWeek(userId: string, weekStart: string) {
    const plan = await this.planRepository.findOne({
      where: { userId, weekStart },
      relations: ['sessions'],
      order: SESSIONS_ORDER,
    });

    return plan ? normalizePlanReadState(plan) : null;
  }

  /**
   * Volume-base de uma semana: `plannedWeeklyKm` quando positivo ou, na
   * falta, a soma das distâncias planejadas das sessões não-descanso.
   * Devolve `null` quando não há plano na semana.
   */
  async getWeekVolumeBaseline(
    userId: string,
    weekStart: string,
  ): Promise<number | null> {
    const plan = await this.planRepository.findOne({
      where: { userId, weekStart },
      relations: ['sessions'],
    });
    if (!plan) return null;
    return this.planVolumeBaseline(plan);
  }

  /**
   * Prévia do congelamento das próximas `weeks` semanas-calendário. Devolve
   * `null` quando não há plano na janela.
   */
  async previewProgressionFreeze(
    userId: string,
    baselineWeeklyKm: number,
    weeks = 2,
  ): Promise<ProgressionFreezePreview | null> {
    if (!Number.isFinite(baselineWeeklyKm) || baselineWeeklyKm <= 0) {
      return null;
    }
    const windowStarts = this.progressionFreezeWindow(new Date(), weeks);
    const plans = await this.planRepository.find({
      where: { userId, weekStart: In(windowStarts) },
      relations: ['sessions'],
      order: { weekStart: 'ASC' },
    });
    if (plans.length === 0) return null;
    return this.buildProgressionFreezePreview(plans, baselineWeeklyKm);
  }

  /**
   * Congela a progressão das próximas `weeks` semanas-calendário, limitando
   * cada uma ao volume-base. Trava planos e sessões na ordem da janela,
   * preserva dia, tipo, pace, conclusão e `race`, e marca todos os planos da
   * janela com `frozenAt`/`frozenReason`.
   */
  async freezeProgression(
    userId: string,
    baselineWeeklyKm: number,
    weeks = 2,
    reason?: string,
  ): Promise<ProgressionFreezeResult> {
    if (!Number.isFinite(baselineWeeklyKm) || baselineWeeklyKm <= 0) {
      throw new BadRequestException({
        code: 'NO_FUTURE_WEEK',
        message: NO_FREEZE_BASE_MESSAGE,
      });
    }
    const windowStarts = this.progressionFreezeWindow(new Date(), weeks);
    const frozenReason =
      reason?.trim() && reason.trim().length > 0
        ? reason.trim()
        : DEFAULT_FROZEN_REASON;

    return this.dataSource.transaction(async (manager) => {
      const planRepository = manager.getRepository(TrainingPlan);
      const sessionRepository = manager.getRepository(TrainingSession);
      const plans = await planRepository.find({
        where: { userId, weekStart: In(windowStarts) },
        lock: { mode: 'pessimistic_write' },
        order: { weekStart: 'ASC' },
      });
      const orderedPlans = [...plans].sort(
        (a, b) =>
          new Date(a.weekStart).getTime() - new Date(b.weekStart).getTime(),
      );
      if (orderedPlans.length === 0) {
        throw new BadRequestException({
          code: 'NO_FUTURE_WEEK',
          message: NO_FUTURE_WEEK_MESSAGE,
        });
      }

      // Os planos já foram filtrados pelo usuário; as sessões são lidas
      // apenas pelos `planId` desses planos depois da trava confirmar o dono.
      const planIds = orderedPlans.map((plan) => plan.id);
      const sessions = await sessionRepository.find({
        where: { planId: In(planIds) },
        lock: { mode: 'pessimistic_write' },
        order: { planId: 'ASC', dayOrder: 'ASC' },
      });

      const frozenAt = new Date();
      const beforeWeeks: ProgressionFreezeWeek[] = [];
      const changeWeeks: ProgressionFreezeWeek[] = [];
      const sessionsToSave: TrainingSession[] = [];

      for (const plan of orderedPlans) {
        const planSessions = sessions
          .filter((session) => session.planId === plan.id)
          .sort((a, b) => (a.dayOrder ?? 0) - (b.dayOrder ?? 0));
        const computed = computeProgressionFreezeWeek(
          planSessions,
          baselineWeeklyKm,
        );
        planSessions.forEach((session, index) => {
          const finalDistance = computed.finalDistances[index];
          if (finalDistance !== (session.plannedDistance ?? 0)) {
            session.plannedDistance = finalDistance;
          }
          sessionsToSave.push(session);
        });

        plan.plannedWeeklyKm = sumPlannedVolumeMeters(planSessions);
        plan.frozenAt = frozenAt;
        plan.frozenReason = frozenReason;

        beforeWeeks.push({
          weekStart: plan.weekStart,
          plannedKm: computed.beforeMeters,
        });
        changeWeeks.push({
          weekStart: plan.weekStart,
          plannedKm: computed.afterMeters,
        });
      }

      if (sessionsToSave.length > 0) {
        await sessionRepository.save(sessionsToSave);
      }
      await planRepository.save(orderedPlans);

      return {
        before: { weeks: beforeWeeks },
        changes: { weeks: changeWeeks },
      };
    });
  }

  private planVolumeBaseline(plan: TrainingPlan): number {
    if (plan.plannedWeeklyKm && plan.plannedWeeklyKm > 0) {
      return plan.plannedWeeklyKm;
    }
    return sumPlannedVolumeMeters(plan.sessions ?? []);
  }

  private buildProgressionFreezePreview(
    plans: TrainingPlan[],
    baselineWeeklyKm: number,
  ): ProgressionFreezePreview {
    const ordered = [...plans].sort(
      (a, b) =>
        new Date(a.weekStart).getTime() - new Date(b.weekStart).getTime(),
    );
    const beforeWeeks: ProgressionFreezeWeek[] = [];
    const changeWeeks: ProgressionFreezeWeek[] = [];

    for (const plan of ordered) {
      const sessions = [...(plan.sessions ?? [])].sort(
        (a, b) => (a.dayOrder ?? 0) - (b.dayOrder ?? 0),
      );
      const computed = computeProgressionFreezeWeek(sessions, baselineWeeklyKm);
      beforeWeeks.push({
        weekStart: plan.weekStart,
        plannedKm: computed.beforeMeters,
      });
      changeWeeks.push({
        weekStart: plan.weekStart,
        plannedKm: computed.afterMeters,
      });
    }

    return { before: { weeks: beforeWeeks }, changes: { weeks: changeWeeks } };
  }

  private progressionFreezeWindow(now: Date, weeks: number): string[] {
    const current = this.getWeekStart(now);
    const limit = Number.isFinite(weeks)
      ? Math.min(2, Math.max(1, Math.trunc(weeks)))
      : 2;
    const windowStarts: string[] = [];
    for (let index = 1; index <= limit; index++) {
      const next = new Date(current);
      next.setDate(next.getDate() + index * 7);
      windowStarts.push(next.toISOString());
    }
    return windowStarts;
  }

  async getPattern(userId: string) {
    const goal = await this.goalRepository.findOne({
      where: { userId, status: 'active' },
      order: { createdAt: 'DESC' },
    });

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

  async regenerateForUser(userId: string) {
    const goal = await this.goalRepository.findOne({
      where: { userId, status: 'active' },
      order: { createdAt: 'DESC' },
    });

    if (!goal) return { regenerated: false, reason: 'no_active_goal' };

    const { plans } = await this.regenerateFromGoal(goal);

    return { regenerated: true, weeks: plans.length };
  }

  async hasCompletedSessions(userId: string, weekStart: Date) {
    const plan = await this.planRepository.findOne({
      where: { userId, weekStart: weekStart.toISOString() },
      relations: ['sessions'],
    });

    return !!plan?.sessions?.some((s) => s.completed);
  }

  async deleteFuturePlansForUser(userId: string, from: Date) {
    const fromIso = this.getWeekStart(from).toISOString();
    const plans = await this.planRepository.find({
      where: { userId, weekStart: MoreThanOrEqual(fromIso) },
    });

    await this.deletePlans(plans);
  }

  async deleteFuturePlansForGoal(userId: string, goalId: string, from: Date) {
    const fromIso = this.getWeekStart(from).toISOString();
    const plans = await this.planRepository.find({
      where: { userId, goalId, weekStart: MoreThanOrEqual(fromIso) },
    });

    await this.deletePlans(plans);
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

    const { paces, assessment } = this.buildPaces(goal, profile, totalWeeks);
    const targetNote = assessment
      ? this.describeRaceTarget(assessment, totalWeeks)
      : undefined;

    const volume = this.buildVolumePlan({
      goal,
      profile,
      raceKm,
      totalWeeks,
    });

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
    const calibrationNote = this.describePlanBasis(profile);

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
      const isDeload = this.isDeloadWeek(weekIndex, totalWeeks);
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
      });

      const plannedWeeklyKm = sumPlannedVolumeMeters(sessions);

      const plan = this.planRepository.create({
        userId: goal.userId,
        goalId: goal.id,
        weekStart: weekStartIso,
        plannedWeeklyKm,
      });

      const savedPlan = await this.planRepository.save(plan);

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

    this.enrichPlanWithAi(
      goal,
      profile,
      paces,
      plans,
      summaries,
      assessment,
      targetNote,
      patternNote,
    ).catch((err) => console.error('Erro ao enriquecer plano com IA:', err));

    this.backfillRecentActivities(goal.userId, startWeek);

    return { plans };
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
    goal: Goal;
    profile: AthleteProfile;
    raceKm: number;
    totalWeeks: number;
  }): { weeklyKm: number[]; longKm: number[] } {
    const { goal, profile, raceKm, totalWeeks } = opts;
    const pattern = profile.pattern;

    const tablePeak = this.peakWeeklyVolume(raceKm, profile.level, profile.age);
    const goalLongKm = goal.longestRunDistance
      ? goal.longestRunDistance / 1000
      : 0;
    const longCap = this.longRunCap(raceKm, profile.level, profile.age);

    const recordedLong = Math.max(profile.longestRunKm, goalLongKm);
    const typicalLong = pattern?.longRun?.km ?? 0;
    const longStart = this.clamp(
      typicalLong > 0 && typicalLong <= longCap
        ? typicalLong
        : recordedLong > 0
          ? Math.min(recordedLong, longCap)
          : tablePeak * 0.2,
      4,
      longCap,
    );

    const weeklyForLong = (longKmValue: number) =>
      longKmValue <= 0 ? 0 : longKmValue / 0.62;

    const fallbackWeekly = Math.max(10, tablePeak * 0.5);
    const recentWeekly =
      profile.recentWeeklyKm > 0 ? profile.recentWeeklyKm : fallbackWeekly;

    const targetFromTable = Math.min(
      Math.max(tablePeak, recentWeekly * 1.15),
      recentWeekly * 1.5,
    );
    const demonstratedPeak =
      profile.peakWeeklyKm > 0
        ? Math.min(profile.peakWeeklyKm, tablePeak * 1.1)
        : 0;
    const ageAdjustment = planAgeAdjustment(profile.age);
    const weeklyCeiling = ageAdjustment
      ? Math.min(
          Math.max(recentWeekly, targetFromTable, demonstratedPeak),
          tablePeak,
        )
      : Math.max(recentWeekly, targetFromTable, demonstratedPeak);

    const startWeekly = Math.min(
      Math.max(recentWeekly, fallbackWeekly * 0.7, weeklyForLong(longStart)),
      weeklyCeiling,
    );

    const weeklyKm: number[] = [];
    const longKm: number[] = [];

    const MAX_WEEKLY_GROWTH = 1.1;
    const DELOAD_REENTRY_GROWTH = 1.05;

    let weekly = startWeekly;
    let long = longStart;
    let afterDeload = false;

    for (let i = 0; i < totalWeeks; i++) {
      const isTaper = i >= totalWeeks - 2;
      const isLast = i === totalWeeks - 1;
      const isDeload = this.isDeloadWeek(i, totalWeeks);

      if (isTaper) {
        const factor = isLast ? 0.55 : 0.75;
        const taperLong = Math.max(
          0,
          Math.min(long * (isLast ? 0.5 : 0.7), longCap),
        );
        const taperWeekly = Math.max(startWeekly * 0.4, weekly * factor);
        weeklyKm.push(Math.max(taperWeekly, weeklyForLong(taperLong)));
        longKm.push(taperLong);
        afterDeload = false;
        continue;
      }

      if (isDeload) {
        const deloadLong = Math.min(
          Math.max(long * 0.72, longStart * 0.85),
          longCap,
        );
        weeklyKm.push(Math.max(weekly * 0.72, weeklyForLong(deloadLong)));
        longKm.push(deloadLong);
        afterDeload = true;
        continue;
      }

      const growth =
        i === 0 ? 1 : afterDeload ? DELOAD_REENTRY_GROWTH : MAX_WEEKLY_GROWTH;
      const nextLong = Math.min(Math.max(long * growth, longStart), longCap);
      const nextWeekly = Math.min(
        Math.max(weekly * growth, weeklyForLong(nextLong)),
        Math.max(weeklyCeiling, weekly),
      );

      weeklyKm.push(nextWeekly);
      longKm.push(nextLong);
      weekly = nextWeekly;
      long = nextLong;
      afterDeload = false;
    }

    return { weeklyKm, longKm };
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

    const usesQ1 = qualityDays.some((d) => d.role === 'quality1');
    const usesQ2 = qualityDays.some((d) => d.role === 'quality2') && !!q2;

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
    let easyRemaining = weeklyKm - longKm - qualityTotal;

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

      easyRemaining = weeklyKm - longKm - qualityTotal;
    };

    const targetEasyKm = pattern?.easyKm ?? 0;
    if (easyCount > 0 && targetEasyKm > 0) {
      shrinkQualityToFit(weeklyKm - longKm - targetEasyKm * unitWeight);
    }

    if (easyCount > 0 && easyRemaining < easyCount * MIN_EASY_KM) {
      shrinkQualityToFit(weeklyKm - longKm - easyCount * MIN_EASY_KM);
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

    return sessions.map((session) => {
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
      const pacePart = ['interval', 'tempo', 'fartlek', 'race'].includes(
        session.type,
      )
        ? `${session.type === 'interval' ? 'Pace médio por tiro' : 'Pace alvo'}: ${paceText}/km.`
        : `Ritmo de conversa: ${paceText}/km.`;

      session.notes = `${session.notes} ${pacePart} ${formatZone(zone, maxHeartRate)}.`;
      return session;
    });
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

  private describePlanBasis(profile: AthleteProfile): string | undefined {
    const recent = profile.recentForm;
    const testPace = profile.threeKm
      ? ` Teste de 3 km: ${this.formatPace(profile.threeKm.pace)}/km.`
      : '';

    if (recent?.hasData) {
      return `Plano calibrado pelas suas últimas ${recent.weeks} semanas de treino (${recent.weeklyKm} km/semana, longão de ${recent.longestKm} km, ${recent.runs} corridas).${testPace}`;
    }

    if (profile.threeKm) {
      return `Sem corridas nas últimas 3 semanas: o plano parte do seu teste de 3 km (${this.formatPace(profile.threeKm.pace)}/km) e das suas escolhas, com progressão conservadora.`;
    }

    return undefined;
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

  private buildPaces(
    goal: Goal,
    profile: AthleteProfile,
    totalWeeks: number,
  ): { paces: PaceSet; assessment?: RaceTargetAssessment } {
    const threeKmPace =
      goal.threeKmTime > 0
        ? this.clamp(goal.threeKmTime / 3, MIN_PACE, 420)
        : undefined;

    const shortRefs = [threeKmPace, profile.bestShortPace].filter(
      (pace): pace is number => pace !== undefined,
    );
    const shortRef = shortRefs.length > 0 ? Math.min(...shortRefs) : undefined;

    const pattern = profile.pattern;
    const observedIntervalPace = pattern?.typicalQuality.interval?.repPace;
    const observedTempoPace = pattern?.typicalQuality.tempo?.repPace;

    const intervalCandidates = [
      shortRef ? shortRef * 1.03 : undefined,
      observedIntervalPace ? observedIntervalPace * 1.02 : undefined,
    ].filter((pace): pace is number => pace !== undefined);

    const intervalBase =
      intervalCandidates.length > 0
        ? Math.min(...intervalCandidates)
        : this.defaultIntervalPace(profile.level);

    const thresholdEstimate = shortRef
      ? shortRef * Math.pow(10 / 3, 0.06)
      : intervalBase * 1.06;

    const threshold = this.clamp(
      Math.max(
        thresholdEstimate,
        profile.bestMediumPace ?? 0,
        observedTempoPace ?? 0,
        intervalBase + 5,
      ),
      MIN_PACE + 10,
      470,
    );

    const interval = this.clamp(
      Math.min(intervalBase, threshold - 15),
      MIN_PACE,
      430,
    );

    const demonstratedEasy = profile.pattern?.easyPace;
    const easyTarget =
      demonstratedEasy && demonstratedEasy > threshold
        ? demonstratedEasy
        : threshold + 65;
    const easy = this.clamp(Math.max(easyTarget, threshold + 35), 300, 520);
    const recovery = this.clamp(easy + 20, 320, 540);

    const predictedGoalPace = this.estimateGoalPace(
      goal,
      profile,
      interval,
      threshold,
      threeKmPace,
    );

    let goalPace = predictedGoalPace;
    let assessment: RaceTargetAssessment | undefined;

    if (goal.targetTime && goal.targetTime > 0) {
      const raceKm = Math.max(goal.targetDistance / 1000, 1);
      assessment = assessRaceTarget({
        targetTime: goal.targetTime,
        raceKm,
        predictedPace: predictedGoalPace,
        level: profile.level,
        totalWeeks,
      });
      goalPace = this.clamp(
        assessment.realisticPace,
        interval + 5,
        Math.min(threshold + 120, MAX_PACE),
      );
    }

    return {
      paces: {
        interval: Math.round(interval),
        threshold: Math.round(threshold),
        easy: Math.round(easy),
        recovery: Math.round(recovery),
        goal: Math.round(goalPace),
      },
      assessment,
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

  private estimateGoalPace(
    goal: Goal,
    profile: AthleteProfile,
    interval: number,
    threshold: number,
    threeKmPace?: number,
  ): number {
    const raceKm = Math.max(goal.targetDistance / 1000, 1);
    const refs = buildRaceReferences(profile, threeKmPace);

    const paceFloor =
      raceKm <= 11
        ? threshold - 10
        : raceKm <= 22
          ? threshold + 5
          : threshold + 25;

    const pace = predictRacePace(refs, raceKm);

    if (pace === undefined) {
      return this.clamp(
        Math.max(interval * 1.08, paceFloor),
        MIN_PACE,
        MAX_PACE,
      );
    }

    return this.clamp(
      Math.max(pace, paceFloor),
      Math.max(interval + 5, MIN_PACE),
      Math.min(threshold + 120, MAX_PACE),
    );
  }

  private defaultIntervalPace(level: AthleteLevel): number {
    const defaults: Record<AthleteLevel, number> = {
      beginner: 340,
      novice: 320,
      intermediate: 295,
      advanced: 275,
    };
    return defaults[level];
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

  private longRunCap(
    raceKm: number,
    level: AthleteLevel,
    age?: number,
  ): number {
    const caps: Record<AthleteLevel, Record<string, number>> = {
      beginner: { '5': 8, '10': 12, '21.1': 15, '42.2': 25 },
      novice: { '5': 10, '10': 14, '21.1': 18, '42.2': 28 },
      intermediate: { '5': 12, '10': 16, '21.1': 21, '42.2': 32 },
      advanced: { '5': 14, '10': 18, '21.1': 24, '42.2': 35 },
    };

    let cap = caps[level]['5'];
    for (const { minKm, key } of DISTANCE_TARGETS) {
      if (raceKm >= minKm) {
        cap = caps[level][key];
        break;
      }
    }

    const adjustment = planAgeAdjustment(age);
    if (adjustment?.maxLongRunKm !== undefined) {
      cap = Math.min(cap, adjustment.maxLongRunKm);
    } else if (adjustment?.volumeFactor !== undefined) {
      cap = Math.round(cap * adjustment.volumeFactor * 10) / 10;
    }

    return cap;
  }

  private peakWeeklyVolume(
    raceKm: number,
    level: AthleteLevel,
    age?: number,
  ): number {
    const volumes: Record<AthleteLevel, Record<string, number>> = {
      beginner: { '5': 18, '10': 25, '21.1': 35, '42.2': 45 },
      novice: { '5': 22, '10': 30, '21.1': 40, '42.2': 55 },
      intermediate: { '5': 25, '10': 35, '21.1': 50, '42.2': 65 },
      advanced: { '5': 28, '10': 40, '21.1': 60, '42.2': 80 },
    };

    let volume = Math.max(15, raceKm * 1.5);
    for (const { minKm, key } of DISTANCE_TARGETS) {
      if (raceKm >= minKm) {
        volume = volumes[level][key];
        break;
      }
    }

    const adjustment = planAgeAdjustment(age);
    if (adjustment?.maxWeeklyKm !== undefined) {
      volume = Math.min(volume, adjustment.maxWeeklyKm);
    } else if (adjustment?.volumeFactor !== undefined) {
      volume = Math.round(volume * adjustment.volumeFactor * 10) / 10;
    }

    return volume;
  }

  private isDeloadWeek(weekIndex: number, totalWeeks: number): boolean {
    return weekIndex % 4 === 3 && weekIndex > 0 && weekIndex < totalWeeks - 2;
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

    const profile = await this.athleteProfileService.build(
      plan.userId,
      goal,
      new Date(),
      { recentOnly: true },
    );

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

    const context = buildPlanReviewContext(
      goal,
      profile,
      paces,
      assessment,
      patternNote,
      summaries,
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
}
