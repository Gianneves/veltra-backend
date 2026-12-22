import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { HealthGuidanceService } from 'src/health-guidance/health-guidance.service';
import { AthleteProfileService } from 'src/training-plans/athlete-profile.service';
import { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import { ProposalValidationService } from './proposal-validation.service';

function futureWeekStart(daysAhead = 7): string {
  const date = new Date();
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7) + daysAhead);
  date.setHours(0, 0, 0, 0);
  return date.toISOString();
}

function buildSession(overrides: {
  id: string;
  day: string;
  dayOrder: number;
  type?: string;
  plannedDistance?: number;
  plannedPace?: number;
  userId?: string;
  weekStart?: string;
}) {
  return {
    id: overrides.id,
    planId: 'plan-1',
    day: overrides.day,
    dayOrder: overrides.dayOrder,
    type: overrides.type ?? 'easy',
    plannedDistance: overrides.plannedDistance ?? 10000,
    plannedPace: overrides.plannedPace ?? 350,
    plan: {
      id: 'plan-1',
      userId: overrides.userId ?? 'user-1',
      weekStart: overrides.weekStart ?? futureWeekStart(7),
    },
  };
}

describe('ProposalValidationService', () => {
  let service: ProposalValidationService;
  let sessionRepository: { find: jest.Mock; findOne: jest.Mock };
  let athleteProfileService: { getAge: jest.Mock };
  let healthGuidanceService: {
    buildReturnSessionProposal: jest.Mock;
    buildProgressionFreezeProposal: jest.Mock;
  };

  beforeEach(async () => {
    sessionRepository = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
    };
    athleteProfileService = { getAge: jest.fn().mockResolvedValue(undefined) };
    healthGuidanceService = {
      buildReturnSessionProposal: jest.fn().mockResolvedValue({
        proposal: {
          kind: 'return_session',
          sessionId: 'rest-1',
          planId: 'plan-1',
          before: {
            day: 'Qua',
            type: 'rest',
            plannedDistance: 0,
            plannedPace: 0,
          },
          changes: {
            type: 'recovery',
            plannedDistance: 3000,
            plannedPace: 420,
            notes:
              'Sessão de retorno: corra leve para sentir como o corpo responde antes de retomar o plano.',
          },
          reason: 'Voltar leve',
        },
      }),
      buildProgressionFreezeProposal: jest.fn().mockResolvedValue({
        proposal: {
          kind: 'progression_freeze',
          before: {
            weeks: [
              { weekStart: futureWeekStart(7), plannedKm: 32000 },
              { weekStart: futureWeekStart(14), plannedKm: 24000 },
            ],
          },
          changes: {
            weeks: [
              { weekStart: futureWeekStart(7), plannedKm: 20000 },
              { weekStart: futureWeekStart(14), plannedKm: 20000 },
            ],
          },
          reason: 'Recuperação',
        },
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProposalValidationService,
        {
          provide: getRepositoryToken(TrainingSession),
          useValue: sessionRepository,
        },
        { provide: AthleteProfileService, useValue: athleteProfileService },
        { provide: HealthGuidanceService, useValue: healthGuidanceService },
      ],
    }).compile();

    service = module.get<ProposalValidationService>(ProposalValidationService);
  });

  it('valida propostas com o mapa de sessões montado pelo contexto', async () => {
    sessionRepository.findOne.mockResolvedValue(
      buildSession({ id: 'session-1', day: 'Qua', dayOrder: 2 }),
    );

    const result = await service.validateProposals(
      'user-1',
      [
        {
          session: 1,
          changes: { plannedDistance: 11500, plannedPace: 360 },
          reason: 'Recuperação',
        },
      ],
      new Map([[1, 'session-1']]),
    );

    expect(result.rejections).toEqual([]);
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0]).toMatchObject({
      session: 1,
      sessionId: 'session-1',
      planId: 'plan-1',
      changes: { plannedDistance: 11500, plannedPace: 360 },
      reason: 'Recuperação',
    });
  });

  it('aceita mudança de dia/notas em descanso como o chat', async () => {
    sessionRepository.findOne.mockResolvedValue(
      buildSession({
        id: 'rest-1',
        day: 'Qua',
        dayOrder: 2,
        type: 'rest',
        plannedDistance: 0,
        plannedPace: 0,
      }),
    );

    const result = await service.validateProposals(
      'user-1',
      [
        {
          session: 1,
          changes: { day: 'Qui', notes: 'descanso movido' },
          reason: 'Ajustar a semana',
        },
      ],
      new Map([[1, 'rest-1']]),
    );

    expect(result.rejections).toEqual([]);
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0].changes).toEqual({
      day: 'Qui',
      notes: 'descanso movido',
    });
  });

  it('devolve cada código de rejeição com a mensagem do chat', async () => {
    const future = () =>
      buildSession({ id: 'session-1', day: 'Qua', dayOrder: 2 });

    const invalid = await service.validateProposals(
      'user-1',
      [{ session: 9, changes: { notes: 'mais leve' }, reason: 'Recuperação' }],
      new Map(),
    );
    expect(invalid.rejections).toEqual([
      {
        session: 9,
        code: 'INVALID_SESSION',
        message:
          'Sessão [9] não existe nos treinos futuros listados (pode ser passada ou número errado). Confira os números [N] da semana e peça de novo. Nada foi alterado.',
      },
    ]);

    sessionRepository.findOne.mockResolvedValue(
      buildSession({
        id: 'session-1',
        day: 'Qua',
        dayOrder: 2,
        weekStart: futureWeekStart(-14),
      }),
    );
    const past = await service.validateProposals(
      'user-1',
      [{ session: 1, changes: { notes: 'mais leve' }, reason: 'Recuperação' }],
      new Map([[1, 'session-1']]),
    );
    expect(past.rejections).toEqual([
      {
        session: 1,
        code: 'PAST_OR_REST',
        message:
          'Sessão [1] já passou e não pode ser alterada. Posso ajustar só treinos futuros. Nada foi alterado.',
      },
    ]);

    sessionRepository.findOne.mockResolvedValue(future());
    const outOfRange = await service.validateProposals(
      'user-1',
      [{ session: 1, changes: { plannedDistance: 20000 }, reason: 'Forte' }],
      new Map([[1, 'session-1']]),
    );
    expect(outOfRange.rejections).toEqual([
      {
        session: 1,
        code: 'OUT_OF_RANGE',
        message:
          'Sessão [1]: não propus porque passou do limite seguro (±25% distância, ±10% pace). Nada foi alterado — quer que eu proponha dentro do limite?',
      },
    ]);

    const empty = await service.validateProposals(
      'user-1',
      [{ session: 1, changes: { type: 'descanso' }, reason: 'Trocar' }],
      new Map([[1, 'session-1']]),
    );
    expect(empty.rejections).toEqual([
      {
        session: 1,
        code: 'EMPTY_CHANGES',
        message:
          'Sessão [1]: não identifiquei mudança válida (tipo, distância, pace, dia ou observação). Nada foi alterado — pode detalhar o ajuste?',
      },
    ]);

    const duplicated = await service.validateProposals(
      'user-1',
      [
        { session: 1, changes: { notes: 'mais leve' }, reason: 'Recuperação' },
        { session: 1, changes: { notes: 'mais leve' }, reason: 'Recuperação' },
      ],
      new Map([[1, 'session-1']]),
    );
    expect(duplicated.proposals).toHaveLength(1);
    expect(duplicated.rejections).toEqual([
      {
        session: 1,
        code: 'MALFORMED',
        message:
          'Sessão [1] repetida no mesmo pedido — considerei só a primeira. Nada foi alterado para a repetição.',
      },
    ]);

    const session1 = buildSession({ id: 'session-1', day: 'Qua', dayOrder: 2 });
    const session2 = buildSession({ id: 'session-2', day: 'Qui', dayOrder: 3 });
    sessionRepository.findOne.mockImplementation(
      ({ where }: { where: { id: string } }) =>
        Promise.resolve(where.id === 'session-2' ? session2 : session1),
    );
    const collision = await service.validateProposals(
      'user-1',
      [
        { session: 1, changes: { day: 'Sáb' }, reason: 'Mover' },
        { session: 2, changes: { day: 'Sáb' }, reason: 'Mover' },
      ],
      new Map([
        [1, 'session-1'],
        [2, 'session-2'],
      ]),
    );
    expect(collision.proposals).toHaveLength(1);
    expect(collision.rejections).toEqual([
      {
        session: 2,
        code: 'DAY_COLLISION',
        message:
          'Sessão [2]: não propus mover para Sáb porque outra mudança do mesmo pedido já ocupa esse dia. Escolha outro dia. Nada foi alterado.',
      },
    ]);
  });

  it('recusa sessão concluída hoje como `PAST_OR_REST` quando a validação vem do relato', async () => {
    const todayOrder = (new Date().getDay() + 6) % 7;
    sessionRepository.findOne.mockResolvedValue({
      ...buildSession({
        id: 'session-1',
        day: 'Seg',
        dayOrder: todayOrder,
        weekStart: futureWeekStart(0),
      }),
      completed: true,
    });

    const result = await service.validateProposals(
      'user-1',
      [
        {
          session: 1,
          changes: { plannedDistance: 8000 },
          reason: 'Recuperação',
        },
      ],
      new Map([[1, 'session-1']]),
      { requireOpenSession: true },
    );

    expect(result.proposals).toEqual([]);
    expect(result.rejections).toEqual([
      {
        session: 1,
        code: 'PAST_OR_REST',
        message:
          'Sessão [1] já foi concluída e não pode ser alterada. Posso ajustar só treinos futuros e não concluídos. Nada foi alterado.',
      },
    ]);
  });

  it('aceita uma return_session no relato e recusa a segunda ou fora do contexto', async () => {
    const allowed = await service.validateProposals(
      'user-1',
      [
        {
          kind: 'return_session',
          changes: {},
          reason: 'Voltar leve',
        },
        {
          kind: 'return_session',
          changes: {},
          reason: 'Outra tentativa',
        },
      ],
      new Map(),
      { allowReturnSession: true },
    );

    expect(allowed.proposals).toHaveLength(1);
    expect(allowed.proposals[0]).toMatchObject({
      kind: 'return_session',
      sessionId: 'rest-1',
      planId: 'plan-1',
      before: { day: 'Qua', type: 'rest' },
      changes: { type: 'recovery', plannedDistance: 3000 },
      reason: 'Voltar leve',
    });
    expect(allowed.rejections).toHaveLength(1);
    expect(allowed.rejections[0]).toMatchObject({
      session: null,
      code: 'MALFORMED',
    });
    expect(
      healthGuidanceService.buildReturnSessionProposal,
    ).toHaveBeenCalledTimes(1);

    healthGuidanceService.buildReturnSessionProposal.mockClear();
    const outside = await service.validateProposals(
      'user-1',
      [{ kind: 'return_session', changes: {}, reason: 'Voltar leve' }],
      new Map(),
    );

    expect(outside.proposals).toEqual([]);
    expect(outside.rejections).toEqual([
      {
        session: null,
        code: 'MALFORMED',
        message: expect.stringContaining('relato de orientação') as string,
      },
    ]);
    expect(
      healthGuidanceService.buildReturnSessionProposal,
    ).not.toHaveBeenCalled();
  });

  it('devolve a rejeição do resolvedor sem chamar a edição de sessão', async () => {
    for (const code of ['NO_REST_DAY', 'AGE_CAP']) {
      const message = `Recusa específica de ${code}`;
      healthGuidanceService.buildReturnSessionProposal.mockResolvedValueOnce({
        rejection: { code, message },
      });

      const result = await service.validateProposals(
        'user-1',
        [{ kind: 'return_session', changes: {}, reason: 'Voltar leve' }],
        new Map(),
        { allowReturnSession: true },
      );

      expect(result.proposals).toEqual([]);
      expect(result.rejections).toEqual([{ session: null, code, message }]);
    }

    for (const code of ['NO_FUTURE_WEEK']) {
      const message = `Recusa específica de ${code}`;
      healthGuidanceService.buildProgressionFreezeProposal.mockResolvedValueOnce(
        {
          rejection: { code, message },
        },
      );

      const result = await service.validateProposals(
        'user-1',
        [{ kind: 'progression_freeze', changes: {}, reason: 'Recuperação' }],
        new Map(),
        { allowProgressionFreeze: true },
      );

      expect(result.proposals).toEqual([]);
      expect(result.rejections).toEqual([{ session: null, code, message }]);
    }
  });

  it('aceita uma progression_freeze no relato e recusa a segunda ou fora do contexto', async () => {
    const reportCreatedAt = new Date('2026-12-13T10:00:00Z');
    const allowed = await service.validateProposals(
      'user-1',
      [
        {
          kind: 'progression_freeze',
          changes: {},
          reason: 'Recuperação',
        },
        {
          kind: 'progression_freeze',
          changes: {},
          reason: 'Outra tentativa',
        },
      ],
      new Map(),
      { allowProgressionFreeze: true, reportCreatedAt },
    );

    expect(allowed.proposals).toHaveLength(1);
    expect(allowed.proposals[0]).toMatchObject({
      kind: 'progression_freeze',
      before: {
        weeks: [
          { weekStart: futureWeekStart(7), plannedKm: 32000 },
          { weekStart: futureWeekStart(14), plannedKm: 24000 },
        ],
      },
      changes: {
        weeks: [
          { weekStart: futureWeekStart(7), plannedKm: 20000 },
          { weekStart: futureWeekStart(14), plannedKm: 20000 },
        ],
      },
      reason: 'Recuperação',
    });
    expect(allowed.proposals[0]).not.toHaveProperty('session');
    expect(allowed.rejections).toHaveLength(1);
    expect(allowed.rejections[0]).toMatchObject({
      session: null,
      code: 'MALFORMED',
    });
    expect(
      healthGuidanceService.buildProgressionFreezeProposal,
    ).toHaveBeenCalledTimes(1);
    expect(
      healthGuidanceService.buildProgressionFreezeProposal,
    ).toHaveBeenCalledWith('user-1', 'Recuperação', reportCreatedAt);

    healthGuidanceService.buildProgressionFreezeProposal.mockClear();
    const outside = await service.validateProposals(
      'user-1',
      [{ kind: 'progression_freeze', changes: {}, reason: 'Recuperação' }],
      new Map(),
    );

    expect(outside.proposals).toEqual([]);
    expect(outside.rejections).toEqual([
      {
        session: null,
        code: 'MALFORMED',
        message: expect.stringContaining('relato de orientação') as string,
      },
    ]);
    expect(
      healthGuidanceService.buildProgressionFreezeProposal,
    ).not.toHaveBeenCalled();
  });

  it('mantém a sessão concluída de hoje alterável sem relato', async () => {
    const todayOrder = (new Date().getDay() + 6) % 7;
    sessionRepository.findOne.mockResolvedValue({
      ...buildSession({
        id: 'session-1',
        day: 'Seg',
        dayOrder: todayOrder,
        weekStart: futureWeekStart(0),
      }),
      completed: true,
    });

    const result = await service.validateProposals(
      'user-1',
      [
        {
          session: 1,
          changes: { plannedDistance: 8000 },
          reason: 'Recuperação',
        },
      ],
      new Map([[1, 'session-1']]),
    );

    expect(result.rejections).toEqual([]);
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0].changes).toEqual({ plannedDistance: 8000 });
  });
});
