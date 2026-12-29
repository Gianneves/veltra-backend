import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { And, In, LessThan, MoreThanOrEqual, Repository } from 'typeorm';
import { Activity } from 'src/activities/entities/activity.entity';
import { RUN_SPORTS } from 'src/activities/run-sports';
import { Goal } from 'src/goals/entities/goal.entity';
import { StrengthWorkout } from 'src/strength-workouts/entities/strength-workout.entity';
import {
  findActiveGoal,
  planBelongsToActiveGoal,
} from 'src/training-plans/active-plan';
import { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import { PutWeeklyCheckInDto } from './dto/put-weekly-check-in.dto';
import { WeeklyCheckIn } from './entities/weekly-check-in.entity';
import {
  WEEKLY_CHECK_IN_LEVELS,
  WEEKLY_CHECK_IN_NOTE_MAX_LENGTH,
  buildExcessAlert,
  localDateOnly,
  resolveTrainingWeekWindow,
  startOfLocalWeek,
  type ExcessAlert,
  type TrainingWeekWindow,
  type WeeklyCheckInLevel,
} from './training-volume-rules';

export interface WeeklyCheckInView {
  id: string;
  week_start: string;
  level: WeeklyCheckInLevel;
  note: string | null;
  editable: boolean;
  created_at: string | null;
  updated_at: string | null;
}

export interface WeeklyVolumeView {
  week_start: string;
  has_plan: boolean;
  run: {
    planned_meters: number | null;
    actual_meters: number;
  };
  strength_volume_sets: number;
  check_in: WeeklyCheckInView | null;
  excess_alert: ExcessAlert | null;
}

export interface WeeklyCheckInsView {
  current_week_start: string;
  current: {
    editable: boolean;
    check_in: WeeklyCheckInView | null;
  };
  history: WeeklyCheckInView[];
}

@Injectable()
export class TrainingVolumeService {
  constructor(
    @InjectRepository(WeeklyCheckIn)
    private readonly checkInRepository: Repository<WeeklyCheckIn>,
    @InjectRepository(Goal)
    private readonly goalRepository: Repository<Goal>,
    @InjectRepository(TrainingPlan)
    private readonly planRepository: Repository<TrainingPlan>,
    @InjectRepository(Activity)
    private readonly activityRepository: Repository<Activity>,
    @InjectRepository(StrengthWorkout)
    private readonly workoutRepository: Repository<StrengthWorkout>,
  ) {}

  async getWeekly(
    userId: string,
    rawWeekStart: string | undefined,
    now: Date = new Date(),
  ): Promise<WeeklyVolumeView> {
    const window = this.resolveWindow(rawWeekStart, now);
    const weekStartIso = window.weekStart.toISOString();
    const currentWeekStart = startOfLocalWeek(now);
    const isFuture = window.weekStart.getTime() > currentWeekStart.getTime();

    const plan = await this.findPlan(userId, window);
    const hasPlan = plan !== null;
    const plannedMeters = hasPlan ? this.plannedMetersFor(plan) : null;

    const checkInRow = await this.checkInRepository.findOne({
      where: { userId, weekStart: weekStartIso },
    });
    const checkIn = checkInRow ? this.toCheckInView(checkInRow, now) : null;

    if (isFuture) {
      return {
        week_start: weekStartIso,
        has_plan: hasPlan,
        run: { planned_meters: plannedMeters, actual_meters: 0 },
        strength_volume_sets: 0,
        check_in: checkIn,
        excess_alert: null,
      };
    }

    const rangeStart = new Date(window.weekStart.getTime());
    rangeStart.setDate(rangeStart.getDate() - 21);

    const [activities, workouts] = await Promise.all([
      this.activityRepository.find({
        where: {
          user: { id: userId },
          sport_type: In(RUN_SPORTS),
          start_date: And(
            MoreThanOrEqual(rangeStart),
            LessThan(window.weekEnd),
          ),
        },
        order: { start_date: 'ASC' },
      }),
      this.workoutRepository.find({
        where: {
          userId,
          date: And(
            MoreThanOrEqual(localDateOnly(rangeStart)),
            LessThan(localDateOnly(window.weekEnd)),
          ),
        },
        relations: ['exercises'],
        order: { date: 'ASC' },
      }),
    ]);

    const actualMeters = this.runMetersInWeek(activities, window);
    const strengthSets = this.strengthSetsInWeek(workouts, window);
    const excessAlert = buildExcessAlert({
      weekStart: window.weekStart,
      activities,
      strengthWorkouts: workouts,
      hasPlan,
      plannedMeters,
      checkInLevel: checkInRow?.level ?? null,
      now,
    });

    return {
      week_start: weekStartIso,
      has_plan: hasPlan,
      run: { planned_meters: plannedMeters, actual_meters: actualMeters },
      strength_volume_sets: strengthSets,
      check_in: checkIn,
      excess_alert: excessAlert,
    };
  }

  async getCheckIns(
    userId: string,
    now: Date = new Date(),
  ): Promise<WeeklyCheckInsView> {
    const currentStart = startOfLocalWeek(now);
    const currentIso = currentStart.toISOString();
    const weekEnd = new Date(currentStart.getTime());
    weekEnd.setDate(weekEnd.getDate() + 7);

    const rows = await this.checkInRepository.find({
      where: { userId },
      order: { weekStart: 'DESC' },
    });
    const currentRow = rows.find((row) => row.weekStart === currentIso) ?? null;
    const history = rows
      .filter((row) => row.weekStart < currentIso)
      .sort((a, b) => b.weekStart.localeCompare(a.weekStart))
      .map((row) => this.toCheckInView(row, now));

    return {
      current_week_start: currentIso,
      current: {
        editable: now.getTime() < weekEnd.getTime(),
        check_in: currentRow ? this.toCheckInView(currentRow, now) : null,
      },
      history,
    };
  }

  async saveCheckIn(
    userId: string,
    rawWeekStart: string,
    dto: PutWeeklyCheckInDto,
    now: Date = new Date(),
  ): Promise<WeeklyCheckInView> {
    const window = this.resolveWindow(rawWeekStart, now);
    const weekStartIso = window.weekStart.toISOString();
    const currentStart = startOfLocalWeek(now);

    if (window.weekStart.getTime() > currentStart.getTime()) {
      throw new BadRequestException({
        code: 'CHECKIN_NOT_OPEN',
        message: 'O Check-in semanal só pode ser registrado na semana atual.',
      });
    }
    if (
      window.weekStart.getTime() < currentStart.getTime() ||
      now.getTime() >= window.weekEnd.getTime()
    ) {
      throw new BadRequestException({
        code: 'CHECKIN_FROZEN',
        message:
          'O Check-in desta semana já foi congelado e não pode ser alterado.',
      });
    }

    const level = this.validateLevel(dto?.level);
    const note = this.validateNote(dto?.note);

    const existing = await this.checkInRepository.findOne({
      where: { userId, weekStart: weekStartIso },
    });
    if (existing) {
      existing.level = level;
      existing.note = note;
      const saved = await this.checkInRepository.save(existing);
      return this.toCheckInView(saved, now);
    }

    const created = this.checkInRepository.create({
      userId,
      weekStart: weekStartIso,
      level,
      note,
    });
    try {
      const saved = await this.checkInRepository.save(created);
      return this.toCheckInView(saved, now);
    } catch (err) {
      if (!this.isUniqueViolation(err)) throw err;

      const concurrent = await this.checkInRepository.findOne({
        where: { userId, weekStart: weekStartIso },
      });
      if (!concurrent) throw err;
      concurrent.level = level;
      concurrent.note = note;
      const saved = await this.checkInRepository.save(concurrent);
      return this.toCheckInView(saved, now);
    }
  }

  private validateLevel(raw: unknown): WeeklyCheckInLevel {
    if (
      typeof raw !== 'string' ||
      !WEEKLY_CHECK_IN_LEVELS.includes(raw as WeeklyCheckInLevel)
    ) {
      throw this.invalidCheckIn();
    }
    return raw as WeeklyCheckInLevel;
  }

  private validateNote(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string') throw this.invalidCheckIn();
    const trimmed = raw.trim();
    if (trimmed.length > WEEKLY_CHECK_IN_NOTE_MAX_LENGTH) {
      throw this.invalidCheckIn();
    }
    return trimmed.length === 0 ? null : trimmed;
  }

  private invalidCheckIn(): BadRequestException {
    return new BadRequestException({
      code: 'INVALID_CHECKIN',
      message:
        'Check-in inválido: informe nível leve, adequado, pesado ou muito_pesado e nota de até 500 caracteres.',
    });
  }

  private isUniqueViolation(err: unknown): boolean {
    const record = err as {
      code?: string;
      driverError?: { code?: string };
    };
    return record?.code === '23505' || record?.driverError?.code === '23505';
  }

  private resolveWindow(
    rawWeekStart: string | undefined,
    now: Date,
  ): TrainingWeekWindow {
    const window = resolveTrainingWeekWindow(rawWeekStart, now);
    if (!window) {
      throw new BadRequestException({
        code: 'INVALID_WEEK',
        message:
          'weekStart deve ser a segunda-feira da semana, em YYYY-MM-DD ou ISO.',
      });
    }
    return window;
  }

  private async findPlan(
    userId: string,
    window: TrainingWeekWindow,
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

  private plannedMetersFor(plan: TrainingPlan): number {
    return (plan.sessions ?? [])
      .filter((session) => session.type !== 'rest')
      .reduce((sum, session) => sum + (session.plannedDistance ?? 0), 0);
  }

  private runMetersInWeek(
    activities: Activity[],
    window: TrainingWeekWindow,
  ): number {
    return activities
      .filter((activity) => {
        if (!RUN_SPORTS.includes(activity.sport_type)) return false;
        const date = activity.start_date;
        return (
          date instanceof Date &&
          date.getTime() >= window.weekStart.getTime() &&
          date.getTime() < window.weekEnd.getTime()
        );
      })
      .reduce((sum, activity) => sum + (activity.distance ?? 0), 0);
  }

  private strengthSetsInWeek(
    workouts: StrengthWorkout[],
    window: TrainingWeekWindow,
  ): number {
    const start = localDateOnly(window.weekStart);
    const end = localDateOnly(window.weekEnd);
    return workouts
      .filter(
        (workout) =>
          workout.completed && workout.date >= start && workout.date < end,
      )
      .reduce(
        (sum, workout) =>
          sum +
          (workout.exercises ?? []).reduce(
            (exerciseSum, exercise) => exerciseSum + (exercise.sets ?? 0),
            0,
          ),
        0,
      );
  }

  private toCheckInView(row: WeeklyCheckIn, now: Date): WeeklyCheckInView {
    const start = new Date(row.weekStart);
    const end = new Date(start.getTime());
    end.setDate(end.getDate() + 7);
    const editable =
      now.getTime() >= start.getTime() && now.getTime() < end.getTime();

    return {
      id: row.id,
      week_start: row.weekStart,
      level: row.level,
      note: row.note ?? null,
      editable,
      created_at: row.createdAt ? row.createdAt.toISOString() : null,
      updated_at: row.updatedAt ? row.updatedAt.toISOString() : null,
    };
  }
}
