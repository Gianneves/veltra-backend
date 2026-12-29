import { HttpException, Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { FindOperator } from 'typeorm';
import { User } from 'src/users/entities/user.entity';
import { HealthConditionsService } from './health-conditions.service';
import { HealthCondition } from './entities/health-condition.entity';
import {
  HEALTH_CONDITION_CATEGORIES,
  combineHealthConditionRestrictions,
  getFixedHealthConditionRestriction,
  getHealthConditionLabel,
  isHealthConditionCategory,
  type HealthConditionCategory,
  type HealthConditionRestriction,
} from './health-condition-restriction';

interface StoredCondition {
  id: string;
  userId: string;
  category: HealthConditionCategory;
  detail: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface DbState {
  users: User[];
  conditions: StoredCondition[];
}

const PRD_CATEGORIES: { value: HealthConditionCategory; label: string }[] = [
  {
    value: 'musculoskeletal_injury',
    label: 'Lesão ou dor musculoesquelética em recuperação',
  },
  { value: 'cardiac', label: 'Condição cardíaca' },
  { value: 'respiratory', label: 'Condição respiratória' },
  { value: 'pregnancy_postpartum', label: 'Gestação ou pós-parto' },
  { value: 'metabolic', label: 'Condição metabólica' },
  { value: 'other', label: 'Outra' },
];

const DEFAULT_RESTRICTION: HealthConditionRestriction = {
  volumeFactor: 1,
  longRunFactor: 1,
  maxQualitySessions: null,
  benchmarkDispensed: false,
  automatic: false,
};

function matchesWhere(
  row: Record<string, unknown>,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([key, expected]) => {
    const actual = row[key];
    if (expected instanceof FindOperator) {
      const operator = expected as unknown as { _type?: string; type?: string };
      const type = operator._type ?? operator.type;
      if (type === 'isNull') return actual === null || actual === undefined;
      throw new Error(`FindOperator não suportado no dublê: ${type}`);
    }
    return actual === expected;
  });
}

function createHarness(initial: {
  users?: User[];
  conditions?: StoredCondition[];
}) {
  const SAVE_BASE = new Date(2026, 11, 29, 10, 0, 0);
  let state: DbState = structuredClone({
    users: initial.users ?? [],
    conditions: initial.conditions ?? [],
  });
  let insideTransaction = false;
  let failUserUpdate = false;
  let failConditionDelete = false;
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
          return { ...user, ...partial } as User;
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
            new Error('remoção de condições fora da transação'),
          );
        }
        if (entity !== HealthCondition) {
          return Promise.reject(new Error('entidade inesperada no delete'));
        }
        if (failConditionDelete) {
          return Promise.reject(new Error('falha ao remover condições'));
        }
        const before = state.conditions.length;
        state.conditions = state.conditions.filter(
          (row) => row.userId !== criteria.userId,
        );
        return Promise.resolve({
          affected: before - state.conditions.length,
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
        return Promise.resolve(found ? { ...found } : null);
      },
    ),
    update: jest.fn(
      (
        criteria: string | Record<string, unknown>,
        partial: Partial<User>,
      ): Promise<{ affected: number }> => {
        let affected = 0;
        state.users = state.users.map((user) => {
          const matches =
            typeof criteria === 'string'
              ? user.id === criteria
              : matchesWhere(
                  user as unknown as Record<string, unknown>,
                  criteria,
                );
          if (!matches) return user;
          affected += 1;
          return { ...user, ...partial } as User;
        });
        return Promise.resolve({ affected });
      },
    ),
    manager: { transaction },
  };

  const conditionRepository = {
    find: jest.fn(
      (options: {
        where: Record<string, unknown>;
        order?: { createdAt?: 'ASC' | 'DESC' };
      }) => {
        const found = state.conditions
          .filter((row) =>
            matchesWhere(
              row as unknown as Record<string, unknown>,
              options.where,
            ),
          )
          .map((row) => ({ ...row }));
        found.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        if (options.order?.createdAt === 'DESC') found.reverse();
        return Promise.resolve(found);
      },
    ),
    findOne: jest.fn((options: { where: Record<string, unknown> }) => {
      const found = state.conditions.find((row) =>
        matchesWhere(row as unknown as Record<string, unknown>, options.where),
      );
      return Promise.resolve(found ? { ...found } : null);
    }),
    create: jest.fn((value: Partial<StoredCondition>) => ({ ...value })),
    save: jest.fn((entity: Partial<StoredCondition>) => {
      const row: StoredCondition = {
        id: entity.id as string,
        userId: entity.userId as string,
        category: entity.category as HealthConditionCategory,
        detail: entity.detail ?? null,
        createdAt: entity.createdAt as Date,
        updatedAt: entity.updatedAt as Date,
      };
      const existingIndex = state.conditions.findIndex(
        (item) => item.id === row.id,
      );
      if (!row.id) {
        idSequence += 1;
        row.id = `00000000-0000-7000-8000-${String(idSequence).padStart(
          12,
          '0',
        )}`;
      }
      const stamp = new Date(SAVE_BASE.getTime() + idSequence * 1000);
      if (!row.createdAt) row.createdAt = stamp;
      if (!row.updatedAt) row.updatedAt = stamp;
      if (existingIndex >= 0) {
        state.conditions[existingIndex] = row;
      } else {
        state.conditions.push(row);
      }
      return Promise.resolve({ ...row });
    }),
    delete: jest.fn(
      (criteria: {
        id?: string;
        userId?: string;
      }): Promise<{ affected: number }> => {
        const before = state.conditions.length;
        state.conditions = state.conditions.filter(
          (row) =>
            !matchesWhere(
              row as unknown as Record<string, unknown>,
              criteria as Record<string, unknown>,
            ),
        );
        return Promise.resolve({
          affected: before - state.conditions.length,
        });
      },
    ),
  };

  return {
    userRepository,
    conditionRepository,
    manager,
    get state() {
      return state;
    },
    set failUserUpdate(value: boolean) {
      failUserUpdate = value;
    },
    set failConditionDelete(value: boolean) {
      failConditionDelete = value;
    },
  };
}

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

async function buildService(harness: ReturnType<typeof createHarness>) {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      HealthConditionsService,
      {
        provide: getRepositoryToken(HealthCondition),
        useValue: harness.conditionRepository,
      },
      {
        provide: getRepositoryToken(User),
        useValue: harness.userRepository,
      },
    ],
  }).compile();

  return module.get<HealthConditionsService>(HealthConditionsService);
}

describe('HealthConditionsService', () => {
  const NOW = new Date(2026, 11, 29, 10, 0, 0);

  function user(
    id: string,
    healthConditionConsentAt: Date | null = null,
  ): User {
    return { id, healthConditionConsentAt } as User;
  }

  function condition(
    userId: string,
    category: HealthConditionCategory,
    options: Partial<StoredCondition> = {},
  ): StoredCondition {
    const sequence = options.id ?? `row-${userId}-${category}`;
    return {
      id: sequence,
      userId,
      category,
      detail: options.detail ?? null,
      createdAt: options.createdAt ?? NOW,
      updatedAt: options.updatedAt ?? NOW,
    };
  }

  it('devolve visão sem consentimento sem expor condições e com categorias na ordem do PRD', async () => {
    const harness = createHarness({
      users: [user('user-1', null)],
      conditions: [condition('user-1', 'cardiac', { detail: 'sensível' })],
    });
    const service = await buildService(harness);

    const view = await service.getView('user-1');

    expect(view).toEqual({
      consent: false,
      categories: PRD_CATEGORIES,
      conditions: [],
      restriction: DEFAULT_RESTRICTION,
    });
    expect(harness.conditionRepository.find).not.toHaveBeenCalled();
  });

  it('calcula restrição fixa por condição e combinada pelo mais conservador com automatic e benchmarkDispensed', async () => {
    const base = NOW.getTime();
    const categories: Array<{
      category: HealthConditionCategory;
      restriction: {
        volumeFactor: number;
        longRunFactor: number;
        maxQualitySessions: number | null;
      };
    }> = [
      {
        category: 'musculoskeletal_injury',
        restriction: {
          volumeFactor: 0.7,
          longRunFactor: 0.7,
          maxQualitySessions: 0,
        },
      },
      {
        category: 'cardiac',
        restriction: {
          volumeFactor: 0.6,
          longRunFactor: 0.6,
          maxQualitySessions: 0,
        },
      },
      {
        category: 'respiratory',
        restriction: {
          volumeFactor: 0.75,
          longRunFactor: 0.75,
          maxQualitySessions: 0,
        },
      },
      {
        category: 'pregnancy_postpartum',
        restriction: {
          volumeFactor: 0.75,
          longRunFactor: 0.75,
          maxQualitySessions: 0,
        },
      },
      {
        category: 'metabolic',
        restriction: {
          volumeFactor: 0.8,
          longRunFactor: 0.8,
          maxQualitySessions: 1,
        },
      },
      {
        category: 'other',
        restriction: {
          volumeFactor: 1,
          longRunFactor: 1,
          maxQualitySessions: null,
        },
      },
    ];
    const harness = createHarness({
      users: [user('user-1', NOW)],
      conditions: categories.map(({ category }, index) =>
        condition('user-1', category, {
          createdAt: new Date(base + index * 1000),
          updatedAt: new Date(base + index * 1000),
        }),
      ),
    });
    const service = await buildService(harness);

    const view = await service.getView('user-1');

    expect(view.consent).toBe(true);
    for (const expected of categories) {
      const row = view.conditions.find(
        (item) => item.category === expected.category,
      );
      expect(row?.restriction).toEqual(expected.restriction);
    }
    expect(view.restriction).toEqual({
      volumeFactor: 0.6,
      longRunFactor: 0.6,
      maxQualitySessions: 0,
      benchmarkDispensed: true,
      automatic: true,
    });
  });

  it('lista apenas as condições do atleta com consentimento', async () => {
    const first = new Date(2026, 11, 29, 8, 0, 0);
    const second = new Date(2026, 11, 29, 9, 0, 0);
    const harness = createHarness({
      users: [user('user-1', NOW), user('user-2', NOW)],
      conditions: [
        condition('user-1', 'respiratory', {
          createdAt: second,
          updatedAt: second,
          detail: 'asma',
        }),
        condition('user-1', 'cardiac', {
          createdAt: first,
          updatedAt: first,
          detail: null,
        }),
        condition('user-2', 'metabolic', {
          createdAt: first,
          updatedAt: first,
        }),
      ],
    });
    const service = await buildService(harness);

    const view = await service.getView('user-1');

    expect(view.conditions.map((item) => item.category)).toEqual([
      'cardiac',
      'respiratory',
    ]);
    expect(view.conditions[0].detail).toBeNull();
    expect(view.conditions[1].detail).toBe('asma');
    expect(view.conditions.every((item) => item.id !== undefined)).toBe(true);
  });

  it('aceita consentimento de forma idempotente mantendo o instante original', async () => {
    const harness = createHarness({
      users: [user('user-1', null)],
    });
    const service = await buildService(harness);

    const accepted = await service.acceptConsent('user-1', NOW);

    expect(accepted.consent).toBe(true);
    expect(accepted.conditions).toEqual([]);
    expect(accepted.categories).toEqual(PRD_CATEGORIES);
    expect(accepted.restriction).toEqual(DEFAULT_RESTRICTION);
    expect(harness.state.users[0].healthConditionConsentAt).toEqual(NOW);
    expect(harness.state.conditions).toHaveLength(0);

    const later = new Date(2026, 11, 30, 9, 0, 0);
    const repeated = await service.acceptConsent('user-1', later);

    expect(repeated.consent).toBe(true);
    expect(harness.state.users[0].healthConditionConsentAt).toEqual(NOW);
    expect(harness.state.conditions).toHaveLength(0);
  });

  it('revoga consentimento apagando todas as condições na mesma transação', async () => {
    const first = new Date(2026, 11, 29, 8, 0, 0);
    const second = new Date(2026, 11, 29, 9, 0, 0);
    const harness = createHarness({
      users: [
        {
          ...user('user-1', NOW),
          healthConsentAt: first,
          bodyMeasurementsConsentAt: second,
        } as User,
        user('user-2', NOW),
      ],
      conditions: [
        condition('user-1', 'cardiac', {
          createdAt: first,
          updatedAt: first,
        }),
        condition('user-1', 'respiratory', {
          createdAt: second,
          updatedAt: second,
        }),
        condition('user-2', 'metabolic', {
          createdAt: first,
          updatedAt: first,
        }),
      ],
    });
    const service = await buildService(harness);

    const view = await service.revokeConsent('user-1');

    expect(view).toEqual({
      consent: false,
      categories: PRD_CATEGORIES,
      conditions: [],
      restriction: DEFAULT_RESTRICTION,
    });
    expect(harness.userRepository.manager.transaction).toHaveBeenCalledTimes(1);
    expect(harness.manager.update).toHaveBeenCalledTimes(1);
    expect(harness.manager.delete).toHaveBeenCalledTimes(1);
    expect(
      harness.state.users.find((item) => item.id === 'user-1'),
    ).toMatchObject({
      healthConditionConsentAt: null,
      healthConsentAt: first,
      bodyMeasurementsConsentAt: second,
    });
    expect(
      harness.state.conditions.filter((row) => row.userId === 'user-1'),
    ).toHaveLength(0);
    expect(
      harness.state.conditions.filter((row) => row.userId === 'user-2'),
    ).toHaveLength(1);

    const repeated = await service.revokeConsent('user-1');
    expect(repeated.consent).toBe(false);
    expect(harness.userRepository.manager.transaction).toHaveBeenCalledTimes(2);
  });

  it('aborta a revogação sem resíduo quando uma escrita falha no meio', async () => {
    const harness = createHarness({
      users: [user('user-1', NOW)],
      conditions: [
        condition('user-1', 'cardiac'),
        condition('user-1', 'respiratory'),
      ],
    });
    const service = await buildService(harness);

    harness.failUserUpdate = true;
    await expect(service.revokeConsent('user-1')).rejects.toThrow(
      'falha ao atualizar usuário',
    );
    expect(
      harness.state.users.find((item) => item.id === 'user-1')
        ?.healthConditionConsentAt,
    ).toEqual(NOW);
    expect(harness.state.conditions).toHaveLength(2);

    harness.failUserUpdate = false;
    harness.failConditionDelete = true;
    await expect(service.revokeConsent('user-1')).rejects.toThrow(
      'falha ao remover condições',
    );

    expect(harness.manager.update).toHaveBeenCalled();
    expect(harness.manager.delete).toHaveBeenCalled();
    expect(
      harness.state.users.find((item) => item.id === 'user-1')
        ?.healthConditionConsentAt,
    ).toEqual(NOW);
    expect(harness.state.conditions).toHaveLength(2);
  });

  it('é idempotente ao revogar sem consentimento', async () => {
    const harness = createHarness({
      users: [user('user-1', null)],
    });
    const service = await buildService(harness);

    const view = await service.revokeConsent('user-1');

    expect(view).toEqual({
      consent: false,
      categories: PRD_CATEGORIES,
      conditions: [],
      restriction: DEFAULT_RESTRICTION,
    });
    expect(harness.userRepository.manager.transaction).toHaveBeenCalledTimes(1);
    expect(harness.state.users[0].healthConditionConsentAt).toBeNull();
  });

  it('recusa POST, PUT e DELETE de condição sem consentimento com CONDITION_CONSENT_REQUIRED sem escrita', async () => {
    const existing = condition('user-1', 'cardiac', {
      id: '00000000-0000-7000-8000-000000000001',
    });
    const harness = createHarness({
      users: [user('user-1', null)],
      conditions: [existing],
    });
    const service = await buildService(harness);

    await expectHttpError(
      service.createCondition('user-1', {
        category: 'respiratory',
        detail: 'asma',
      }),
      400,
      'CONDITION_CONSENT_REQUIRED',
    );
    await expectHttpError(
      service.updateCondition('user-1', existing.id, { detail: 'outro' }),
      400,
      'CONDITION_CONSENT_REQUIRED',
    );
    await expectHttpError(
      service.updateCondition('user-1', 'not-a-uuid', { detail: 'outro' }),
      400,
      'CONDITION_CONSENT_REQUIRED',
    );
    await expectHttpError(
      service.deleteCondition('user-1', existing.id),
      400,
      'CONDITION_CONSENT_REQUIRED',
    );
    await expectHttpError(
      service.deleteCondition('user-1', 'not-a-uuid'),
      400,
      'CONDITION_CONSENT_REQUIRED',
    );

    expect(harness.conditionRepository.save).not.toHaveBeenCalled();
    expect(harness.conditionRepository.delete).not.toHaveBeenCalled();
    expect(harness.conditionRepository.findOne).not.toHaveBeenCalled();
    expect(harness.state.conditions).toEqual([existing]);
    expect(harness.state.users[0].healthConditionConsentAt).toBeNull();
  });

  it('recusa categoria fora da lista e detalhe inválido com INVALID_HEALTH_CONDITION', async () => {
    const harness = createHarness({
      users: [user('user-1', NOW)],
    });
    const service = await buildService(harness);

    for (const invalidDto of [
      {},
      { category: 'unknown' },
      { category: null },
      { category: 42 },
      { category: 'cardiac', detail: 42 },
      { category: 'cardiac', detail: 'a'.repeat(501) },
    ]) {
      await expectHttpError(
        service.createCondition('user-1', invalidDto),
        400,
        'INVALID_HEALTH_CONDITION',
      );
    }
    expect(harness.state.conditions).toHaveLength(0);
    expect(harness.conditionRepository.save).not.toHaveBeenCalled();

    const created = await service.createCondition('user-1', {
      category: 'cardiac',
      detail: '  acompanhamento cardiológico  ',
    });
    expect(created.planAdjustment).toBeNull();
    expect(created.conditions).toHaveLength(1);
    expect(created.conditions[0]).toMatchObject({
      category: 'cardiac',
      detail: 'acompanhamento cardiológico',
    });

    const blankDetail = await service.createCondition('user-1', {
      category: 'other',
      detail: '   ',
    });
    expect(blankDetail.conditions).toHaveLength(2);
    const other = blankDetail.conditions.find(
      (item) => item.category === 'other',
    );
    expect(other?.detail).toBeNull();

    const conditionId = created.conditions[0].id;
    for (const invalidDto of [
      { category: 'unknown' },
      { category: 42 },
      { detail: 42 },
      { detail: 'x'.repeat(501) },
    ]) {
      await expectHttpError(
        service.updateCondition('user-1', conditionId, invalidDto),
        400,
        'INVALID_HEALTH_CONDITION',
      );
    }
    expect(
      harness.state.conditions.find((item) => item.id === conditionId),
    ).toMatchObject({
      category: 'cardiac',
      detail: 'acompanhamento cardiológico',
    });
  });

  it('responde HEALTH_CONDITION_NOT_FOUND para id malformado, inexistente ou de outro atleta', async () => {
    const ownCondition = condition('user-1', 'cardiac', {
      id: '00000000-0000-7000-8000-000000000101',
    });
    const foreignCondition = condition('user-2', 'respiratory', {
      id: '00000000-0000-7000-8000-000000000102',
      detail: 'asma',
    });
    const harness = createHarness({
      users: [user('user-1', NOW), user('user-2', NOW)],
      conditions: [ownCondition, foreignCondition],
    });
    const service = await buildService(harness);

    for (const id of [
      'not-a-uuid',
      '00000000-0000-7000-8000-000000000999',
      foreignCondition.id,
    ]) {
      await expectHttpError(
        service.updateCondition('user-1', id, { detail: 'tentativa' }),
        404,
        'HEALTH_CONDITION_NOT_FOUND',
      );
      await expectHttpError(
        service.deleteCondition('user-1', id),
        404,
        'HEALTH_CONDITION_NOT_FOUND',
      );
    }

    expect(harness.state.conditions).toEqual([ownCondition, foreignCondition]);
    expect(harness.conditionRepository.save).not.toHaveBeenCalled();
    expect(harness.conditionRepository.delete).not.toHaveBeenCalled();
  });

  it('atualiza parcialmente preservando campos omitidos e limpando detalhe com null ou vazio', async () => {
    const first = condition('user-1', 'cardiac', {
      id: '00000000-0000-7000-8000-000000000201',
      detail: 'acompanhamento',
    });
    const second = condition('user-1', 'respiratory', {
      id: '00000000-0000-7000-8000-000000000202',
      detail: 'asma',
      createdAt: new Date(2026, 11, 29, 11, 0, 0),
    });
    const harness = createHarness({
      users: [user('user-1', NOW)],
      conditions: [first, second],
    });
    const service = await buildService(harness);

    const detailOnly = await service.updateCondition('user-1', first.id, {
      detail: '  novo detalhe  ',
    });
    expect(detailOnly.planAdjustment).toBeNull();
    expect(
      detailOnly.conditions.find((item) => item.id === first.id),
    ).toMatchObject({
      category: 'cardiac',
      detail: 'novo detalhe',
    });
    expect(
      detailOnly.conditions.find((item) => item.id === second.id),
    ).toMatchObject({ category: 'respiratory', detail: 'asma' });

    const categoryOnly = await service.updateCondition('user-1', first.id, {
      category: 'metabolic',
    });
    expect(
      categoryOnly.conditions.find((item) => item.id === first.id),
    ).toMatchObject({
      category: 'metabolic',
      detail: 'novo detalhe',
    });

    const clearedNull = await service.updateCondition('user-1', first.id, {
      detail: null,
    });
    expect(
      clearedNull.conditions.find((item) => item.id === first.id),
    ).toMatchObject({ category: 'metabolic', detail: null });

    await service.updateCondition('user-1', first.id, {
      detail: 'temporário',
    });
    const clearedBlank = await service.updateCondition('user-1', first.id, {
      detail: '   ',
    });
    expect(
      clearedBlank.conditions.find((item) => item.id === first.id),
    ).toMatchObject({ category: 'metabolic', detail: null });
  });

  it('remove apenas a condição indicada', async () => {
    const first = condition('user-1', 'cardiac', {
      id: '00000000-0000-7000-8000-000000000301',
      detail: 'acompanhamento',
    });
    const second = condition('user-1', 'respiratory', {
      id: '00000000-0000-7000-8000-000000000302',
      detail: 'asma',
      createdAt: new Date(2026, 11, 29, 11, 0, 0),
    });
    const harness = createHarness({
      users: [user('user-1', NOW)],
      conditions: [first, second],
    });
    const service = await buildService(harness);

    const view = await service.deleteCondition('user-1', first.id);

    expect(view.planAdjustment).toBeNull();
    expect(view.conditions).toHaveLength(1);
    expect(view.conditions[0]).toMatchObject({
      id: second.id,
      category: 'respiratory',
      detail: 'asma',
    });
    expect(harness.state.conditions).toEqual([second]);
  });

  it('isola leitura e escrita por userId', async () => {
    const userOneCondition = condition('user-1', 'cardiac', {
      id: '00000000-0000-7000-8000-000000000401',
    });
    const userTwoCondition = condition('user-2', 'respiratory', {
      id: '00000000-0000-7000-8000-000000000402',
      detail: 'asma',
    });
    const harness = createHarness({
      users: [user('user-1', NOW), user('user-2', NOW)],
      conditions: [userOneCondition, userTwoCondition],
    });
    const service = await buildService(harness);

    const view = await service.getView('user-1');
    expect(view.conditions.map((item) => item.id)).toEqual([
      userOneCondition.id,
    ]);

    const created = await service.createCondition('user-1', {
      category: 'metabolic',
      detail: 'diabetes',
    });
    const createdId = created.conditions.find(
      (item) => item.category === 'metabolic',
    )?.id as string;
    expect(
      (await service.getView('user-2')).conditions.map((item) => item.id),
    ).toEqual([userTwoCondition.id]);

    await service.updateCondition('user-1', createdId, { detail: 'glicemia' });
    expect(
      harness.state.conditions.find((item) => item.id === userTwoCondition.id),
    ).toEqual(userTwoCondition);

    await service.deleteCondition('user-1', createdId);
    expect(
      harness.state.conditions.find((item) => item.id === userTwoCondition.id),
    ).toEqual(userTwoCondition);
    expect(
      (await service.getSnapshot('user-1'))?.conditions.map(
        (item) => item.category,
      ),
    ).toEqual(['cardiac']);
    expect(
      (await service.getSnapshot('user-2'))?.conditions.map(
        (item) => item.category,
      ),
    ).toEqual(['respiratory']);
  });

  it('não loga categoria ou detalhe e preserva os demais consentimentos e Medidas corporais', async () => {
    const healthConsentAt = new Date(2026, 10, 1, 10, 0, 0);
    const measurementConsentAt = new Date(2026, 10, 2, 10, 0, 0);
    const harness = createHarness({
      users: [
        {
          ...user('user-1', NOW),
          healthConsentAt,
          bodyMeasurementsConsentAt: measurementConsentAt,
        } as User,
      ],
    });
    const service = await buildService(harness);
    const secretDetail = 'segredo cardiológico';
    const spies = [
      jest.spyOn(console, 'log').mockImplementation(() => undefined),
      jest.spyOn(console, 'info').mockImplementation(() => undefined),
      jest.spyOn(console, 'warn').mockImplementation(() => undefined),
      jest.spyOn(console, 'error').mockImplementation(() => undefined),
      jest.spyOn(console, 'debug').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined),
      jest
        .spyOn(Logger.prototype, 'verbose')
        .mockImplementation(() => undefined),
    ];

    try {
      const created = await service.createCondition('user-1', {
        category: 'cardiac',
        detail: secretDetail,
      });
      expect(created.planAdjustment).toBeNull();
      const id = created.conditions[0].id;
      await service.updateCondition('user-1', id, {
        category: 'respiratory',
        detail: `${secretDetail} atualizado`,
      });
      await service.deleteCondition('user-1', id);

      const userAfterMutations = harness.state.users[0];
      expect(userAfterMutations.healthConsentAt).toEqual(healthConsentAt);
      expect(userAfterMutations.bodyMeasurementsConsentAt).toEqual(
        measurementConsentAt,
      );
      expect(userAfterMutations.healthConditionConsentAt).toEqual(NOW);

      await service.createCondition('user-1', {
        category: 'cardiac',
        detail: secretDetail,
      });
      await service.revokeConsent('user-1');
      const userAfterRevoke = harness.state.users[0];
      expect(userAfterRevoke.healthConditionConsentAt).toBeNull();
      expect(userAfterRevoke.healthConsentAt).toEqual(healthConsentAt);
      expect(userAfterRevoke.bodyMeasurementsConsentAt).toEqual(
        measurementConsentAt,
      );

      const logged = spies.flatMap((spy) => spy.mock.calls);
      const serialized = JSON.stringify(logged);
      expect(serialized).not.toContain('cardiac');
      expect(serialized).not.toContain('respiratory');
      expect(serialized).not.toContain(secretDetail);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  it('devolve snapshot nulo sem consentimento ou sem condição', async () => {
    const withoutConsent = createHarness({
      users: [user('user-1', null)],
      conditions: [condition('user-1', 'cardiac')],
    });
    expect(
      await (await buildService(withoutConsent)).getSnapshot('user-1'),
    ).toBeNull();

    const withoutConditions = createHarness({
      users: [user('user-1', NOW)],
    });
    expect(
      await (await buildService(withoutConditions)).getSnapshot('user-1'),
    ).toBeNull();
  });

  it('devolve snapshot com condições e restrição efetiva sem id nem auditoria', async () => {
    const first = new Date(2026, 11, 29, 8, 0, 0);
    const second = new Date(2026, 11, 29, 9, 0, 0);
    const harness = createHarness({
      users: [user('user-1', NOW)],
      conditions: [
        condition('user-1', 'metabolic', {
          detail: 'diabetes',
          createdAt: second,
          updatedAt: second,
        }),
        condition('user-1', 'cardiac', {
          detail: 'acompanhamento',
          createdAt: first,
          updatedAt: first,
        }),
      ],
    });
    const service = await buildService(harness);

    const snapshot = await service.getSnapshot('user-1');

    expect(snapshot).toEqual({
      conditions: [
        {
          category: 'cardiac',
          label: 'Condição cardíaca',
          detail: 'acompanhamento',
        },
        {
          category: 'metabolic',
          label: 'Condição metabólica',
          detail: 'diabetes',
        },
      ],
      restriction: {
        volumeFactor: 0.6,
        longRunFactor: 0.6,
        maxQualitySessions: 0,
        benchmarkDispensed: true,
        automatic: true,
      },
    });
    expect(snapshot?.conditions[0]).not.toHaveProperty('id');
    expect(snapshot?.conditions[0]).not.toHaveProperty('createdAt');
  });

  it('cobre o mapeamento fixo e os rótulos de todas as categorias do PRD', () => {
    expect(HEALTH_CONDITION_CATEGORIES).toEqual(PRD_CATEGORIES);
    const expected: Record<
      HealthConditionCategory,
      {
        volumeFactor: number;
        longRunFactor: number;
        maxQualitySessions: number | null;
      }
    > = {
      musculoskeletal_injury: {
        volumeFactor: 0.7,
        longRunFactor: 0.7,
        maxQualitySessions: 0,
      },
      cardiac: {
        volumeFactor: 0.6,
        longRunFactor: 0.6,
        maxQualitySessions: 0,
      },
      respiratory: {
        volumeFactor: 0.75,
        longRunFactor: 0.75,
        maxQualitySessions: 0,
      },
      pregnancy_postpartum: {
        volumeFactor: 0.75,
        longRunFactor: 0.75,
        maxQualitySessions: 0,
      },
      metabolic: {
        volumeFactor: 0.8,
        longRunFactor: 0.8,
        maxQualitySessions: 1,
      },
      other: {
        volumeFactor: 1,
        longRunFactor: 1,
        maxQualitySessions: null,
      },
    };
    for (const entry of PRD_CATEGORIES) {
      expect(isHealthConditionCategory(entry.value)).toBe(true);
      expect(getHealthConditionLabel(entry.value)).toBe(entry.label);
      expect(getFixedHealthConditionRestriction(entry.value)).toEqual(
        expected[entry.value],
      );
    }
    expect(isHealthConditionCategory('unknown')).toBe(false);
    expect(isHealthConditionCategory(null)).toBe(false);
    expect(isHealthConditionCategory(42)).toBe(false);
  });

  it('combina restrições pelo mais conservador em todas as combinações do mapeamento', () => {
    const cases: Array<{
      categories: HealthConditionCategory[];
      expected: HealthConditionRestriction;
    }> = [
      { categories: [], expected: DEFAULT_RESTRICTION },
      {
        categories: ['other'],
        expected: {
          volumeFactor: 1,
          longRunFactor: 1,
          maxQualitySessions: null,
          benchmarkDispensed: false,
          automatic: false,
        },
      },
      {
        categories: ['metabolic'],
        expected: {
          volumeFactor: 0.8,
          longRunFactor: 0.8,
          maxQualitySessions: 1,
          benchmarkDispensed: false,
          automatic: true,
        },
      },
      {
        categories: ['musculoskeletal_injury'],
        expected: {
          volumeFactor: 0.7,
          longRunFactor: 0.7,
          maxQualitySessions: 0,
          benchmarkDispensed: true,
          automatic: true,
        },
      },
      {
        categories: ['cardiac', 'respiratory'],
        expected: {
          volumeFactor: 0.6,
          longRunFactor: 0.6,
          maxQualitySessions: 0,
          benchmarkDispensed: true,
          automatic: true,
        },
      },
      {
        categories: ['metabolic', 'cardiac'],
        expected: {
          volumeFactor: 0.6,
          longRunFactor: 0.6,
          maxQualitySessions: 0,
          benchmarkDispensed: true,
          automatic: true,
        },
      },
      {
        categories: ['metabolic', 'other'],
        expected: {
          volumeFactor: 0.8,
          longRunFactor: 0.8,
          maxQualitySessions: 1,
          benchmarkDispensed: false,
          automatic: true,
        },
      },
      {
        categories: ['respiratory', 'pregnancy_postpartum'],
        expected: {
          volumeFactor: 0.75,
          longRunFactor: 0.75,
          maxQualitySessions: 0,
          benchmarkDispensed: true,
          automatic: true,
        },
      },
      {
        categories: ['metabolic', 'respiratory'],
        expected: {
          volumeFactor: 0.75,
          longRunFactor: 0.75,
          maxQualitySessions: 0,
          benchmarkDispensed: true,
          automatic: true,
        },
      },
      {
        categories: ['respiratory', 'other'],
        expected: {
          volumeFactor: 0.75,
          longRunFactor: 0.75,
          maxQualitySessions: 0,
          benchmarkDispensed: true,
          automatic: true,
        },
      },
      {
        categories: [
          'musculoskeletal_injury',
          'cardiac',
          'respiratory',
          'pregnancy_postpartum',
          'metabolic',
          'other',
        ],
        expected: {
          volumeFactor: 0.6,
          longRunFactor: 0.6,
          maxQualitySessions: 0,
          benchmarkDispensed: true,
          automatic: true,
        },
      },
    ];

    for (const { categories, expected } of cases) {
      expect(combineHealthConditionRestrictions(categories)).toEqual(expected);
      expect(
        combineHealthConditionRestrictions([...categories].reverse()),
      ).toEqual(expected);
    }
  });
});
