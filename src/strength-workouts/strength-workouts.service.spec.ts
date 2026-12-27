import { HttpException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { FindOperator } from 'typeorm';
import { StrengthWorkout } from './entities/strength-workout.entity';
import { StrengthWorkoutExercise } from './entities/strength-workout-exercise.entity';
import { StrengthWorkoutsService } from './strength-workouts.service';

const uuid = (n: number) =>
  `0190a000-0000-7000-8000-${String(n).padStart(12, '0')}`;

const FIXED_CREATED_AT = new Date('2026-12-20T10:00:00.000Z');

function localYmd(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

interface DbState {
  workouts: StrengthWorkout[];
  exercises: StrengthWorkoutExercise[];
}

function makeWorkout(
  overrides: Partial<StrengthWorkout> = {},
): StrengthWorkout {
  return {
    id: uuid(1),
    userId: 'user-1',
    date: '2026-12-20',
    name: 'Upper 1',
    completed: false,
    createdAt: FIXED_CREATED_AT,
    updatedAt: FIXED_CREATED_AT,
    ...overrides,
  } as StrengthWorkout;
}

function makeExercise(
  overrides: Partial<StrengthWorkoutExercise> = {},
): StrengthWorkoutExercise {
  return {
    id: uuid(500),
    workoutId: uuid(1),
    position: 0,
    name: 'Supino reto',
    sets: 3,
    reps: 10,
    loadKg: 40,
    ...overrides,
  } as StrengthWorkoutExercise;
}

function matchesValue(actual: unknown, expected: unknown): boolean {
  if (expected instanceof FindOperator) {
    const operator = expected as unknown as {
      _type?: string;
      type?: string;
      value: unknown;
      child?: FindOperator;
    };
    const type = operator._type ?? operator.type;
    if (type === 'not') return actual !== operator.value;
    if (type === 'in') {
      return (operator.value as unknown[]).some((item) => item === actual);
    }
    if (type === 'between') {
      const [from, to] = operator.value as [unknown, unknown];
      return (
        (actual as string) >= (from as string) &&
        (actual as string) <= (to as string)
      );
    }
    throw new Error(`FindOperator não suportado no dublê: ${type}`);
  }
  if (
    expected !== null &&
    typeof expected === 'object' &&
    !(expected instanceof Date) &&
    !Array.isArray(expected)
  ) {
    if (actual === null || typeof actual !== 'object') return false;
    return Object.entries(expected as Record<string, unknown>).every(
      ([key, value]) =>
        matchesValue((actual as Record<string, unknown>)[key], value),
    );
  }
  return actual === expected;
}

function matchesWhere(
  row: Record<string, unknown>,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([key, expected]) =>
    matchesValue(row[key], expected),
  );
}

function orderValue(row: Record<string, unknown>, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === 'object'
          ? (value as Record<string, unknown>)[key]
          : undefined,
      row,
    );
}

function compareOrder(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  order: Record<string, unknown>,
): number {
  for (const [key, direction] of Object.entries(order)) {
    if (direction !== null && typeof direction === 'object') {
      const aNested = orderValue(a, key) as Record<string, unknown> | undefined;
      const bNested = orderValue(b, key) as Record<string, unknown> | undefined;
      if (aNested && bNested) {
        const nested = compareOrder(
          aNested,
          bNested,
          direction as Record<string, unknown>,
        );
        if (nested !== 0) return nested;
      }
      continue;
    }
    const aValue = orderValue(a, key);
    const bValue = orderValue(b, key);
    let result = 0;
    if (typeof aValue === 'string' && typeof bValue === 'string') {
      result = aValue.localeCompare(bValue);
    } else if (typeof aValue === 'number' && typeof bValue === 'number') {
      result = aValue - bValue;
    }
    if (result !== 0) return direction === 'DESC' ? -result : result;
  }
  return 0;
}

interface FindOptionsLike {
  where?: Record<string, unknown>;
  relations?: string[];
  order?: Record<string, unknown>;
  take?: number;
}

function createMemoryDb(initial: DbState = { workouts: [], exercises: [] }) {
  let state: DbState = structuredClone(initial);
  const externalWorkouts: StrengthWorkout[] = [];
  let sequence = 1000;
  let beforeWorkoutSave: ((workout: StrengthWorkout) => void) | null = null;

  const nextId = () => uuid(++sequence);
  const allWorkouts = () => [...state.workouts, ...externalWorkouts];

  const materialize = (
    kind: 'workout' | 'exercise',
    row: StrengthWorkout | StrengthWorkoutExercise,
    relations: string[] = [],
  ): Record<string, unknown> => {
    const base: Record<string, unknown> = { ...row };
    if (kind === 'workout' && relations.includes('exercises')) {
      base.exercises = state.exercises
        .filter((exercise) => exercise.workoutId === row.id)
        .map((exercise) => ({ ...exercise }));
    }
    if (kind === 'exercise') {
      const workout = allWorkouts().find(
        (item) => item.id === (row as StrengthWorkoutExercise).workoutId,
      );
      const related = workout ? { ...workout } : undefined;
      base.workout = related;
      if (!relations.includes('workout')) delete base.workoutForQuery;
    }
    return base;
  };

  const queryRows = (
    kind: 'workout' | 'exercise',
    options: FindOptionsLike = {},
  ): Record<string, unknown>[] => {
    const source: Array<StrengthWorkout | StrengthWorkoutExercise> =
      kind === 'workout' ? allWorkouts() : state.exercises;
    let rows = source.map((row) =>
      materialize(kind, row, ['exercises', 'workout']),
    );
    if (options.where) {
      rows = rows.filter((row) => matchesWhere(row, options.where ?? {}));
    }
    if (options.order) {
      const order = options.order;
      rows = [...rows].sort((a, b) => compareOrder(a, b, order));
    }
    if (typeof options.take === 'number') {
      rows = rows.slice(0, options.take);
    }
    return rows.map((row) => {
      const visible: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(row)) {
        if (key === 'workoutForQuery') continue;
        if (key === 'workout' && !options.relations?.includes('workout')) {
          continue;
        }
        if (key === 'exercises' && !options.relations?.includes('exercises')) {
          continue;
        }
        visible[key] = value;
      }
      return visible;
    });
  };

  const saveOne = (
    kind: 'workout' | 'exercise',
    value: Record<string, unknown>,
  ): Record<string, unknown> => {
    const persisted = { ...value };
    if (kind === 'workout') {
      delete persisted.exercises;
      delete persisted.workout;
      if (!persisted.id) persisted.id = nextId();
      const workout = persisted as unknown as StrengthWorkout;
      beforeWorkoutSave?.(workout);
      const duplicate = allWorkouts().find(
        (item) =>
          item.id !== workout.id &&
          item.userId === workout.userId &&
          item.date === workout.date,
      );
      if (duplicate) {
        throw Object.assign(
          new Error('duplicate key value violates unique constraint'),
          { code: '23505' },
        );
      }
      const existingIndex = state.workouts.findIndex(
        (item) => item.id === workout.id,
      );
      const now = new Date();
      const row: StrengthWorkout = {
        ...workout,
        createdAt:
          existingIndex >= 0
            ? state.workouts[existingIndex].createdAt
            : (workout.createdAt ?? now),
        updatedAt: now,
      };
      if (existingIndex >= 0) state.workouts[existingIndex] = row;
      else state.workouts.push(row);
      return { ...row };
    }

    delete persisted.workout;
    if (!persisted.id) persisted.id = nextId();
    const exercise = persisted as unknown as StrengthWorkoutExercise;
    const existingIndex = state.exercises.findIndex(
      (item) => item.id === exercise.id,
    );
    const row = { ...exercise };
    if (existingIndex >= 0) state.exercises[existingIndex] = row;
    else state.exercises.push(row);
    return { ...row };
  };

  const workoutRepository = {
    find: jest.fn((options: FindOptionsLike = {}) =>
      Promise.resolve(queryRows('workout', options)),
    ),
    findOne: jest.fn((options: FindOptionsLike = {}) =>
      Promise.resolve(queryRows('workout', options)[0] ?? null),
    ),
    create: jest.fn((value: Partial<StrengthWorkout>) => ({ ...value })),
    save: jest.fn(
      (value: Partial<StrengthWorkout> | Partial<StrengthWorkout>[]) => {
        if (Array.isArray(value)) {
          return Promise.resolve(
            value.map((item) =>
              saveOne('workout', item as Record<string, unknown>),
            ),
          );
        }
        return Promise.resolve(
          saveOne('workout', value as Record<string, unknown>),
        );
      },
    ),
    delete: jest.fn((criteria: Record<string, unknown>) => {
      const removedIds = state.workouts
        .filter((row) => matchesValue({ ...row }, criteria))
        .map((row) => row.id);
      state.workouts = state.workouts.filter(
        (row) => !removedIds.includes(row.id),
      );
      state.exercises = state.exercises.filter(
        (exercise) => !removedIds.includes(exercise.workoutId),
      );
      return Promise.resolve({ affected: removedIds.length });
    }),
  };

  const exerciseRepository = {
    find: jest.fn((options: FindOptionsLike = {}) =>
      Promise.resolve(queryRows('exercise', options)),
    ),
    findOne: jest.fn((options: FindOptionsLike = {}) =>
      Promise.resolve(queryRows('exercise', options)[0] ?? null),
    ),
    create: jest.fn(
      (
        value:
          | Partial<StrengthWorkoutExercise>
          | Partial<StrengthWorkoutExercise>[],
      ) =>
        Array.isArray(value)
          ? value.map((item) => ({ ...item }))
          : { ...value },
    ),
    save: jest.fn(
      (
        value:
          | Partial<StrengthWorkoutExercise>
          | Partial<StrengthWorkoutExercise>[],
      ) => {
        if (Array.isArray(value)) {
          return Promise.resolve(
            value.map((item) =>
              saveOne('exercise', item as Record<string, unknown>),
            ),
          );
        }
        return Promise.resolve(
          saveOne('exercise', value as Record<string, unknown>),
        );
      },
    ),
    delete: jest.fn((criteria: Record<string, unknown>) => {
      const before = state.exercises.length;
      state.exercises = state.exercises.filter(
        (row) => !matchesValue({ ...row }, criteria),
      );
      return Promise.resolve({ affected: before - state.exercises.length });
    }),
  };

  const manager = {
    getRepository: jest.fn((entity: unknown) => {
      if (entity === StrengthWorkout) return workoutRepository;
      if (entity === StrengthWorkoutExercise) return exerciseRepository;
      throw new Error('repositório inesperado no dublê');
    }),
  };

  const workoutRepositoryWithTransaction = Object.assign(workoutRepository, {
    manager: {
      transaction: jest.fn(
        async <T>(callback: (entityManager: typeof manager) => Promise<T>) => {
          const snapshot = structuredClone(state);
          try {
            return await callback(manager);
          } catch (err) {
            state = snapshot;
            throw err;
          }
        },
      ),
    },
  });

  return {
    workoutRepository: workoutRepositoryWithTransaction,
    exerciseRepository,
    manager,
    get state() {
      return state;
    },
    setBeforeWorkoutSave(hook: ((workout: StrengthWorkout) => void) | null) {
      beforeWorkoutSave = hook;
    },
    addExternalWorkout(row: StrengthWorkout) {
      externalWorkouts.push({ ...row });
    },
  };
}

async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<Record<string, unknown>> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(HttpException);
  const exception = caught as HttpException;
  expect(exception.getStatus()).toBe(status);
  const response = exception.getResponse() as Record<string, unknown>;
  expect(response.code).toBe(code);
  return response;
}

describe('StrengthWorkoutsService', () => {
  let service: StrengthWorkoutsService;
  let db: ReturnType<typeof createMemoryDb>;

  async function build(initial: DbState = { workouts: [], exercises: [] }) {
    db = createMemoryDb(initial);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        StrengthWorkoutsService,
        {
          provide: getRepositoryToken(StrengthWorkout),
          useValue: db.workoutRepository,
        },
        {
          provide: getRepositoryToken(StrengthWorkoutExercise),
          useValue: db.exerciseRepository,
        },
      ],
    }).compile();

    service = module.get<StrengthWorkoutsService>(StrengthWorkoutsService);
  }

  function baseDto(overrides: Record<string, unknown> = {}) {
    return {
      date: '2026-12-20',
      name: '  Upper 1  ',
      exercises: [
        { name: '  Supino reto  ', sets: 3, reps: 10, loadKg: 40 },
        { name: 'Remada', sets: 4, reps: 8, loadKg: 0 },
      ],
      ...overrides,
    };
  }

  describe('criação e validação', () => {
    it('cria treino em data passada, hoje e futura com nome trimado e ordem dos exercícios', async () => {
      await build();
      const today = localYmd(new Date());

      const past = await service.create(
        'user-1',
        baseDto({ date: '2020-01-15' }),
      );
      const current = await service.create(
        'user-1',
        baseDto({ date: today, name: '  Hoje  ' }),
      );
      const future = await service.create(
        'user-1',
        baseDto({ date: '2030-12-31', name: '  Futuro  ' }),
      );

      expect(past).toMatchObject({
        user_id: 'user-1',
        date: '2020-01-15',
        name: 'Upper 1',
        completed: false,
      });
      expect(past.exercises.map((item) => item.position)).toEqual([0, 1]);
      expect(past.exercises.map((item) => item.name)).toEqual([
        'Supino reto',
        'Remada',
      ]);
      expect(past.exercises[0].load_kg).toBe(40);
      expect(past.exercises[1].load_kg).toBe(0);
      expect(past.exercises.every((item) => Array.isArray(item.history))).toBe(
        true,
      );
      expect(past.created_at).toBe(
        (
          db.state.workouts.find((w) => w.date === '2020-01-15')
            ?.createdAt as Date
        ).toISOString(),
      );
      expect(current.date).toBe(today);
      expect(future.date).toBe('2030-12-31');
      expect(db.state.workouts).toHaveLength(3);
      expect(db.state.workouts.every((item) => item.completed === false)).toBe(
        true,
      );
    });

    it('recusa data ausente, fora de YYYY-MM-DD ou inexistente com INVALID_STRENGTH_DATE', async () => {
      await build();

      for (const date of [
        undefined,
        null,
        '',
        '2026/12/20',
        '2026-2-30',
        '2026-02-30',
        '2026-13-01',
        '2026-04-31',
      ]) {
        await expectHttpError(
          service.create('user-1', baseDto({ date })),
          400,
          'INVALID_STRENGTH_DATE',
        );
      }

      expect(db.state.workouts).toHaveLength(0);
      expect(db.state.exercises).toHaveLength(0);
    });

    it('recusa nome vazio, lista vazia, séries/repetições inválidas e carga negativa com INVALID_STRENGTH_WORKOUT', async () => {
      await build();
      const invalidDtos = [
        baseDto({ name: '   ' }),
        baseDto({ name: undefined }),
        baseDto({ exercises: [] }),
        baseDto({ exercises: undefined }),
        baseDto({
          exercises: [{ name: '  ', sets: 3, reps: 10, loadKg: 10 }],
        }),
        baseDto({
          exercises: [{ name: 'Agachamento', sets: 0, reps: 10, loadKg: 10 }],
        }),
        baseDto({
          exercises: [{ name: 'Agachamento', sets: 1.5, reps: 10, loadKg: 10 }],
        }),
        baseDto({
          exercises: [{ name: 'Agachamento', sets: 3, reps: 0, loadKg: 10 }],
        }),
        baseDto({
          exercises: [{ name: 'Agachamento', sets: 3, reps: -2, loadKg: 10 }],
        }),
        baseDto({
          exercises: [{ name: 'Agachamento', sets: 3, reps: 10, loadKg: -1 }],
        }),
      ];

      for (const dto of invalidDtos) {
        await expectHttpError(
          service.create('user-1', dto),
          400,
          'INVALID_STRENGTH_WORKOUT',
        );
      }
      expect(db.state.workouts).toHaveLength(0);
      expect(db.state.exercises).toHaveLength(0);
    });

    it('recusa criar ou copiar na data ocupada com STRENGTH_WORKOUT_DATE_TAKEN e workoutId', async () => {
      const existing = makeWorkout({
        id: uuid(1),
        userId: 'user-1',
        date: '2026-12-20',
      });
      const origin = makeWorkout({
        id: uuid(2),
        userId: 'user-1',
        date: '2026-12-21',
      });
      await build({
        workouts: [existing, origin],
        exercises: [makeExercise({ id: uuid(10), workoutId: origin.id })],
      });

      const createResponse = await expectHttpError(
        service.create('user-1', baseDto({ date: '2026-12-20' })),
        400,
        'STRENGTH_WORKOUT_DATE_TAKEN',
      );
      expect(createResponse.workoutId).toBe(existing.id);

      const copyResponse = await expectHttpError(
        service.copy('user-1', origin.id, { date: '2026-12-20' }),
        400,
        'STRENGTH_WORKOUT_DATE_TAKEN',
      );
      expect(copyResponse.workoutId).toBe(existing.id);
      expect(db.state.workouts.map((item) => item.id)).toEqual([
        existing.id,
        origin.id,
      ]);
      expect(db.state.exercises).toHaveLength(1);

      const otherUser = await service.create(
        'user-2',
        baseDto({ date: '2026-12-20' }),
      );
      expect(otherUser.user_id).toBe('user-2');
    });

    it('em colisão concorrente pelo único (userId, date) relê o existente e não deixa parcial', async () => {
      await build();
      const competitor = makeWorkout({
        id: uuid(900),
        userId: 'user-1',
        date: '2026-12-20',
      });
      db.setBeforeWorkoutSave(() => {
        db.addExternalWorkout(competitor);
      });

      const createResponse = await expectHttpError(
        service.create('user-1', baseDto({ date: '2026-12-20' })),
        400,
        'STRENGTH_WORKOUT_DATE_TAKEN',
      );
      expect(createResponse.workoutId).toBe(competitor.id);
      expect(db.state.workouts).toHaveLength(0);
      expect(db.state.exercises).toHaveLength(0);

      const copyOrigin = makeWorkout({
        id: uuid(901),
        userId: 'user-1',
        date: '2026-12-19',
      });
      const copyExisting = makeWorkout({
        id: uuid(902),
        userId: 'user-1',
        date: '2026-12-18',
      });
      db.state.exercises.push(
        makeExercise({
          id: uuid(903),
          workoutId: copyOrigin.id,
          name: 'Agachamento',
        }),
      );
      db.state.workouts.push(copyOrigin);
      let injected = false;
      db.setBeforeWorkoutSave((workout) => {
        if (!injected && workout.date === '2026-12-18') {
          injected = true;
          db.addExternalWorkout(copyExisting);
        }
      });

      const copyResponse = await expectHttpError(
        service.copy('user-1', copyOrigin.id, { date: '2026-12-18' }),
        400,
        'STRENGTH_WORKOUT_DATE_TAKEN',
      );
      expect(copyResponse.workoutId).toBe(copyExisting.id);
      expect(db.state.workouts.map((item) => item.id)).toEqual([copyOrigin.id]);
      expect(db.state.exercises).toHaveLength(1);
      expect(db.state.workouts.some((item) => item.date === '2026-12-18')).toBe(
        false,
      );
    });
  });

  describe('listagem, busca por data e detalhe', () => {
    it('lista treinos do atleta por data desc com exercícios por position e sem histórico', async () => {
      const older = makeWorkout({
        id: uuid(1),
        userId: 'user-1',
        date: '2026-12-18',
        name: 'Lower',
      });
      const newer = makeWorkout({
        id: uuid(2),
        userId: 'user-1',
        date: '2026-12-22',
        name: 'Upper 2',
      });
      const otherUser = makeWorkout({
        id: uuid(3),
        userId: 'user-2',
        date: '2026-12-21',
        name: 'De outro atleta',
      });
      await build({
        workouts: [older, newer, otherUser],
        exercises: [
          makeExercise({
            id: uuid(10),
            workoutId: older.id,
            position: 1,
            name: 'Remada',
            sets: 4,
            reps: 8,
            loadKg: 30,
          }),
          makeExercise({
            id: uuid(11),
            workoutId: older.id,
            position: 0,
            name: 'Agachamento',
            sets: 3,
            reps: 10,
            loadKg: 60,
          }),
          makeExercise({
            id: uuid(12),
            workoutId: newer.id,
            position: 0,
            name: 'Supino reto',
            sets: 3,
            reps: 10,
            loadKg: 40,
          }),
        ],
      });

      const list = await service.findAll('user-1');

      expect(list.map((item) => item.date)).toEqual([
        '2026-12-22',
        '2026-12-18',
      ]);
      expect(list.map((item) => item.id)).toEqual([newer.id, older.id]);
      expect(list[1].exercises.map((item) => item.position)).toEqual([0, 1]);
      expect(list[1].exercises.map((item) => item.name)).toEqual([
        'Agachamento',
        'Remada',
      ]);
      expect(list[1]).toMatchObject({
        user_id: 'user-1',
        name: 'Lower',
        completed: false,
      });
      expect(list[1].created_at).toBe(FIXED_CREATED_AT.toISOString());
      expect(
        list.every((workout) =>
          workout.exercises.every(
            (exercise) => !Object.hasOwn(exercise, 'history'),
          ),
        ),
      ).toBe(true);
      await expect(service.findAll('user-3')).resolves.toEqual([]);
    });

    it('busca treino do atleta pela data e devolve null quando não existe', async () => {
      const workout = makeWorkout({
        id: uuid(1),
        userId: 'user-1',
        date: '2026-12-20',
      });
      const otherUser = makeWorkout({
        id: uuid(2),
        userId: 'user-2',
        date: '2026-12-21',
      });
      await build({
        workouts: [workout, otherUser],
        exercises: [
          makeExercise({
            id: uuid(10),
            workoutId: workout.id,
            position: 1,
            name: 'Remada',
          }),
          makeExercise({
            id: uuid(11),
            workoutId: workout.id,
            position: 0,
            name: 'Supino reto',
          }),
        ],
      });

      const found = await service.findByDate('user-1', '2026-12-20');
      expect(found).toMatchObject({
        id: workout.id,
        user_id: 'user-1',
        date: '2026-12-20',
      });
      expect(found?.exercises.map((item) => item.name)).toEqual([
        'Supino reto',
        'Remada',
      ]);
      expect(found?.exercises.every((item) => !('history' in item))).toBe(true);

      await expect(
        service.findByDate('user-1', '2026-12-21'),
      ).resolves.toBeNull();
      await expect(
        service.findByDate('user-1', '2026-12-19'),
      ).resolves.toBeNull();

      for (const date of [undefined, '2026-02-30', '20/12/2026']) {
        await expectHttpError(
          service.findByDate('user-1', date),
          400,
          'INVALID_STRENGTH_DATE',
        );
      }
    });

    it('detalha treino do atleta com histórico e devolve 404 para id malformado, inexistente ou de outro atleta', async () => {
      const workout = makeWorkout({
        id: uuid(1),
        userId: 'user-1',
        date: '2026-12-20',
      });
      const otherUser = makeWorkout({
        id: uuid(2),
        userId: 'user-2',
        date: '2026-12-21',
      });
      await build({
        workouts: [workout, otherUser],
        exercises: [
          makeExercise({
            id: uuid(10),
            workoutId: workout.id,
            position: 2,
            name: 'Remada',
          }),
          makeExercise({
            id: uuid(11),
            workoutId: workout.id,
            position: 0,
            name: 'Supino reto',
          }),
          makeExercise({
            id: uuid(12),
            workoutId: workout.id,
            position: 1,
            name: 'Agachamento',
          }),
        ],
      });

      const detail = await service.findOne('user-1', workout.id);
      expect(detail.id).toBe(workout.id);
      expect(detail.exercises.map((item) => item.position)).toEqual([0, 1, 2]);
      expect(
        detail.exercises.every((item) => Array.isArray(item.history)),
      ).toBe(true);

      await expectHttpError(
        service.findOne('user-1', 'nao-e-uuid'),
        404,
        'STRENGTH_WORKOUT_NOT_FOUND',
      );
      await expectHttpError(
        service.findOne('user-1', uuid(777)),
        404,
        'STRENGTH_WORKOUT_NOT_FOUND',
      );
      await expectHttpError(
        service.findOne('user-1', otherUser.id),
        404,
        'STRENGTH_WORKOUT_NOT_FOUND',
      );
    });
  });

  describe('edição, conclusão, cópia e exclusão', () => {
    it('edita nome e exercícios preservando id, date e completed antes e depois de concluído', async () => {
      const workout = makeWorkout({
        id: uuid(1),
        userId: 'user-1',
        date: '2026-12-20',
        name: 'Upper 1',
        completed: false,
      });
      await build({
        workouts: [workout],
        exercises: [
          makeExercise({
            id: uuid(10),
            workoutId: workout.id,
            position: 0,
            name: 'Antigo A',
          }),
          makeExercise({
            id: uuid(11),
            workoutId: workout.id,
            position: 1,
            name: 'Antigo B',
          }),
        ],
      });

      const beforeComplete = await service.update('user-1', workout.id, {
        name: '  Upper 1 editado  ',
        exercises: [
          { name: '  Remada  ', sets: 4, reps: 8, loadKg: 35 },
          { name: 'Supino reto', sets: 3, reps: 12, loadKg: 45 },
        ],
      });

      expect(beforeComplete).toMatchObject({
        id: workout.id,
        user_id: 'user-1',
        date: '2026-12-20',
        name: 'Upper 1 editado',
        completed: false,
      });
      expect(beforeComplete.exercises.map((item) => item.name)).toEqual([
        'Remada',
        'Supino reto',
      ]);
      expect(beforeComplete.exercises.map((item) => item.position)).toEqual([
        0, 1,
      ]);
      expect(beforeComplete.exercises.map((item) => item.id)).not.toContain(
        uuid(10),
      );
      expect(beforeComplete.exercises.map((item) => item.id)).not.toContain(
        uuid(11),
      );

      const completed = await service.complete('user-1', workout.id);
      expect(completed.completed).toBe(true);

      const afterComplete = await service.update('user-1', workout.id, {
        name: 'Upper 1 concluído',
        exercises: [{ name: 'Agachamento', sets: 5, reps: 5, loadKg: 80 }],
      });

      expect(afterComplete).toMatchObject({
        id: workout.id,
        date: '2026-12-20',
        name: 'Upper 1 concluído',
        completed: true,
      });
      expect(afterComplete.exercises.map((item) => item.name)).toEqual([
        'Agachamento',
      ]);
      expect(
        db.state.exercises.filter((item) => item.workoutId === workout.id),
      ).toHaveLength(1);
    });

    it('recusa edição sem exercício ou com nome vazio sem gravar', async () => {
      const workout = makeWorkout({
        id: uuid(1),
        userId: 'user-1',
        name: 'Original',
      });
      const otherUser = makeWorkout({
        id: uuid(2),
        userId: 'user-2',
        name: 'Outro',
      });
      await build({
        workouts: [workout, otherUser],
        exercises: [
          makeExercise({
            id: uuid(10),
            workoutId: workout.id,
            name: 'Supino reto',
          }),
        ],
      });

      for (const dto of [
        { name: 'Novo', exercises: [] },
        {
          name: '   ',
          exercises: [{ name: 'Supino', sets: 3, reps: 10, loadKg: 1 }],
        },
        {
          name: 'Novo',
          exercises: [{ name: '  ', sets: 3, reps: 10, loadKg: 1 }],
        },
        {
          name: 'Novo',
          exercises: [{ name: 'Supino', sets: 0, reps: 10, loadKg: 1 }],
        },
        {
          name: 'Novo',
          exercises: [{ name: 'Supino', sets: 3, reps: 10, loadKg: -5 }],
        },
      ]) {
        await expectHttpError(
          service.update('user-1', workout.id, dto),
          400,
          'INVALID_STRENGTH_WORKOUT',
        );
      }

      expect(
        db.state.workouts.find((item) => item.id === workout.id),
      ).toMatchObject({
        name: 'Original',
      });
      expect(
        db.state.exercises.filter((item) => item.workoutId === workout.id),
      ).toHaveLength(1);
      expect(
        db.state.exercises.find((item) => item.workoutId === workout.id)?.id,
      ).toBe(uuid(10));

      await expectHttpError(
        service.update('user-1', 'malformado', {
          name: 'Novo',
          exercises: [{ name: 'Supino', sets: 3, reps: 10, loadKg: 1 }],
        }),
        404,
        'STRENGTH_WORKOUT_NOT_FOUND',
      );
      await expectHttpError(
        service.update('user-1', uuid(777), {
          name: 'Novo',
          exercises: [{ name: 'Supino', sets: 3, reps: 10, loadKg: 1 }],
        }),
        404,
        'STRENGTH_WORKOUT_NOT_FOUND',
      );
      await expectHttpError(
        service.update('user-1', otherUser.id, {
          name: 'Novo',
          exercises: [{ name: 'Supino', sets: 3, reps: 10, loadKg: 1 }],
        }),
        404,
        'STRENGTH_WORKOUT_NOT_FOUND',
      );
      expect(
        db.state.workouts.find((item) => item.id === otherUser.id),
      ).toMatchObject({
        name: 'Outro',
      });
    });

    it('marca e desmarca a conclusão de forma idempotente sem escrever em Sessão, Atividade ou Plano', async () => {
      const workout = makeWorkout({
        id: uuid(1),
        userId: 'user-1',
        completed: false,
      });
      await build({
        workouts: [workout],
        exercises: [
          makeExercise({
            id: uuid(10),
            workoutId: workout.id,
            name: 'Supino reto',
          }),
        ],
      });

      const firstComplete = await service.complete('user-1', workout.id);
      const secondComplete = await service.complete('user-1', workout.id);
      expect(firstComplete.completed).toBe(true);
      expect(secondComplete.completed).toBe(true);
      expect(secondComplete.id).toBe(workout.id);
      expect(db.state.workouts).toHaveLength(1);
      expect(db.state.exercises).toHaveLength(1);
      expect(db.state.exercises[0].id).toBe(uuid(10));

      const firstUncomplete = await service.uncomplete('user-1', workout.id);
      const secondUncomplete = await service.uncomplete('user-1', workout.id);
      expect(firstUncomplete.completed).toBe(false);
      expect(secondUncomplete.completed).toBe(false);
      expect(db.state.workouts).toHaveLength(1);
      expect(db.state.exercises).toHaveLength(1);
      expect(db.exerciseRepository.save).not.toHaveBeenCalled();
      expect(db.exerciseRepository.delete).not.toHaveBeenCalled();

      await expectHttpError(
        service.complete('user-1', 'malformado'),
        404,
        'STRENGTH_WORKOUT_NOT_FOUND',
      );
      await expectHttpError(
        service.uncomplete('user-1', uuid(888)),
        404,
        'STRENGTH_WORKOUT_NOT_FOUND',
      );
      await expectHttpError(
        service.complete('user-2', workout.id),
        404,
        'STRENGTH_WORKOUT_NOT_FOUND',
      );
      expect(db.state.workouts[0].completed).toBe(false);
    });

    it('copia treino para outra data com linhas novas, completed falso e independência entre original e cópia', async () => {
      const origin = makeWorkout({
        id: uuid(1),
        userId: 'user-1',
        date: '2026-12-20',
        name: 'Upper 1',
        completed: true,
      });
      const originExercises = [
        makeExercise({
          id: uuid(10),
          workoutId: origin.id,
          position: 1,
          name: 'Remada',
          sets: 4,
          reps: 8,
          loadKg: 35,
        }),
        makeExercise({
          id: uuid(11),
          workoutId: origin.id,
          position: 0,
          name: 'Supino reto',
          sets: 3,
          reps: 10,
          loadKg: 40,
        }),
      ];
      await build({
        workouts: [origin],
        exercises: originExercises,
      });

      const copied = await service.copy('user-1', origin.id, {
        date: '2026-12-25',
      });

      expect(copied.id).not.toBe(origin.id);
      expect(copied).toMatchObject({
        user_id: 'user-1',
        date: '2026-12-25',
        name: 'Upper 1',
        completed: false,
      });
      expect(copied.exercises.map((item) => item.name)).toEqual([
        'Supino reto',
        'Remada',
      ]);
      expect(copied.exercises.map((item) => item.position)).toEqual([0, 1]);
      expect(copied.exercises.map((item) => item.load_kg)).toEqual([40, 35]);
      expect(copied.exercises.map((item) => item.id)).not.toContain(uuid(10));
      expect(copied.exercises.map((item) => item.id)).not.toContain(uuid(11));

      const originalAfterCopy = await service.findOne('user-1', origin.id);
      expect(originalAfterCopy.completed).toBe(true);
      expect(originalAfterCopy.exercises.map((item) => item.name)).toEqual([
        'Supino reto',
        'Remada',
      ]);
      expect(originalAfterCopy.exercises.map((item) => item.id).sort()).toEqual(
        [uuid(10), uuid(11)].sort(),
      );

      const editedCopy = await service.update('user-1', copied.id, {
        name: 'Cópia editada',
        exercises: [{ name: 'Agachamento', sets: 5, reps: 5, loadKg: 70 }],
      });
      expect(editedCopy.name).toBe('Cópia editada');
      const originalAfterEdit = await service.findOne('user-1', origin.id);
      expect(originalAfterEdit.name).toBe('Upper 1');
      expect(originalAfterEdit.exercises.map((item) => item.name)).toEqual([
        'Supino reto',
        'Remada',
      ]);

      await service.complete('user-1', copied.id);
      await service.uncomplete('user-1', copied.id);
      expect((await service.findOne('user-1', origin.id)).completed).toBe(true);

      const removed = await service.remove('user-1', origin.id);
      expect(removed).toEqual({ deleted: true, id: origin.id });
      await expectHttpError(
        service.findOne('user-1', origin.id),
        404,
        'STRENGTH_WORKOUT_NOT_FOUND',
      );
      const copyAfterOriginRemoved = await service.findOne('user-1', copied.id);
      expect(copyAfterOriginRemoved).toMatchObject({
        id: copied.id,
        date: '2026-12-25',
        name: 'Cópia editada',
        completed: false,
      });
      expect(copyAfterOriginRemoved.exercises.map((item) => item.name)).toEqual(
        ['Agachamento'],
      );
    });

    it('recusa cópia para data ocupada e origem inexistente, malformada ou de outro atleta', async () => {
      const origin = makeWorkout({
        id: uuid(1),
        userId: 'user-1',
        date: '2026-12-20',
      });
      const occupied = makeWorkout({
        id: uuid(2),
        userId: 'user-1',
        date: '2026-12-21',
      });
      const otherUser = makeWorkout({
        id: uuid(3),
        userId: 'user-2',
        date: '2026-12-22',
      });
      await build({
        workouts: [origin, occupied, otherUser],
        exercises: [
          makeExercise({ id: uuid(10), workoutId: origin.id }),
          makeExercise({ id: uuid(11), workoutId: otherUser.id }),
        ],
      });

      await expectHttpError(
        service.copy('user-1', origin.id, { date: '2026-02-30' }),
        400,
        'INVALID_STRENGTH_DATE',
      );
      await expectHttpError(
        service.copy('user-1', 'malformado', { date: '2026-12-30' }),
        404,
        'STRENGTH_WORKOUT_NOT_FOUND',
      );
      await expectHttpError(
        service.copy('user-1', uuid(777), { date: '2026-12-30' }),
        404,
        'STRENGTH_WORKOUT_NOT_FOUND',
      );
      await expectHttpError(
        service.copy('user-1', otherUser.id, { date: '2026-12-30' }),
        404,
        'STRENGTH_WORKOUT_NOT_FOUND',
      );
      expect(db.state.workouts).toHaveLength(3);
      expect(db.state.exercises).toHaveLength(2);
    });

    it('exclui treino planejado ou concluído com exercícios em cascata e devolve { deleted: true, id }', async () => {
      const planned = makeWorkout({
        id: uuid(1),
        userId: 'user-1',
        date: '2026-12-20',
        completed: false,
      });
      const done = makeWorkout({
        id: uuid(2),
        userId: 'user-1',
        date: '2026-12-21',
        completed: true,
      });
      const otherUser = makeWorkout({
        id: uuid(3),
        userId: 'user-2',
        date: '2026-12-22',
      });
      await build({
        workouts: [planned, done, otherUser],
        exercises: [
          makeExercise({ id: uuid(10), workoutId: planned.id }),
          makeExercise({ id: uuid(11), workoutId: planned.id, position: 1 }),
          makeExercise({ id: uuid(12), workoutId: done.id }),
          makeExercise({ id: uuid(13), workoutId: otherUser.id }),
        ],
      });

      await expect(service.remove('user-1', planned.id)).resolves.toEqual({
        deleted: true,
        id: planned.id,
      });
      await expect(service.remove('user-1', done.id)).resolves.toEqual({
        deleted: true,
        id: done.id,
      });

      expect(db.state.workouts.map((item) => item.id)).toEqual([otherUser.id]);
      expect(db.state.exercises.map((item) => item.id)).toEqual([uuid(13)]);
      await expect(service.findAll('user-1')).resolves.toEqual([]);

      await expectHttpError(
        service.remove('user-1', 'malformado'),
        404,
        'STRENGTH_WORKOUT_NOT_FOUND',
      );
      await expectHttpError(
        service.remove('user-1', uuid(777)),
        404,
        'STRENGTH_WORKOUT_NOT_FOUND',
      );
      await expectHttpError(
        service.remove('user-1', otherUser.id),
        404,
        'STRENGTH_WORKOUT_NOT_FOUND',
      );
      expect(db.state.workouts.map((item) => item.id)).toEqual([otherUser.id]);
      expect(db.state.exercises.map((item) => item.id)).toEqual([uuid(13)]);
    });
  });

  describe('histórico e leituras para Balanço e coach', () => {
    it('monta o histórico com até três treinos concluídos, nome exato após trim, ordem por data desc e valores atuais', async () => {
      await build();
      const completedDates = [
        { date: '2026-12-10', sets: 1 },
        { date: '2026-12-15', sets: 2 },
        { date: '2026-12-18', sets: 3 },
        { date: '2026-12-19', sets: 4 },
        { date: '2026-12-21', sets: 5 },
      ];
      for (const item of completedDates) {
        const created = await service.create(
          'user-1',
          baseDto({
            date: item.date,
            name: '  Treino  ',
            exercises: [
              {
                name: '  Supino reto  ',
                sets: item.sets,
                reps: item.sets * 10,
                loadKg: item.sets * 10,
              },
            ],
          }),
        );
        await service.complete('user-1', created.id);
      }
      const current = await service.create(
        'user-1',
        baseDto({
          date: '2026-12-20',
          name: 'Atual',
          exercises: [{ name: ' Supino reto ', sets: 3, reps: 8, loadKg: 50 }],
        }),
      );

      const detail = await service.findOne('user-1', current.id);

      expect(detail.exercises[0].history).toEqual([
        { date: '2026-12-21', sets: 5, reps: 50, load_kg: 50 },
        { date: '2026-12-19', sets: 4, reps: 40, load_kg: 40 },
        { date: '2026-12-18', sets: 3, reps: 30, load_kg: 30 },
      ]);
    });

    it('ignora treino não concluído, de outro atleta, excluído e nome com caixa ou acento diferente', async () => {
      const current = makeWorkout({
        id: uuid(1),
        userId: 'user-1',
        date: '2026-12-20',
        name: 'Atual',
      });
      const included = makeWorkout({
        id: uuid(2),
        userId: 'user-1',
        date: '2026-12-19',
        completed: true,
      });
      const deleted = makeWorkout({
        id: uuid(3),
        userId: 'user-1',
        date: '2026-12-18',
        completed: true,
      });
      const openOther = makeWorkout({
        id: uuid(4),
        userId: 'user-1',
        date: '2026-12-17',
        completed: false,
      });
      const otherUser = makeWorkout({
        id: uuid(5),
        userId: 'user-2',
        date: '2026-12-16',
        completed: true,
      });
      const lowerCase = makeWorkout({
        id: uuid(6),
        userId: 'user-1',
        date: '2026-12-15',
        completed: true,
      });
      const otherCase = makeWorkout({
        id: uuid(7),
        userId: 'user-1',
        date: '2026-12-14',
        completed: true,
      });
      const accent = makeWorkout({
        id: uuid(8),
        userId: 'user-1',
        date: '2026-12-13',
        completed: true,
      });
      await build({
        workouts: [
          current,
          included,
          deleted,
          openOther,
          otherUser,
          lowerCase,
          otherCase,
          accent,
        ],
        exercises: [
          makeExercise({
            id: uuid(10),
            workoutId: current.id,
            name: 'Supino reto',
          }),
          makeExercise({
            id: uuid(11),
            workoutId: included.id,
            name: 'Supino reto',
            sets: 4,
            reps: 8,
            loadKg: 45,
          }),
          makeExercise({
            id: uuid(12),
            workoutId: deleted.id,
            name: 'Supino reto',
          }),
          makeExercise({
            id: uuid(13),
            workoutId: openOther.id,
            name: 'Supino reto',
          }),
          makeExercise({
            id: uuid(14),
            workoutId: otherUser.id,
            name: 'Supino reto',
          }),
          makeExercise({
            id: uuid(15),
            workoutId: lowerCase.id,
            name: 'supino reto',
          }),
          makeExercise({
            id: uuid(16),
            workoutId: otherCase.id,
            name: 'Supino Reto',
          }),
          makeExercise({
            id: uuid(17),
            workoutId: accent.id,
            name: 'Supino retô',
          }),
        ],
      });
      await service.remove('user-1', deleted.id);

      const detail = await service.findOne('user-1', current.id);

      expect(detail.exercises[0].history).toEqual([
        { date: '2026-12-19', sets: 4, reps: 8, load_kg: 45 },
      ]);
    });

    it('exclui o próprio treino do histórico mesmo concluído', async () => {
      const current = makeWorkout({
        id: uuid(1),
        userId: 'user-1',
        date: '2026-12-20',
        completed: true,
      });
      const previous = makeWorkout({
        id: uuid(2),
        userId: 'user-1',
        date: '2026-12-18',
        completed: true,
      });
      await build({
        workouts: [current, previous],
        exercises: [
          makeExercise({
            id: uuid(10),
            workoutId: current.id,
            name: 'Supino reto',
            sets: 5,
            reps: 5,
            loadKg: 60,
          }),
          makeExercise({
            id: uuid(11),
            workoutId: previous.id,
            name: 'Supino reto',
            sets: 3,
            reps: 10,
            loadKg: 40,
          }),
        ],
      });

      const detail = await service.findOne('user-1', current.id);

      expect(detail.exercises[0].history).toEqual([
        { date: '2026-12-18', sets: 3, reps: 10, load_kg: 40 },
      ]);
    });

    it('editar treino concluído altera o histórico na próxima leitura', async () => {
      const current = makeWorkout({
        id: uuid(1),
        userId: 'user-1',
        date: '2026-12-20',
      });
      const edited = makeWorkout({
        id: uuid(2),
        userId: 'user-1',
        date: '2026-12-18',
        completed: true,
      });
      await build({
        workouts: [current, edited],
        exercises: [
          makeExercise({
            id: uuid(10),
            workoutId: current.id,
            name: 'Supino reto',
          }),
          makeExercise({
            id: uuid(11),
            workoutId: edited.id,
            name: 'Supino reto',
            sets: 3,
            reps: 10,
            loadKg: 40,
          }),
        ],
      });

      const before = await service.findOne('user-1', current.id);
      expect(before.exercises[0].history).toEqual([
        { date: '2026-12-18', sets: 3, reps: 10, load_kg: 40 },
      ]);

      await service.update('user-1', edited.id, {
        name: 'Superior',
        exercises: [{ name: 'Supino reto', sets: 5, reps: 6, loadKg: 55 }],
      });

      const after = await service.findOne('user-1', current.id);
      expect(after.exercises[0].history).toEqual([
        { date: '2026-12-18', sets: 5, reps: 6, load_kg: 55 },
      ]);
    });

    it('lista treinos do atleta entre limites inclusivos em date ASC com exercícios por position em findInDateRange', async () => {
      const before = makeWorkout({
        id: uuid(1),
        userId: 'user-1',
        date: '2026-11-30',
      });
      const from = makeWorkout({
        id: uuid(2),
        userId: 'user-1',
        date: '2026-12-01',
      });
      const middle = makeWorkout({
        id: uuid(3),
        userId: 'user-1',
        date: '2026-12-03',
      });
      const to = makeWorkout({
        id: uuid(4),
        userId: 'user-1',
        date: '2026-12-07',
      });
      const after = makeWorkout({
        id: uuid(5),
        userId: 'user-1',
        date: '2026-12-08',
      });
      const otherUser = makeWorkout({
        id: uuid(6),
        userId: 'user-2',
        date: '2026-12-04',
      });
      await build({
        workouts: [before, from, middle, to, after, otherUser],
        exercises: [
          makeExercise({ id: uuid(50), workoutId: middle.id, position: 1 }),
          makeExercise({ id: uuid(51), workoutId: middle.id, position: 0 }),
          makeExercise({ id: uuid(52), workoutId: from.id, position: 0 }),
        ],
      });
      db.workoutRepository.save.mockClear();
      db.exerciseRepository.save.mockClear();
      db.workoutRepository.delete.mockClear();
      db.exerciseRepository.delete.mockClear();
      db.workoutRepository.manager.transaction.mockClear();

      const result = await service.findInDateRange(
        'user-1',
        '2026-12-01',
        '2026-12-07',
      );

      expect(result.map((item) => item.date)).toEqual([
        '2026-12-01',
        '2026-12-03',
        '2026-12-07',
      ]);
      expect(result.map((item) => item.id)).toEqual([
        from.id,
        middle.id,
        to.id,
      ]);
      expect(
        result
          .find((item) => item.id === middle.id)
          ?.exercises?.map((item) => item.position),
      ).toEqual([0, 1]);
      expect(
        result
          .find((item) => item.id === middle.id)
          ?.exercises?.map((item) => item.id),
      ).toEqual([uuid(51), uuid(50)]);
      expect(db.workoutRepository.save).not.toHaveBeenCalled();
      expect(db.exerciseRepository.save).not.toHaveBeenCalled();
      expect(db.workoutRepository.delete).not.toHaveBeenCalled();
      expect(db.exerciseRepository.delete).not.toHaveBeenCalled();
      expect(db.workoutRepository.manager.transaction).not.toHaveBeenCalled();
    });

    it('busca treinos do coach de 14 dias atrás a 14 dias à frente em date ASC, sem escrever', async () => {
      const outsideBefore = makeWorkout({
        id: uuid(1),
        userId: 'user-1',
        date: '2026-11-30',
      });
      const outsideAfter = makeWorkout({
        id: uuid(2),
        userId: 'user-1',
        date: '2026-12-30',
      });
      const otherUser = makeWorkout({
        id: uuid(3),
        userId: 'user-2',
        date: '2026-12-15',
      });
      const inRange: StrengthWorkout[] = [];
      for (let day = 1; day <= 29; day += 1) {
        const date = `2026-12-${String(day).padStart(2, '0')}`;
        inRange.push(
          makeWorkout({
            id: uuid(100 + day),
            userId: 'user-1',
            date,
          }),
        );
      }
      await build({
        workouts: [outsideBefore, outsideAfter, otherUser, ...inRange],
        exercises: [
          makeExercise({
            id: uuid(500),
            workoutId: inRange[0].id,
            position: 1,
            name: 'Remada',
          }),
          makeExercise({
            id: uuid(501),
            workoutId: inRange[0].id,
            position: 0,
            name: 'Supino reto',
          }),
        ],
      });
      db.workoutRepository.save.mockClear();
      db.exerciseRepository.save.mockClear();
      db.workoutRepository.delete.mockClear();
      db.exerciseRepository.delete.mockClear();
      db.workoutRepository.manager.transaction.mockClear();

      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date(2026, 11, 15, 12, 0, 0));
        const result = await service.findForCoach('user-1');

        expect(result).toHaveLength(29);
        expect(result[0].date).toBe('2026-12-01');
        expect(result[28].date).toBe('2026-12-29');
        expect(result.map((item) => item.date)).toEqual(
          inRange.map((item) => item.date),
        );
        expect(result[0].exercises?.map((item) => item.position)).toEqual([
          0, 1,
        ]);
        expect(result[0].exercises?.map((item) => item.name)).toEqual([
          'Supino reto',
          'Remada',
        ]);
        expect(
          result.some(
            (item) =>
              item.id === outsideBefore.id ||
              item.id === outsideAfter.id ||
              item.id === otherUser.id,
          ),
        ).toBe(false);
        expect(db.workoutRepository.save).not.toHaveBeenCalled();
        expect(db.exerciseRepository.save).not.toHaveBeenCalled();
        expect(db.workoutRepository.delete).not.toHaveBeenCalled();
        expect(db.exerciseRepository.delete).not.toHaveBeenCalled();
        expect(db.workoutRepository.manager.transaction).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
