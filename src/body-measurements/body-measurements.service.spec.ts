import { HttpException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { User } from 'src/users/entities/user.entity';
import { BodyMeasurement } from './entities/body-measurement.entity';
import { BodyMeasurementsService } from './body-measurements.service';
import type {
  BodyMeasurementsSnapshot,
  BodyMeasurementsView,
} from './body-measurements-context';

interface StoredMeasurement {
  id?: string;
  userId: string;
  date: string;
  weightKg?: number | null;
  heightCm?: number | null;
  waistCm?: number | null;
  hipCm?: number | null;
  armCm?: number | null;
  thighCm?: number | null;
}

interface DbState {
  users: User[];
  measurements: StoredMeasurement[];
}

function matchesWhere(
  row: Record<string, unknown>,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(
    ([key, expected]) => row[key] === expected,
  );
}

function createHarness(initial: {
  users?: User[];
  measurements?: StoredMeasurement[];
}) {
  let state: DbState = structuredClone({
    users: initial.users ?? [],
    measurements: initial.measurements ?? [],
  });
  let insideTransaction = false;
  let failUserUpdate = false;
  let failMeasurementDelete = false;
  let idSequence = 0;

  const manager = {
    update: jest.fn(
      (
        entity: unknown,
        criteria: { id: string },
        partial: Partial<User>,
      ): Promise<{ affected: number }> => {
        if (!insideTransaction) {
          return Promise.reject(
            new Error('atualização do usuário fora da transação'),
          );
        }
        if (entity !== User) {
          return Promise.reject(new Error('entidade inesperada no update'));
        }
        if (failUserUpdate) {
          return Promise.reject(new Error('falha ao atualizar usuário'));
        }
        let affected = 0;
        state.users = state.users.map((user) => {
          if (user.id !== criteria.id) return user;
          affected += 1;
          return { ...user, ...partial };
        });
        return Promise.resolve({ affected });
      },
    ),
    delete: jest.fn(
      (
        entity: unknown,
        criteria: { userId: string },
      ): Promise<{ affected: number }> => {
        if (!insideTransaction) {
          return Promise.reject(
            new Error('remoção de medidas fora da transação'),
          );
        }
        if (entity !== BodyMeasurement) {
          return Promise.reject(new Error('entidade inesperada no delete'));
        }
        if (failMeasurementDelete) {
          return Promise.reject(new Error('falha ao remover medidas'));
        }
        const before = state.measurements.length;
        state.measurements = state.measurements.filter(
          (row) => row.userId !== criteria.userId,
        );
        return Promise.resolve({
          affected: before - state.measurements.length,
        });
      },
    ),
  };

  const transaction = jest.fn(
    async <T>(callback: (entityManager: typeof manager) => Promise<T>) => {
      const snapshot = structuredClone(state);
      insideTransaction = true;
      try {
        return await callback(manager);
      } catch (err) {
        state = snapshot;
        throw err;
      } finally {
        insideTransaction = false;
      }
    },
  );

  const userRepository = {
    findOne: jest.fn(
      (options: { where: Record<string, unknown>; select?: string[] }) => {
        const found = state.users.find((user) =>
          matchesWhere(
            user as unknown as Record<string, unknown>,
            options.where,
          ),
        );
        return Promise.resolve(found ?? null);
      },
    ),
    update: jest.fn(
      (id: string, partial: Partial<User>): Promise<{ affected: number }> => {
        let affected = 0;
        state.users = state.users.map((user) => {
          if (user.id !== id) return user;
          affected += 1;
          return { ...user, ...partial };
        });
        return Promise.resolve({ affected });
      },
    ),
    manager: { transaction },
  };

  const measurementRepository = {
    find: jest.fn(
      (options: {
        where: Record<string, unknown>;
        order?: { date?: 'ASC' | 'DESC' };
      }) => {
        const found = state.measurements
          .filter((row) =>
            matchesWhere(
              row as unknown as Record<string, unknown>,
              options.where,
            ),
          )
          .map((row) => ({ ...row }));
        found.sort((a, b) => a.date.localeCompare(b.date));
        if (options.order?.date === 'DESC') found.reverse();
        return Promise.resolve(found);
      },
    ),
    findOne: jest.fn((options: { where: Record<string, unknown> }) => {
      const found = state.measurements.find((row) =>
        matchesWhere(row as unknown as Record<string, unknown>, options.where),
      );
      return Promise.resolve(found ? { ...found } : null);
    }),
    create: jest.fn((value: Partial<BodyMeasurement>) => ({ ...value })),
    save: jest.fn((entity: StoredMeasurement) => {
      const row = { ...entity };
      if (!row.id) {
        row.id = `00000000-0000-7000-8000-${String(++idSequence).padStart(
          12,
          '0',
        )}`;
      }
      const index = state.measurements.findIndex((item) => item.id === row.id);
      if (index >= 0) state.measurements[index] = row;
      else state.measurements.push(row);
      return Promise.resolve(row);
    }),
    delete: jest.fn(
      (criteria: {
        userId: string;
        date: string;
      }): Promise<{ affected: number }> => {
        const before = state.measurements.length;
        state.measurements = state.measurements.filter(
          (row) =>
            !(row.userId === criteria.userId && row.date === criteria.date),
        );
        return Promise.resolve({
          affected: before - state.measurements.length,
        });
      },
    ),
  };

  return {
    userRepository,
    measurementRepository,
    manager,
    get state() {
      return state;
    },
    set failUserUpdate(value: boolean) {
      failUserUpdate = value;
    },
    set failMeasurementDelete(value: boolean) {
      failMeasurementDelete = value;
    },
  };
}

async function buildService(harness: ReturnType<typeof createHarness>) {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      BodyMeasurementsService,
      {
        provide: getRepositoryToken(BodyMeasurement),
        useValue: harness.measurementRepository,
      },
      {
        provide: getRepositoryToken(User),
        useValue: harness.userRepository,
      },
    ],
  }).compile();

  return module.get<BodyMeasurementsService>(BodyMeasurementsService);
}

const EMPTY_LATEST = {
  weightKg: null,
  heightCm: null,
  waistCm: null,
  hipCm: null,
  armCm: null,
  thighCm: null,
};

async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  code?: string,
) {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(HttpException);
  const exception = caught as HttpException;
  expect(exception.getStatus()).toBe(status);
  const response = exception.getResponse() as
    | string
    | { code?: string; message?: string | string[] };
  if (code) {
    expect(response).toMatchObject({ code });
  }
  const message =
    typeof response === 'string' ? response : (response.message ?? '');
  const text = Array.isArray(message) ? message.join(' ') : message;
  expect(text.length).toBeGreaterThan(0);
  return exception;
}

describe('BodyMeasurementsService', () => {
  const NOW = new Date(2026, 11, 27, 10, 0, 0);
  const TODAY = '2026-12-27';

  function user(
    id: string,
    bodyMeasurementsConsentAt: Date | null = null,
  ): User {
    return { id, bodyMeasurementsConsentAt } as User;
  }

  function measurement(
    userId: string,
    date: string,
    values: Partial<StoredMeasurement> = {},
    id = `row-${userId}-${date}`,
  ): StoredMeasurement {
    return { id, userId, date, ...values };
  }

  it('envia os valores informados em kg e cm para o registro da data', async () => {
    const harness = createHarness({
      users: [user('user-1', NOW)],
    });
    const service = await buildService(harness);

    const view = await service.saveMeasurement(
      'user-1',
      TODAY,
      {
        weightKg: 72.5,
        heightCm: 178,
        waistCm: 80,
        hipCm: 95,
        armCm: 32,
        thighCm: 56,
      },
      NOW,
    );

    expect(view.measurements).toHaveLength(1);
    expect(view.measurements[0]).toEqual({
      id: view.measurements[0].id,
      date: TODAY,
      weightKg: 72.5,
      heightCm: 178,
      waistCm: 80,
      hipCm: 95,
      armCm: 32,
      thighCm: 56,
    });
    expect(view.measurements[0].id.length).toBeGreaterThan(0);
    expect(harness.state.measurements).toHaveLength(1);
    expect(harness.state.measurements[0]).toMatchObject({
      userId: 'user-1',
      date: TODAY,
      weightKg: 72.5,
      heightCm: 178,
      waistCm: 80,
      hipCm: 95,
      armCm: 32,
      thighCm: 56,
    });
  });

  it('devolve visão vazia sem consentimento mesmo com linhas existentes', async () => {
    const harness = createHarness({
      users: [user('user-1', null)],
      measurements: [measurement('user-1', '2026-12-01', { weightKg: 70 })],
    });
    const service = await buildService(harness);

    const view = await service.getView('user-1');

    expect(view).toEqual<BodyMeasurementsView>({
      consent: false,
      latest: EMPTY_LATEST,
      measurements: [],
    });
  });

  it('calcula último valor por campo e histórico em ordem decrescente', async () => {
    const harness = createHarness({
      users: [user('user-1', NOW)],
      measurements: [
        measurement('user-1', '2026-12-01', { weightKg: 70, waistCm: 80 }),
        measurement('user-1', '2026-12-10', { weightKg: 72, armCm: 30 }),
        measurement('user-1', '2026-12-05', { heightCm: 180, waistCm: 78 }),
      ],
    });
    const service = await buildService(harness);

    const view = await service.getView('user-1');

    expect(view.consent).toBe(true);
    expect(view.latest).toEqual({
      weightKg: { value: 72, date: '2026-12-10' },
      heightCm: { value: 180, date: '2026-12-05' },
      waistCm: { value: 78, date: '2026-12-05' },
      hipCm: null,
      armCm: { value: 30, date: '2026-12-10' },
      thighCm: null,
    });
    expect(view.measurements.map((row) => row.date)).toEqual([
      '2026-12-10',
      '2026-12-05',
      '2026-12-01',
    ]);
    expect(view.measurements[0]).toEqual({
      id: 'row-user-1-2026-12-10',
      date: '2026-12-10',
      weightKg: 72,
      heightCm: null,
      waistCm: null,
      hipCm: null,
      armCm: 30,
      thighCm: null,
    });
  });

  it('substitui o registro da mesma data preservando o id e recalcula a visão', async () => {
    const harness = createHarness({
      users: [user('user-1', NOW)],
    });
    const service = await buildService(harness);

    const created = await service.saveMeasurement(
      'user-1',
      '2026-12-01',
      { weightKg: 70, waistCm: 80 },
      NOW,
    );
    const id = created.measurements[0].id;

    const replaced = await service.saveMeasurement(
      'user-1',
      '2026-12-01',
      { weightKg: 71 },
      NOW,
    );

    expect(replaced.measurements).toEqual([
      {
        id,
        date: '2026-12-01',
        weightKg: 71,
        heightCm: null,
        waistCm: null,
        hipCm: null,
        armCm: null,
        thighCm: null,
      },
    ]);
    expect(replaced.latest.weightKg).toEqual({
      value: 71,
      date: '2026-12-01',
    });
    expect(replaced.latest.waistCm).toBeNull();
    expect(harness.state.measurements).toHaveLength(1);
    expect(harness.state.measurements[0]).toMatchObject({ id, weightKg: 71 });
  });

  it('exclui o registro da data e recalcula último valor e histórico', async () => {
    const harness = createHarness({
      users: [user('user-1', NOW)],
      measurements: [
        measurement('user-1', '2026-12-10', { weightKg: 72 }),
        measurement('user-1', '2026-12-01', { weightKg: 70 }),
      ],
    });
    const service = await buildService(harness);

    const afterFirst = await service.deleteMeasurement('user-1', '2026-12-10');

    expect(afterFirst.measurements.map((row) => row.date)).toEqual([
      '2026-12-01',
    ]);
    expect(afterFirst.latest.weightKg).toEqual({
      value: 70,
      date: '2026-12-01',
    });

    const afterLast = await service.deleteMeasurement('user-1', '2026-12-01');

    expect(afterLast).toEqual<BodyMeasurementsView>({
      consent: true,
      latest: EMPTY_LATEST,
      measurements: [],
    });
  });

  it('recusa PUT e DELETE sem consentimento sem gravar', async () => {
    const harness = createHarness({
      users: [user('user-1', null)],
      measurements: [measurement('user-1', '2026-12-01', { weightKg: 70 })],
    });
    const service = await buildService(harness);

    await expectHttpError(
      service.saveMeasurement('user-1', '2026-12-02', { weightKg: 71 }, NOW),
      400,
      'CONSENT_REQUIRED',
    );
    await expectHttpError(
      service.saveMeasurement('user-1', 'data-invalida', { weightKg: 71 }, NOW),
      400,
      'CONSENT_REQUIRED',
    );
    await expectHttpError(
      service.deleteMeasurement('user-1', '2026-12-01'),
      400,
      'CONSENT_REQUIRED',
    );

    expect(harness.state.measurements).toEqual([
      expect.objectContaining({ date: '2026-12-01', weightKg: 70 }),
    ]);
    expect(harness.measurementRepository.save.mock.calls.length).toBe(0);
    expect(harness.measurementRepository.delete.mock.calls.length).toBe(0);
  });

  it('valida data real não futura no calendário local e aceita hoje', async () => {
    const harness = createHarness({
      users: [user('user-1', NOW)],
    });
    const service = await buildService(harness);

    for (const invalidDate of [
      '27-12-2026',
      '2026-12-27T00:00:00',
      '2026-12-27 ',
      '2026-2-3',
      '2026-02-30',
      '2026-02-29',
      '2026-13-01',
      '2026-04-31',
      '2026-12-28',
      '2999-01-01',
    ]) {
      await expectHttpError(
        service.saveMeasurement('user-1', invalidDate, { weightKg: 70 }, NOW),
        400,
        'INVALID_MEASUREMENT_DATE',
      );
    }
    expect(harness.state.measurements).toHaveLength(0);

    const view = await service.saveMeasurement(
      'user-1',
      TODAY,
      { weightKg: 70 },
      NOW,
    );
    expect(view.measurements.map((row) => row.date)).toEqual([TODAY]);

    const past = await service.saveMeasurement(
      'user-1',
      '2026-12-01',
      { weightKg: 70 },
      NOW,
    );
    expect(past.measurements.map((row) => row.date)).toEqual([
      TODAY,
      '2026-12-01',
    ]);

    await expectHttpError(
      service.deleteMeasurement('user-1', '2999-01-01'),
      400,
      'INVALID_MEASUREMENT_DATE',
    );
  });

  it('exige ao menos uma medida finita e positiva e recusa valor não positivo ou não finito', async () => {
    const harness = createHarness({
      users: [user('user-1', NOW)],
      measurements: [
        measurement('user-1', '2026-12-01', { weightKg: 70, waistCm: 80 }),
      ],
    });
    const service = await buildService(harness);

    await expectHttpError(
      service.saveMeasurement('user-1', '2026-12-02', {}, NOW),
      400,
      'EMPTY_BODY_MEASUREMENTS',
    );
    await expectHttpError(
      service.saveMeasurement(
        'user-1',
        '2026-12-02',
        {
          weightKg: null,
          heightCm: null,
          waistCm: null,
          hipCm: null,
          armCm: null,
          thighCm: null,
        },
        NOW,
      ),
      400,
      'EMPTY_BODY_MEASUREMENTS',
    );

    for (const invalidValues of [
      { weightKg: 0 },
      { weightKg: -5 },
      { waistCm: Number.NaN },
      { hipCm: Number.POSITIVE_INFINITY },
      { armCm: '32' as unknown as number },
    ]) {
      await expectHttpError(
        service.saveMeasurement('user-1', '2026-12-02', invalidValues, NOW),
        400,
      );
    }

    expect(harness.state.measurements).toHaveLength(1);
    expect(harness.state.measurements[0]).toMatchObject({
      date: '2026-12-01',
      weightKg: 70,
      waistCm: 80,
    });
  });

  it('substitui o conjunto completo limpando campo omitido ou nulo e recusa esvaziar o registro', async () => {
    const harness = createHarness({
      users: [user('user-1', NOW)],
      measurements: [
        measurement(
          'user-1',
          '2026-12-01',
          { weightKg: 70, waistCm: 80 },
          'measurement-1',
        ),
      ],
    });
    const service = await buildService(harness);

    const replaced = await service.saveMeasurement(
      'user-1',
      '2026-12-01',
      { weightKg: 71, heightCm: 180, waistCm: null },
      NOW,
    );

    expect(replaced.measurements).toEqual([
      {
        id: 'measurement-1',
        date: '2026-12-01',
        weightKg: 71,
        heightCm: 180,
        waistCm: null,
        hipCm: null,
        armCm: null,
        thighCm: null,
      },
    ]);

    await expectHttpError(
      service.saveMeasurement('user-1', '2026-12-01', {}, NOW),
      400,
      'EMPTY_BODY_MEASUREMENTS',
    );
    await expectHttpError(
      service.saveMeasurement(
        'user-1',
        '2026-12-01',
        { weightKg: null, heightCm: null },
        NOW,
      ),
      400,
      'EMPTY_BODY_MEASUREMENTS',
    );

    expect(harness.state.measurements).toEqual([
      expect.objectContaining({
        id: 'measurement-1',
        date: '2026-12-01',
        weightKg: 71,
        heightCm: 180,
        waistCm: null,
      }),
    ]);
  });

  it('remove o registro da data e responde 404 para data inexistente', async () => {
    const harness = createHarness({
      users: [user('user-1', NOW)],
      measurements: [measurement('user-1', '2026-12-01', { weightKg: 70 })],
    });
    const service = await buildService(harness);

    await expectHttpError(
      service.deleteMeasurement('user-1', '2026-12-02'),
      404,
      'BODY_MEASUREMENT_NOT_FOUND',
    );
    expect(harness.state.measurements).toHaveLength(1);

    const view = await service.deleteMeasurement('user-1', '2026-12-01');

    expect(view.measurements).toEqual([]);
    expect(view.latest).toEqual(EMPTY_LATEST);
    expect(harness.state.measurements).toHaveLength(0);

    await expectHttpError(
      service.deleteMeasurement('user-1', '2026-12-01'),
      404,
      'BODY_MEASUREMENT_NOT_FOUND',
    );
  });

  it('aceita consentimento de forma idempotente sem criar medida', async () => {
    const harness = createHarness({
      users: [user('user-1', null)],
    });
    const service = await buildService(harness);

    const accepted = await service.acceptConsent('user-1', NOW);

    expect(accepted).toEqual<BodyMeasurementsView>({
      consent: true,
      latest: EMPTY_LATEST,
      measurements: [],
    });
    expect(harness.state.users[0].bodyMeasurementsConsentAt).toEqual(NOW);
    expect(harness.state.measurements).toHaveLength(0);

    const later = new Date(2026, 11, 28, 9, 0, 0);
    const repeated = await service.acceptConsent('user-1', later);

    expect(repeated.consent).toBe(true);
    expect(harness.state.users[0].bodyMeasurementsConsentAt).toEqual(NOW);
    expect(harness.state.measurements).toHaveLength(0);
  });

  it('revoga consentimento apagando todas as medidas e limpando o instante na mesma transação', async () => {
    const harness = createHarness({
      users: [user('user-1', NOW), user('user-2', NOW)],
      measurements: [
        measurement('user-1', '2026-12-01', { weightKg: 70 }),
        measurement('user-1', '2026-12-02', { waistCm: 80 }),
        measurement('user-2', '2026-12-01', { weightKg: 90 }),
      ],
    });
    const service = await buildService(harness);

    const view = await service.revokeConsent('user-1');

    expect(view).toEqual<BodyMeasurementsView>({
      consent: false,
      latest: EMPTY_LATEST,
      measurements: [],
    });
    expect(harness.userRepository.manager.transaction).toHaveBeenCalledTimes(1);
    expect(harness.manager.update).toHaveBeenCalledTimes(1);
    expect(harness.manager.delete).toHaveBeenCalledTimes(1);
    expect(
      harness.state.users.find((item) => item.id === 'user-1'),
    ).toMatchObject({ bodyMeasurementsConsentAt: null });
    expect(
      harness.state.measurements.filter((row) => row.userId === 'user-1'),
    ).toHaveLength(0);
    expect(
      harness.state.measurements.filter((row) => row.userId === 'user-2'),
    ).toHaveLength(1);

    const repeated = await service.revokeConsent('user-1');
    expect(repeated.consent).toBe(false);
    expect(harness.userRepository.manager.transaction).toHaveBeenCalledTimes(2);
  });

  it('aborta a revogação sem resíduo quando uma escrita falha no meio', async () => {
    const harness = createHarness({
      users: [user('user-1', NOW)],
      measurements: [
        measurement('user-1', '2026-12-01', { weightKg: 70 }),
        measurement('user-1', '2026-12-02', { waistCm: 80 }),
      ],
    });
    harness.failMeasurementDelete = true;
    const service = await buildService(harness);

    await expect(service.revokeConsent('user-1')).rejects.toThrow(
      'falha ao remover medidas',
    );

    expect(harness.manager.update).toHaveBeenCalledTimes(1);
    expect(harness.manager.delete).toHaveBeenCalledTimes(1);
    expect(harness.state.users[0].bodyMeasurementsConsentAt).toEqual(NOW);
    expect(harness.state.measurements).toHaveLength(2);
  });

  it('recusa mutações de medida sem consentimento e esconde linhas no GET', async () => {
    const harness = createHarness({
      users: [user('user-1', null)],
      measurements: [measurement('user-1', '2026-12-01', { weightKg: 70 })],
    });
    const service = await buildService(harness);

    expect((await service.getView('user-1')).measurements).toEqual([]);

    await expectHttpError(
      service.saveMeasurement('user-1', '2026-12-01', { weightKg: 71 }, NOW),
      400,
      'CONSENT_REQUIRED',
    );
    await expectHttpError(
      service.deleteMeasurement('user-1', '2026-12-01'),
      400,
      'CONSENT_REQUIRED',
    );
    expect(harness.state.measurements).toEqual([
      expect.objectContaining({ weightKg: 70 }),
    ]);
  });

  it('isola leitura, escrita e exclusão por userId e responde 404 para data de outro atleta', async () => {
    const harness = createHarness({
      users: [user('user-1', NOW), user('user-2', NOW)],
      measurements: [
        measurement('user-1', '2026-12-01', { weightKg: 70 }),
        measurement('user-2', '2026-12-01', { weightKg: 90, waistCm: 100 }),
      ],
    });
    const service = await buildService(harness);

    const view = await service.getView('user-1');
    expect(view.measurements).toEqual([
      expect.objectContaining({
        id: 'row-user-1-2026-12-01',
        weightKg: 70,
        waistCm: null,
      }),
    ]);

    await expectHttpError(
      service.deleteMeasurement('user-1', '2026-12-02'),
      404,
      'BODY_MEASUREMENT_NOT_FOUND',
    );

    const secondUser = user('user-2', NOW);
    const harnessOnlySecond = createHarness({
      users: [user('user-1', NOW), secondUser],
      measurements: [measurement('user-2', '2026-12-03', { weightKg: 90 })],
    });
    const isolatedService = await buildService(harnessOnlySecond);

    await expectHttpError(
      isolatedService.deleteMeasurement('user-1', '2026-12-03'),
      404,
      'BODY_MEASUREMENT_NOT_FOUND',
    );
    expect(harnessOnlySecond.state.measurements).toEqual([
      expect.objectContaining({ userId: 'user-2', date: '2026-12-03' }),
    ]);

    await service.saveMeasurement(
      'user-1',
      '2026-12-05',
      { weightKg: 69 },
      NOW,
    );
    const userTwoView = await service.getView('user-2');
    expect(userTwoView.measurements).toEqual([
      expect.objectContaining({
        id: 'row-user-2-2026-12-01',
        weightKg: 90,
        waistCm: 100,
      }),
    ]);

    const snapshot = await service.getSnapshot('user-1');
    expect(snapshot?.current.weightKg).toEqual({
      value: 69,
      date: '2026-12-05',
    });
    expect(snapshot?.history).toHaveLength(2);
    expect(snapshot?.history.every((row) => row.date !== '2026-12-03')).toBe(
      true,
    );
  });

  it('devolve snapshot nulo sem consentimento ou sem registros', async () => {
    const withoutConsent = createHarness({
      users: [user('user-1', null)],
      measurements: [measurement('user-1', '2026-12-01', { weightKg: 70 })],
    });
    const serviceWithoutConsent = await buildService(withoutConsent);
    expect(await serviceWithoutConsent.getSnapshot('user-1')).toBeNull();

    const withoutRows = createHarness({
      users: [user('user-1', NOW)],
    });
    const serviceWithoutRows = await buildService(withoutRows);
    expect(await serviceWithoutRows.getSnapshot('user-1')).toBeNull();
  });

  it('limita o histórico do snapshot a 20 registros mais recentes mantendo o último valor sobre o histórico inteiro', async () => {
    const measurements: StoredMeasurement[] = [];
    for (let day = 1; day <= 25; day += 1) {
      const date = `2026-11-${String(day).padStart(2, '0')}`;
      measurements.push(
        measurement('user-1', date, {
          weightKg: 70 + day,
          ...(day === 1 ? { heightCm: 180 } : {}),
        }),
      );
    }
    const harness = createHarness({
      users: [user('user-1', NOW)],
      measurements,
    });
    const service = await buildService(harness);

    const snapshot = await service.getSnapshot('user-1');

    expect(snapshot).not.toBeNull();
    const result = snapshot as BodyMeasurementsSnapshot;
    expect(result.history).toHaveLength(20);
    expect(result.history.map((row) => row.date)).toEqual(
      measurements
        .map((row) => row.date)
        .sort()
        .reverse()
        .slice(0, 20),
    );
    expect(result.history[0].date).toBe('2026-11-25');
    expect(result.history.some((row) => row.date === '2026-11-01')).toBe(false);
    expect(result.current.weightKg).toEqual({
      value: 95,
      date: '2026-11-25',
    });
    expect(result.current.heightCm).toEqual({
      value: 180,
      date: '2026-11-01',
    });
    expect(result.history[0]).toEqual({
      date: '2026-11-25',
      weightKg: 95,
      heightCm: null,
      waistCm: null,
      hipCm: null,
      armCm: null,
      thighCm: null,
    });
  });
});
