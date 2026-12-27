import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, Not, Repository } from 'typeorm';
import { StrengthWorkout } from './entities/strength-workout.entity';
import { StrengthWorkoutExercise } from './entities/strength-workout-exercise.entity';
import { CreateStrengthWorkoutDto } from './dto/create-strength-workout.dto';
import { CopyStrengthWorkoutDto } from './dto/copy-strength-workout.dto';
import { UpdateStrengthWorkoutDto } from './dto/update-strength-workout.dto';

export interface StrengthWorkoutHistoryEntry {
  date: string;
  sets: number;
  reps: number;
  load_kg: number;
}

export interface StrengthWorkoutExerciseView {
  id: string;
  position: number;
  name: string;
  sets: number;
  reps: number;
  load_kg: number;
  history?: StrengthWorkoutHistoryEntry[];
}

export interface StrengthWorkoutView {
  id: string;
  user_id: string;
  date: string;
  name: string;
  completed: boolean;
  created_at: string | null;
  updated_at: string | null;
  exercises: StrengthWorkoutExerciseView[];
}

interface NormalizedExercise {
  name: string;
  sets: number;
  reps: number;
  loadKg: number;
}

type WorkoutRecord = Omit<StrengthWorkout, 'generateId'>;

@Injectable()
export class StrengthWorkoutsService {
  constructor(
    @InjectRepository(StrengthWorkout)
    private readonly workoutRepository: Repository<StrengthWorkout>,
    @InjectRepository(StrengthWorkoutExercise)
    private readonly exerciseRepository: Repository<StrengthWorkoutExercise>,
  ) {}

  async findAll(userId: string): Promise<StrengthWorkoutView[]> {
    const workouts = await this.workoutRepository.find({
      where: { userId },
      relations: ['exercises'],
      order: { date: 'DESC' },
    });
    return workouts.map((workout) => this.toSummary(workout));
  }

  async findByDate(
    userId: string,
    date: unknown,
  ): Promise<StrengthWorkoutView | null> {
    const validDate = this.requireValidDate(date);
    const workout = await this.workoutRepository.findOne({
      where: { userId, date: validDate },
      relations: ['exercises'],
    });
    return workout ? this.toSummary(workout) : null;
  }

  async findOne(userId: string, id: string): Promise<StrengthWorkoutView> {
    this.assertUuid(id);
    const workout = await this.workoutRepository.findOne({
      where: { id, userId },
      relations: ['exercises'],
    });
    if (!workout) {
      throw this.workoutNotFound();
    }
    return this.toDetail(workout);
  }

  async create(
    userId: string,
    dto: CreateStrengthWorkoutDto,
  ): Promise<StrengthWorkoutView> {
    const date = this.requireValidDate(dto?.date);
    const normalized = this.normalizeInput(dto?.name, dto?.exercises);

    const persisted = await this.persistNewWorkout(userId, date, normalized);

    return this.toDetail(
      this.withExercises(persisted.workout, persisted.exercises),
    );
  }

  async copy(
    userId: string,
    id: string,
    dto: CopyStrengthWorkoutDto,
  ): Promise<StrengthWorkoutView> {
    this.assertUuid(id);
    const date = this.requireValidDate(dto?.date);

    const persisted = await this.persistNewWorkout(
      userId,
      date,
      async (workoutRepository) => {
        const origin = await workoutRepository.findOne({
          where: { id, userId },
          relations: ['exercises'],
        });
        if (!origin) {
          throw this.workoutNotFound();
        }
        return {
          name: origin.name,
          exercises: this.sortedExercises(origin).map((exercise) => ({
            name: exercise.name,
            sets: exercise.sets,
            reps: exercise.reps,
            loadKg: exercise.loadKg,
          })),
        };
      },
    );

    return this.toDetail(
      this.withExercises(persisted.workout, persisted.exercises),
    );
  }

  async update(
    userId: string,
    id: string,
    dto: UpdateStrengthWorkoutDto,
  ): Promise<StrengthWorkoutView> {
    this.assertUuid(id);
    const normalized = this.normalizeInput(dto?.name, dto?.exercises);

    const persisted = await this.workoutRepository.manager.transaction(
      async (manager) => {
        const workoutRepository = manager.getRepository(StrengthWorkout);
        const exerciseRepository = manager.getRepository(
          StrengthWorkoutExercise,
        );

        const workout = await workoutRepository.findOne({
          where: { id, userId },
        });
        if (!workout) {
          throw this.workoutNotFound();
        }

        workout.name = normalized.name;
        const savedWorkout = await workoutRepository.save(workout);

        await exerciseRepository.delete({ workoutId: id });

        const rows = exerciseRepository.create(
          this.exerciseRows(id, normalized.exercises),
        );
        const savedExercises = await exerciseRepository.save(rows);

        return { workout: savedWorkout, exercises: savedExercises };
      },
    );

    return this.toDetail(
      this.withExercises(persisted.workout, persisted.exercises),
    );
  }

  async complete(userId: string, id: string): Promise<StrengthWorkoutView> {
    return this.setCompleted(userId, id, true);
  }

  async uncomplete(userId: string, id: string): Promise<StrengthWorkoutView> {
    return this.setCompleted(userId, id, false);
  }

  private async setCompleted(
    userId: string,
    id: string,
    completed: boolean,
  ): Promise<StrengthWorkoutView> {
    this.assertUuid(id);
    const workout = await this.workoutRepository.findOne({
      where: { id, userId },
      relations: ['exercises'],
    });
    if (!workout) {
      throw this.workoutNotFound();
    }
    if (workout.completed !== completed) {
      workout.completed = completed;
      const saved = await this.workoutRepository.save(workout);
      return this.toDetail(this.withExercises(saved, workout.exercises ?? []));
    }
    return this.toDetail(workout);
  }

  async remove(
    userId: string,
    id: string,
  ): Promise<{ deleted: true; id: string }> {
    this.assertUuid(id);
    const workout = await this.workoutRepository.findOne({
      where: { id, userId },
    });
    if (!workout) {
      throw this.workoutNotFound();
    }
    await this.workoutRepository.delete({ id, userId });
    return { deleted: true, id };
  }

  private async persistNewWorkout(
    userId: string,
    date: string,
    source:
      | {
          name: string;
          exercises: NormalizedExercise[];
        }
      | ((workoutRepository: Repository<StrengthWorkout>) => Promise<{
          name: string;
          exercises: NormalizedExercise[];
        }>),
  ): Promise<{
    workout: StrengthWorkout;
    exercises: StrengthWorkoutExercise[];
  }> {
    try {
      return await this.workoutRepository.manager.transaction(
        async (manager) => {
          const workoutRepository = manager.getRepository(StrengthWorkout);
          const exerciseRepository = manager.getRepository(
            StrengthWorkoutExercise,
          );

          const resolved =
            typeof source === 'function'
              ? await source(workoutRepository)
              : source;

          const existing = await workoutRepository.findOne({
            where: { userId, date },
          });
          if (existing) {
            throw this.dateTaken(existing.id);
          }

          const created = await workoutRepository.save(
            workoutRepository.create({
              userId,
              date,
              name: resolved.name,
              completed: false,
            }),
          );

          const rows = exerciseRepository.create(
            this.exerciseRows(created.id, resolved.exercises),
          );
          const savedExercises = await exerciseRepository.save(rows);

          return { workout: created, exercises: savedExercises };
        },
      );
    } catch (err) {
      if (this.isUniqueViolation(err)) {
        const existing = await this.workoutRepository.findOne({
          where: { userId, date },
        });
        if (existing) {
          throw this.dateTaken(existing.id);
        }
      }
      throw err;
    }
  }

  private requireValidDate(value: unknown): string {
    if (typeof value !== 'string' || !this.isValidLocalDate(value)) {
      throw new BadRequestException({
        code: 'INVALID_STRENGTH_DATE',
        message: 'Informe uma data válida no formato AAAA-MM-DD.',
      });
    }
    return value;
  }

  private isValidLocalDate(value: string): boolean {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return false;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return false;

    const date = new Date(0);
    date.setHours(0, 0, 0, 0);
    date.setFullYear(year, month - 1, day);
    return (
      date.getFullYear() === year &&
      date.getMonth() === month - 1 &&
      date.getDate() === day
    );
  }

  private normalizeInput(
    name: unknown,
    exercises: unknown,
  ): { name: string; exercises: NormalizedExercise[] } {
    const trimmedName = typeof name === 'string' ? name.trim() : '';
    if (!trimmedName) {
      throw this.invalidWorkout();
    }

    if (!Array.isArray(exercises) || exercises.length === 0) {
      throw this.invalidWorkout();
    }

    const normalized = exercises.map((raw) => {
      const item = raw as Partial<NormalizedExercise> | null | undefined;
      const exerciseName =
        typeof item?.name === 'string' ? item.name.trim() : '';
      if (!exerciseName) {
        throw this.invalidWorkout();
      }
      const sets = item?.sets;
      const reps = item?.reps;
      const loadKg = item?.loadKg;
      if (typeof sets !== 'number' || !Number.isInteger(sets) || sets < 1) {
        throw this.invalidWorkout();
      }
      if (typeof reps !== 'number' || !Number.isInteger(reps) || reps < 1) {
        throw this.invalidWorkout();
      }
      if (
        typeof loadKg !== 'number' ||
        !Number.isFinite(loadKg) ||
        loadKg < 0
      ) {
        throw this.invalidWorkout();
      }
      return { name: exerciseName, sets, reps, loadKg };
    });

    return { name: trimmedName, exercises: normalized };
  }

  private assertUuid(id: unknown): asserts id is string {
    const valid =
      typeof id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      );
    if (!valid) {
      throw this.workoutNotFound();
    }
  }

  private invalidWorkout(): BadRequestException {
    return new BadRequestException({
      code: 'INVALID_STRENGTH_WORKOUT',
      message:
        'O treino de força precisa de nome, pelo menos um exercício e valores válidos.',
    });
  }

  private dateTaken(workoutId: string): BadRequestException {
    return new BadRequestException({
      code: 'STRENGTH_WORKOUT_DATE_TAKEN',
      message: 'Já existe um treino de força nesta data.',
      workoutId,
    });
  }

  private workoutNotFound() {
    return new NotFoundException({
      code: 'STRENGTH_WORKOUT_NOT_FOUND',
      message: 'Treino de força não encontrado.',
    });
  }

  private isUniqueViolation(err: unknown): boolean {
    const record = err as {
      code?: string;
      driverError?: { code?: string };
    };
    return record?.code === '23505' || record?.driverError?.code === '23505';
  }

  private withExercises(
    workout: StrengthWorkout,
    exercises: StrengthWorkoutExercise[],
  ): StrengthWorkout {
    return { ...workout, exercises } as StrengthWorkout;
  }

  private sortedExercises(workout: WorkoutRecord): StrengthWorkoutExercise[] {
    return [...(workout.exercises ?? [])].sort(
      (a, b) => a.position - b.position,
    );
  }

  private exerciseRows(
    workoutId: string,
    exercises: NormalizedExercise[],
  ): Partial<StrengthWorkoutExercise>[] {
    return exercises.map((exercise, position) => ({
      workoutId,
      position,
      name: exercise.name,
      sets: exercise.sets,
      reps: exercise.reps,
      loadKg: exercise.loadKg,
    }));
  }

  private toSummary(workout: WorkoutRecord): StrengthWorkoutView {
    const exercises = this.sortedExercises(workout);
    return {
      id: workout.id,
      user_id: workout.userId,
      date: workout.date,
      name: workout.name,
      completed: workout.completed,
      created_at: workout.createdAt ? workout.createdAt.toISOString() : null,
      updated_at: workout.updatedAt ? workout.updatedAt.toISOString() : null,
      exercises: exercises.map((exercise) => ({
        id: exercise.id,
        position: exercise.position,
        name: exercise.name,
        sets: exercise.sets,
        reps: exercise.reps,
        load_kg: exercise.loadKg,
      })),
    };
  }

  private async toDetail(workout: WorkoutRecord): Promise<StrengthWorkoutView> {
    const summary = this.toSummary(workout);
    const exercises = [...summary.exercises];
    for (const exercise of exercises) {
      exercise.history = await this.loadHistory(
        workout.userId,
        workout.id,
        exercise.name,
      );
    }
    return { ...summary, exercises };
  }

  async findInDateRange(
    userId: string,
    fromYmd: string,
    toYmd: string,
  ): Promise<StrengthWorkout[]> {
    const workouts = await this.workoutRepository.find({
      where: { userId, date: Between(fromYmd, toYmd) },
      relations: ['exercises'],
      order: { date: 'ASC' },
    });
    for (const workout of workouts) {
      workout.exercises = this.sortedExercises(workout);
    }
    return workouts;
  }

  async findForCoach(
    userId: string,
    now: Date = new Date(),
  ): Promise<StrengthWorkout[]> {
    const from = new Date(now.getTime());
    from.setHours(0, 0, 0, 0);
    from.setDate(from.getDate() - 14);

    const to = new Date(now.getTime());
    to.setHours(0, 0, 0, 0);
    to.setDate(to.getDate() + 14);

    return this.findInDateRange(
      userId,
      this.formatLocalDate(from),
      this.formatLocalDate(to),
    );
  }

  private formatLocalDate(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  private async loadHistory(
    userId: string,
    workoutId: string,
    name: string,
  ): Promise<StrengthWorkoutHistoryEntry[]> {
    const rows = await this.exerciseRepository.find({
      where: {
        name,
        workout: {
          userId,
          completed: true,
          id: Not(workoutId),
        },
      },
      relations: ['workout'],
      order: { workout: { date: 'DESC' } },
      take: 3,
    });

    return rows.map((row) => ({
      date: row.workout?.date ?? '',
      sets: row.sets,
      reps: row.reps,
      load_kg: row.loadKg,
    }));
  }
}
