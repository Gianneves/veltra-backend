import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Goal, type GoalStatus } from './entities/goal.entity';
import { Milestone } from './entities/milestone.entity';
import { CreateGoalDto } from './dto/create-goal.dto';
import { UpdateGoalDto } from './dto/update-goal.dto';
import { AssessGoalDto } from './dto/assess-goal.dto';
import { TrainingPlansService } from 'src/training-plans/training-plans.service';
import { AthleteProfileService } from 'src/training-plans/athlete-profile.service';
import { AiService } from 'src/ai/ai.service';
import {
  GOAL_ASSESSMENT_FALLBACK_SUMMARY,
  GOAL_ASSESSMENT_FALLBACK_SUMMARY_UNDER_12,
  applyAssessmentChoices,
  evaluateGoalAssessment,
  validateAssessmentChoices,
  type GoalAssessmentDraft,
} from './goal-assessment';
import { assertValidBenchmarkDate } from 'src/utils/benchmark-date';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface GoalDraft extends GoalAssessmentDraft {
  title: string;
  targetDistance: number;
  targetDate: string;
  discipline: string;
  currentProgress: number;
  status: GoalStatus;
  benchmarkDate?: string | null;
  benchmarkBeforePlan?: boolean;
  threeKmTime: number;
  targetTime: number | null;
  longestRunDistance?: number;
  longestRunTime?: number;
  runDays?: string[];
  longRunDay?: string;
  daysPerWeek: number;
  startDate?: string | null;
}

@Injectable()
export class GoalsService {
  constructor(
    @InjectRepository(Goal)
    private readonly goalRepository: Repository<Goal>,
    @InjectRepository(Milestone)
    private readonly milestoneRepository: Repository<Milestone>,
    private readonly trainingPlansService: TrainingPlansService,
    private readonly athleteProfileService: AthleteProfileService,
    private readonly aiService: AiService,
  ) {}

  async findAll(userId: string) {
    return this.goalRepository.find({
      where: { userId },
      relations: ['milestones'],
      order: { createdAt: 'DESC' },
    });
  }

  async findOne(id: string, userId: string) {
    return this.goalRepository.findOne({
      where: { id, userId },
      relations: ['milestones'],
    });
  }

  async assess(userId: string, dto: AssessGoalDto) {
    const existing = dto.goalId
      ? await this.goalRepository.findOne({
          where: { id: dto.goalId, userId },
          relations: ['milestones'],
        })
      : null;
    if (dto.goalId && !existing) {
      throw new NotFoundException({
        code: 'ASSESSMENT_GOAL_NOT_FOUND',
        message: 'Meta não encontrada para a avaliação.',
      });
    }

    const draft = this.draftFromGoal(existing, dto);
    await this.validateBenchmarkDateForUser(
      userId,
      dto.benchmarkDate ?? existing?.benchmarkDate ?? undefined,
      draft.targetDate,
    );
    const withMarker = this.withVerifiedMarker(existing, draft);
    const { profile, assessment } = await this.evaluateDraft(
      userId,
      existing,
      withMarker,
    );

    let summary = this.isMinorAge(profile.age)
      ? GOAL_ASSESSMENT_FALLBACK_SUMMARY_UNDER_12
      : GOAL_ASSESSMENT_FALLBACK_SUMMARY;
    let coachAvailable = false;
    try {
      const result = await this.aiService.generateGoalAssessment(
        assessment.context,
      );
      if (result?.summary) {
        summary = result.summary;
        coachAvailable = true;
      }
    } catch {
      coachAvailable = false;
    }

    return {
      coachAvailable,
      summary,
      evidence: assessment.evidence,
      inconsistencies: assessment.inconsistencies,
    };
  }

  async create(createGoalDto: CreateGoalDto, userId: string) {
    const choices = validateAssessmentChoices(createGoalDto.assessmentChoices);
    const draft = this.draftFromGoal(null, createGoalDto);
    const age = await this.athleteProfileService.getAge(userId);
    const isMinor = this.isMinorAge(age);
    const benchmarkDate = isMinor
      ? null
      : await this.validateBenchmarkDateForUser(
          userId,
          createGoalDto.benchmarkDate,
          draft.targetDate,
        );
    const { assessment } = await this.evaluateDraft(userId, null, draft);
    const adjusted = applyAssessmentChoices(
      draft,
      assessment.inconsistencies,
      choices,
    ) as GoalDraft;
    const startDate = this.normalizeOptionalDate(adjusted.startDate);

    const goal = this.goalRepository.create({
      title: adjusted.title,
      targetDistance: adjusted.targetDistance,
      targetDate: new Date(adjusted.targetDate).toISOString(),
      startDate,
      discipline: adjusted.discipline ?? adjusted.title,
      currentProgress: adjusted.currentProgress,
      status: benchmarkDate ? 'pending_benchmark' : 'active',
      benchmarkDate: benchmarkDate ?? null,
      benchmarkBeforePlan: true,
      userId,
      runDays: adjusted.runDays,
      longRunDay: adjusted.longRunDay,
      daysPerWeek: adjusted.daysPerWeek,
      threeKmTime: adjusted.threeKmTime ?? 0,
      targetTime: adjusted.targetTime ?? null,
      longestRunDistance: adjusted.longestRunDistance,
      longestRunTime: adjusted.longestRunTime,
    });

    if (adjusted.runDays) {
      goal.daysPerWeek = adjusted.runDays.length;
    }

    const savedGoal = await this.goalRepository.save(goal);

    const distances = [0.25, 0.5, 0.75];
    const milestones = distances.map((fraction) =>
      this.milestoneRepository.create({
        goalId: savedGoal.id,
        description:
          fraction === 0.25
            ? '25% da meta'
            : fraction === 0.5
              ? '50% da meta'
              : '75% da meta',
        target: savedGoal.targetDistance * fraction,
        achieved:
          savedGoal.currentProgress >= savedGoal.targetDistance * fraction,
      }),
    );

    savedGoal.milestones = await this.milestoneRepository.save(milestones);

    if (isMinor) {
      return this.generateConservativePlanForSavedGoal(savedGoal);
    }

    if (benchmarkDate) {
      try {
        await this.trainingPlansService.startBenchmarkCycle(
          savedGoal,
          benchmarkDate,
        );
      } catch (err) {
        console.error('Erro ao gerar Sessão de benchmark:', err);
        savedGoal.status = 'benchmark_failed';
        return this.goalRepository.save(savedGoal);
      }
      return savedGoal;
    }

    try {
      await this.trainingPlansService.regenerateFromGoal(savedGoal, {
        startDate: this.cycleStartDate(savedGoal),
      });
    } catch (err) {
      console.error('Erro ao gerar plano de treino:', err);
    }

    return savedGoal;
  }

  async update(id: string, userId: string, updateGoalDto: UpdateGoalDto) {
    const choices = validateAssessmentChoices(updateGoalDto.assessmentChoices);
    const goal = await this.findOne(id, userId);
    if (!goal) return null;

    const draft = this.draftFromGoal(goal, updateGoalDto);
    const age = await this.athleteProfileService.getAge(userId);
    const isMinor = this.isMinorAge(age);
    const previousStatus = goal.status;
    const pendingStatus = previousStatus === 'pending_benchmark';
    const newCycleStatus =
      previousStatus === 'active' ||
      previousStatus === 'benchmark_failed' ||
      previousStatus === 'plan_failed';
    let nextBenchmarkDate: string | null = null;
    let shouldPersistBenchmarkDate = false;
    const shouldValidateBenchmarkDate =
      !isMinor &&
      ((pendingStatus &&
        updateGoalDto.benchmarkDate !== undefined &&
        updateGoalDto.benchmarkDate !== goal.benchmarkDate) ||
        (!pendingStatus &&
          (newCycleStatus || updateGoalDto.benchmarkDate !== undefined)));

    if (shouldValidateBenchmarkDate) {
      const validated = await this.validateBenchmarkDateForUser(
        userId,
        updateGoalDto.benchmarkDate,
        draft.targetDate,
      );
      if (validated) {
        nextBenchmarkDate = validated;
        shouldPersistBenchmarkDate = true;
      }
    }

    const draftForAssessment = {
      ...draft,
      ...(shouldPersistBenchmarkDate && nextBenchmarkDate
        ? { benchmarkDate: nextBenchmarkDate }
        : {}),
      ...((newCycleStatus && nextBenchmarkDate) || isMinor
        ? { benchmarkBeforePlan: true }
        : {}),
    };
    const withMarker = this.withVerifiedMarker(goal, draftForAssessment);
    const { assessment } = await this.evaluateDraft(userId, goal, withMarker);
    const adjusted = applyAssessmentChoices(
      withMarker,
      assessment.inconsistencies,
      choices,
    ) as GoalDraft;

    const nextVerifiedAt = this.verifiedMarkerFor(goal, adjusted);

    goal.title = adjusted.title;
    goal.targetDistance = adjusted.targetDistance;
    goal.targetDate = new Date(adjusted.targetDate).toISOString();
    if ('startDate' in updateGoalDto) {
      goal.startDate = this.normalizeOptionalDate(adjusted.startDate);
    }
    goal.discipline = adjusted.discipline;
    goal.currentProgress = adjusted.currentProgress;
    goal.status = adjusted.status;
    goal.threeKmTime = adjusted.threeKmTime ?? 0;
    goal.threeKmVerifiedAt = nextVerifiedAt;
    goal.targetTime = adjusted.targetTime ?? null;
    goal.longestRunDistance = adjusted.longestRunDistance;
    goal.longestRunTime = adjusted.longestRunTime;
    goal.runDays = adjusted.runDays;
    goal.longRunDay = adjusted.longRunDay;
    goal.daysPerWeek =
      updateGoalDto.runDays !== undefined
        ? (adjusted.runDays?.length ?? adjusted.daysPerWeek)
        : adjusted.daysPerWeek;
    if (shouldPersistBenchmarkDate && nextBenchmarkDate) {
      goal.benchmarkDate = nextBenchmarkDate;
      if (newCycleStatus) goal.benchmarkBeforePlan = true;
    }

    if (isMinor) {
      goal.benchmarkBeforePlan = true;
      const savedGoal = await this.goalRepository.save(goal);
      return this.generateConservativePlanForSavedGoal(savedGoal);
    }

    if (pendingStatus) {
      if (shouldPersistBenchmarkDate && nextBenchmarkDate) {
        await this.trainingPlansService.reschedulePendingBenchmark(
          goal,
          nextBenchmarkDate,
        );
        return goal;
      }
      return this.goalRepository.save(goal);
    }

    if (newCycleStatus && nextBenchmarkDate) {
      const savedGoal = await this.goalRepository.save(goal);
      const updated =
        await this.trainingPlansService.startBenchmarkRegeneration(
          savedGoal,
          nextBenchmarkDate,
        );
      return updated ?? savedGoal;
    }

    const savedGoal = await this.goalRepository.save(goal);

    try {
      const currentWeek = this.getWeekStart(new Date());
      const hasCompleted = await this.trainingPlansService.hasCompletedSessions(
        userId,
        currentWeek,
      );
      const startDate =
        this.cycleStartDate(savedGoal) ??
        (hasCompleted ? this.nextMonday() : new Date());

      await this.trainingPlansService.regenerateFromGoal(savedGoal, {
        startDate,
      });
    } catch (err) {
      console.error('Erro ao regenerar plano de treino:', err);
    }

    return savedGoal;
  }

  async delete(id: string, userId: string) {
    return this.goalRepository.manager.transaction(async (manager) => {
      const result = await manager.delete(Goal, { id, userId });

      if (result.affected === 0) {
        throw new NotFoundException(`goal with id: ${id} not found`);
      }

      await this.trainingPlansService.deletePlansForGoal(userId, id, manager);

      return { deleted: true, id };
    });
  }

  async retry(id: string, userId: string): Promise<Goal> {
    if (!UUID_PATTERN.test(id)) {
      throw this.goalNotFound();
    }

    const goal = await this.findOne(id, userId);
    if (!goal) {
      throw this.goalNotFound();
    }
    if (goal.status !== 'plan_failed' && goal.status !== 'benchmark_failed') {
      throw this.goalNotRetryable();
    }

    const generated =
      goal.status === 'benchmark_failed'
        ? await this.trainingPlansService.retryBenchmarkCycle(id, userId)
        : await this.trainingPlansService.generatePlanAfterBenchmark(
            id,
            userId,
          );
    const refreshed = await this.findOne(id, userId);
    return refreshed ?? generated ?? goal;
  }

  private goalNotFound(): NotFoundException {
    return new NotFoundException({
      code: 'GOAL_NOT_FOUND',
      message: 'Meta não encontrada.',
    });
  }

  private goalNotRetryable(): BadRequestException {
    return new BadRequestException({
      code: 'GOAL_NOT_RETRYABLE',
      message:
        'Esta Meta não está em um estado que permite tentar novamente agora.',
    });
  }

  private async evaluateDraft(
    userId: string,
    existing: Goal | null,
    draft: GoalDraft,
  ) {
    const goalLike = this.toProfileGoal(userId, existing, draft);
    const profile = await this.athleteProfileService.build(
      userId,
      goalLike,
      new Date(),
      { recentOnly: true },
    );
    const start = await this.assessmentStartDate(userId, existing, draft);
    const assessment = evaluateGoalAssessment({
      draft,
      profile,
      weeksToGoal: this.weeksToGoal(draft, start),
    });
    return { profile, assessment };
  }

  private async assessmentStartDate(
    userId: string,
    existing: Goal | null,
    draft: GoalDraft,
  ): Promise<Date> {
    const cycleStart = this.cycleStartDate({
      startDate: draft.startDate ?? null,
    });
    if (cycleStart) return cycleStart;

    const currentWeek = this.getWeekStart(new Date());
    if (!existing) return currentWeek;

    const hasCompleted = await this.trainingPlansService.hasCompletedSessions(
      userId,
      currentWeek,
    );
    return hasCompleted ? this.nextMonday() : currentWeek;
  }

  private toProfileGoal(
    userId: string,
    existing: Goal | null,
    draft: GoalDraft,
  ): Goal {
    return {
      id: existing?.id ?? 'preview',
      userId,
      title: draft.title,
      targetDistance: draft.targetDistance,
      targetDate: draft.targetDate,
      startDate: draft.startDate,
      discipline: draft.discipline,
      currentProgress: draft.currentProgress,
      status: draft.status,
      benchmarkDate: draft.benchmarkDate ?? null,
      benchmarkBeforePlan: draft.benchmarkBeforePlan ?? false,
      runDays: draft.runDays,
      longRunDay: draft.longRunDay,
      daysPerWeek: draft.daysPerWeek,
      threeKmTime: draft.threeKmTime ?? 0,
      threeKmVerifiedAt: draft.threeKmVerifiedAt as Date | null | undefined,
      targetTime: draft.targetTime,
      longestRunDistance: draft.longestRunDistance,
      longestRunTime: draft.longestRunTime,
      milestones: [],
    } as unknown as Goal;
  }

  private draftFromGoal(
    goal: Goal | null,
    dto: Partial<CreateGoalDto & UpdateGoalDto & AssessGoalDto> | undefined,
  ): GoalDraft {
    const source = dto ?? {};
    const pick = <T>(key: keyof typeof source, fallback: T): T => {
      const value = source[key];
      return value !== undefined ? (value as T) : fallback;
    };

    const runDays =
      source.runDays !== undefined ? source.runDays : goal?.runDays;

    return {
      title: pick('title', goal?.title ?? ''),
      targetDistance: pick('targetDistance', goal?.targetDistance ?? 0),
      targetDate: pick('targetDate', goal?.targetDate ?? ''),
      startDate:
        source.startDate !== undefined
          ? source.startDate
          : (goal?.startDate ?? null),
      discipline: pick('discipline', goal?.discipline ?? ''),
      currentProgress: pick('currentProgress', goal?.currentProgress ?? 0),
      status: goal?.status ?? 'active',
      benchmarkDate:
        source.benchmarkDate !== undefined
          ? source.benchmarkDate
          : (goal?.benchmarkDate ?? null),
      benchmarkBeforePlan: goal?.benchmarkBeforePlan ?? false,
      threeKmTime: pick('threeKmTime', goal?.threeKmTime ?? 0),
      threeKmVerifiedAt: null,
      targetTime:
        source.targetTime !== undefined
          ? source.targetTime
          : (goal?.targetTime ?? null),
      longestRunDistance:
        source.longestRunDistance !== undefined
          ? source.longestRunDistance
          : goal?.longestRunDistance,
      longestRunTime:
        source.longestRunTime !== undefined
          ? source.longestRunTime
          : goal?.longestRunTime,
      runDays,
      longRunDay:
        source.longRunDay !== undefined ? source.longRunDay : goal?.longRunDay,
      daysPerWeek:
        source.daysPerWeek !== undefined
          ? source.daysPerWeek
          : source.runDays !== undefined
            ? source.runDays.length
            : (goal?.daysPerWeek ?? 3),
    };
  }

  private withVerifiedMarker(
    existing: Goal | null,
    draft: GoalDraft,
  ): GoalDraft {
    return {
      ...draft,
      threeKmVerifiedAt: this.verifiedMarkerFor(existing, draft),
    };
  }

  private verifiedMarkerFor(
    existing: Goal | null,
    draft: GoalDraft,
  ): Date | null {
    if (!existing?.threeKmVerifiedAt) return null;
    return Number(existing.threeKmTime) === Number(draft.threeKmTime)
      ? existing.threeKmVerifiedAt
      : null;
  }

  private weeksToGoal(draft: GoalDraft, start: Date): number | null {
    const target = new Date(draft.targetDate);
    if (Number.isNaN(target.getTime())) return null;
    return Math.max(
      Math.ceil((target.getTime() - start.getTime()) / WEEK_MS),
      1,
    );
  }

  private isMinorAge(age?: number): boolean {
    return age !== undefined && age < 12;
  }

  private async generateConservativePlanForSavedGoal(
    savedGoal: Goal,
  ): Promise<Goal> {
    try {
      const generated =
        await this.trainingPlansService.generateConservativePlanForMinor(
          savedGoal,
        );
      return generated ?? savedGoal;
    } catch (err) {
      console.error('Erro ao gerar plano conservador:', err);
      savedGoal.status = 'plan_failed';
      return this.goalRepository.save(savedGoal);
    }
  }

  private async validateBenchmarkDateForUser(
    userId: string,
    raw: string | undefined | null,
    targetDate: string,
  ): Promise<string | null> {
    const age = await this.athleteProfileService.getAge(userId);
    if (this.isMinorAge(age)) return null;

    return assertValidBenchmarkDate(raw, targetDate);
  }

  private normalizeOptionalDate(value?: string | null): string | null {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return date.toISOString();
  }

  private cycleStartDate(goal: {
    startDate?: string | null;
  }): Date | undefined {
    if (!goal.startDate) return undefined;

    const date = new Date(goal.startDate);
    if (Number.isNaN(date.getTime())) return undefined;

    const currentWeek = this.getWeekStart(new Date());
    if (date.getTime() < currentWeek.getTime()) return undefined;

    return this.getWeekStart(date);
  }

  private getWeekStart(date: Date): Date {
    const start = new Date(date);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    start.setHours(0, 0, 0, 0);
    return start;
  }

  private nextMonday(date: Date = new Date()): Date {
    const next = new Date(date);
    const day = next.getDay();
    const daysToAdd = day === 0 ? 1 : 8 - day;
    next.setDate(next.getDate() + daysToAdd);
    next.setHours(0, 0, 0, 0);
    return next;
  }
}
