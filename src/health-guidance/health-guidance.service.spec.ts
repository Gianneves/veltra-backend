import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { FindOperator } from 'typeorm';
import { AiService } from 'src/ai/ai.service';
import { CoachMessage } from 'src/coach/entities/coach-message.entity';
import { RedisService } from 'src/redis/redis.service';
import { AthleteProfileService } from 'src/training-plans/athlete-profile.service';
import { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import { TrainingPlansService } from 'src/training-plans/training-plans.service';
import { DiscomfortReport } from './entities/discomfort-report.entity';
import type { ValidatedProposal } from 'src/coach/proposal-validation.service';
import type { GuidanceProposal } from './guidance-proposal';
import { decorateGuidanceProposals } from './guidance-proposal';
import { HealthGuidanceService } from './health-guidance.service';

type StoredReport = Partial<DiscomfortReport> &
  Pick<DiscomfortReport, 'id' | 'userId' | 'conversationId' | 'status'>;

function matchesWhere(
  row: StoredReport,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([key, expected]) => {
    const actual: unknown = (row as Record<string, unknown>)[key];
    if (expected instanceof FindOperator) {
      const type =
        (expected as unknown as { _type?: string })._type ??
        (expected as unknown as { type?: string }).type;
      const value: unknown = expected.value as unknown;
      if (type === 'not') return actual !== value;
      if (type === 'in')
        return (value as unknown[]).some((item) => item === actual);
      throw new Error(`FindOperator não suportado no dublê: ${type}`);
    }
    return actual === expected;
  });
}

function createReportRepository(initial: StoredReport[] = []) {
  let rows = initial.map((row) => ({ ...row }));
  let sequence = rows.length;

  const manager: {
    transaction: jest.Mock<
      Promise<unknown>,
      [(manager: unknown) => Promise<unknown>]
    >;
    getRepository: jest.Mock<unknown, [unknown]>;
  } = {
    transaction: jest.fn(
      (run: (manager: unknown) => Promise<unknown>): Promise<unknown> =>
        run(manager),
    ),
    getRepository: jest.fn((entity: unknown): unknown => {
      if (entity === DiscomfortReport) return repository;
      throw new Error('Repositório não suportado no dublê.');
    }),
  };

  const repository = {
    rows: (): StoredReport[] => rows,
    findOne: jest.fn(
      (options: {
        where: Record<string, unknown>;
        order?: { createdAt?: 'ASC' | 'DESC' };
        lock?: { mode: string };
      }) => {
        const found = rows.filter((row) => matchesWhere(row, options.where));
        found.sort(
          (a, b) =>
            (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0),
        );
        if (options.order?.createdAt === 'DESC') found.reverse();
        return Promise.resolve(found[0] ?? null);
      },
    ),
    find: jest.fn(
      (options: {
        where: Record<string, unknown>;
        order?: { createdAt?: 'ASC' | 'DESC' };
      }) => {
        const found = rows.filter((row) => matchesWhere(row, options.where));
        found.sort(
          (a, b) =>
            (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0),
        );
        if (options.order?.createdAt === 'DESC') found.reverse();
        return Promise.resolve(found);
      },
    ),
    create: jest.fn((value: Partial<DiscomfortReport>) => ({ ...value })),
    save: jest.fn((value: Partial<DiscomfortReport>) => {
      const row = {
        ...value,
        id: value.id ?? `report-${++sequence}`,
        createdAt: value.createdAt ?? new Date('2026-12-10T10:00:00Z'),
      } as StoredReport;
      const index = rows.findIndex((item) => item.id === row.id);
      if (index >= 0) rows[index] = row;
      else rows.push(row);
      return Promise.resolve(row);
    }),
    delete: jest.fn((where: Record<string, unknown>) => {
      const before = rows.length;
      rows = rows.filter((row) => !matchesWhere(row, where));
      return Promise.resolve({ affected: before - rows.length });
    }),
    manager,
  };

  return repository;
}

interface StoredMessage {
  id: string;
  conversationId: string;
  role: string;
  content: string;
  proposals?: object[] | null;
  createdAt?: Date;
}

function createMessageRepository(initial: StoredMessage[] = []) {
  const rows = initial.map((row) => ({ ...row }));
  let sequence = 0;

  return {
    rows: () => rows,
    findOne: jest.fn((options: { where: Record<string, unknown> }) => {
      const found = rows.find((row) => matchesWhere(row, options.where));
      return Promise.resolve(found ?? null);
    }),
    create: jest.fn((value: Partial<StoredMessage>) => ({ ...value })),
    save: jest.fn((value: Partial<StoredMessage>) => {
      const row: StoredMessage = {
        ...value,
        id: value.id ?? `msg-${++sequence}`,
        conversationId: value.conversationId ?? '',
        role: value.role ?? 'coach',
        content: value.content ?? '',
        createdAt: value.createdAt ?? new Date('2026-12-14T10:00:00Z'),
      };
      const index = rows.findIndex((item) => item.id === row.id);
      if (index >= 0) rows[index] = row;
      else rows.push(row);
      return Promise.resolve(row);
    }),
  };
}

interface StoredSession {
  id: string;
  planId: string;
  day: string;
  dayOrder: number;
  type: string;
  plannedDistance: number;
  plannedPace: number;
  notes?: string | null;
  completed?: boolean;
  activityId?: string | null;
  plan: { id: string; userId: string; weekStart: string };
}

function createSessionRepository(initial: StoredSession[] = []) {
  const rows = initial.map((row) => ({ ...row }));

  return {
    rows: () => rows,
    find: jest.fn(
      (options?: {
        where?: {
          plan?: { userId?: string; weekStart?: unknown };
        };
      }) => {
        const planWhere = options?.where?.plan;
        const userId = planWhere?.userId;
        const weekStart = planWhere?.weekStart;
        return Promise.resolve(
          rows.filter((row) => {
            if (userId && row.plan.userId !== userId) return false;
            if (weekStart instanceof FindOperator) {
              const type =
                (weekStart as unknown as { _type?: string })._type ??
                (weekStart as unknown as { type?: string }).type;
              if (type === 'in') {
                const values = weekStart.value as unknown[];
                return values.includes(row.plan.weekStart);
              }
            } else if (
              typeof weekStart === 'string' &&
              row.plan.weekStart !== weekStart
            ) {
              return false;
            }
            return true;
          }),
        );
      },
    ),
    findOne: jest.fn(
      (options?: { where?: { id?: string; plan?: { userId?: string } } }) => {
        const id = options?.where?.id;
        const userId = options?.where?.plan?.userId;
        const found =
          rows.find(
            (row) =>
              (!id || row.id === id) && (!userId || row.plan.userId === userId),
          ) ?? null;
        return Promise.resolve(found);
      },
    ),
  };
}

function localWeekStart(offsetWeeks: number): string {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7) + offsetWeeks * 7);
  return date.toISOString();
}

function todayOrder(): number {
  return (new Date().getDay() + 6) % 7;
}

function sessionRow(
  overrides: Partial<StoredSession> & {
    id: string;
    planId: string;
    day: string;
    dayOrder: number;
    type: string;
    userId?: string;
    weekOffset?: number;
  },
): StoredSession {
  const { userId = 'user-1', weekOffset = 1, ...session } = overrides;
  return {
    plannedDistance: overrides.type === 'rest' ? 0 : 5000,
    plannedPace: overrides.type === 'rest' ? 0 : 420,
    notes: null,
    completed: false,
    activityId: null,
    ...session,
    plan: {
      id: overrides.planId,
      userId,
      weekStart: localWeekStart(weekOffset),
    },
  };
}

const RETURN_SESSION_NOTE =
  'Sessão de retorno: corra leve para sentir como o corpo responde antes de retomar o plano.';
const FOLLOW_UP_QUESTION =
  'Como você se sentiu na sessão de retorno? A dor voltou, aumentou ou passou?';

describe('HealthGuidanceService', () => {
  let service: HealthGuidanceService;
  let reportRepository: ReturnType<typeof createReportRepository>;
  let messageRepository: ReturnType<typeof createMessageRepository>;
  let sessionRepository: ReturnType<typeof createSessionRepository>;
  let athleteProfileService: { getAge: jest.Mock };
  let aiService: { assessHealthRisk: jest.Mock };
  let trainingPlansService: {
    updateSession: jest.Mock;
    getWeekVolumeBaseline: jest.Mock;
    previewProgressionFreeze: jest.Mock;
    freezeProgression: jest.Mock;
  };
  let redisService: { setNx: jest.Mock };

  async function build(
    initial: StoredReport[] = [],
    messages: StoredMessage[] = [],
    sessions: StoredSession[] = [],
  ) {
    reportRepository = createReportRepository(initial);
    messageRepository = createMessageRepository(messages);
    reportRepository.manager.getRepository.mockImplementation(
      (entity: unknown) => {
        if (entity === DiscomfortReport) return reportRepository;
        if (entity === CoachMessage) return messageRepository;
        throw new Error('Repositório não suportado no dublê.');
      },
    );
    sessionRepository = createSessionRepository(sessions);
    athleteProfileService = {
      getAge: jest.fn().mockResolvedValue(undefined),
    };
    aiService = { assessHealthRisk: jest.fn().mockResolvedValue('self_care') };
    const freezePreview = {
      before: {
        weeks: [
          { weekStart: localWeekStart(1), plannedKm: 32000 },
          { weekStart: localWeekStart(2), plannedKm: 24000 },
        ],
      },
      changes: {
        weeks: [
          { weekStart: localWeekStart(1), plannedKm: 20000 },
          { weekStart: localWeekStart(2), plannedKm: 20000 },
        ],
      },
    };
    trainingPlansService = {
      updateSession: jest.fn().mockResolvedValue({ id: 'session-1' }),
      getWeekVolumeBaseline: jest.fn().mockResolvedValue(20000),
      previewProgressionFreeze: jest.fn().mockResolvedValue(freezePreview),
      freezeProgression: jest.fn().mockResolvedValue(freezePreview),
    };
    redisService = { setNx: jest.fn().mockResolvedValue(true) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HealthGuidanceService,
        {
          provide: getRepositoryToken(DiscomfortReport),
          useValue: reportRepository,
        },
        {
          provide: getRepositoryToken(CoachMessage),
          useValue: messageRepository,
        },
        {
          provide: getRepositoryToken(TrainingSession),
          useValue: sessionRepository,
        },
        { provide: AthleteProfileService, useValue: athleteProfileService },
        { provide: AiService, useValue: aiService },
        { provide: TrainingPlansService, useValue: trainingPlansService },
        { provide: RedisService, useValue: redisService },
      ],
    }).compile();

    service = module.get<HealthGuidanceService>(HealthGuidanceService);
  }

  function openReport(overrides: Partial<StoredReport> = {}): DiscomfortReport {
    return {
      id: 'report-1',
      userId: 'user-1',
      conversationId: 'conv-1',
      status: 'guidance',
      risk: null,
      ...overrides,
    } as DiscomfortReport;
  }

  it('cria um relato para a mensagem com sinal de saúde', async () => {
    await build();

    const report = await service.attachReport(
      'user-1',
      'conv-1',
      'Senti um desconforto no joelho durante o treino de hoje.',
    );

    expect(report).toMatchObject({
      userId: 'user-1',
      conversationId: 'conv-1',
      status: 'guidance',
      risk: null,
    });
    expect(reportRepository.save).toHaveBeenCalledTimes(1);
    expect(reportRepository.rows()).toHaveLength(1);
  });

  it('anexa a mensagem seguinte ao relato não fechado', async () => {
    await build([
      {
        id: 'report-1',
        userId: 'user-1',
        conversationId: 'conv-1',
        status: 'guidance',
        risk: null,
        createdAt: new Date('2026-12-01T10:00:00Z'),
      },
    ]);

    const report = await service.attachReport(
      'user-1',
      'conv-1',
      'Foi no fim da corrida e já passou.',
    );

    expect(report?.id).toBe('report-1');
    expect(reportRepository.save).not.toHaveBeenCalled();
    expect(reportRepository.rows()).toHaveLength(1);
  });

  it('cria outro relato depois de um relato fechado', async () => {
    await build([
      {
        id: 'report-closed',
        userId: 'user-1',
        conversationId: 'conv-1',
        status: 'closed',
        risk: 'professional',
        createdAt: new Date('2026-12-01T10:00:00Z'),
      },
    ]);

    const report = await service.attachReport(
      'user-1',
      'conv-1',
      'Voltou a doer: senti um desconforto hoje depois do treino.',
    );

    expect(report?.id).not.toBe('report-closed');
    expect(report?.status).toBe('guidance');
    expect(reportRepository.rows()).toHaveLength(2);
  });

  it('grava só metadados, sem o texto do relato', async () => {
    await build();

    await service.attachReport(
      'user-1',
      'conv-1',
      'Senti dor no peito e falta de ar.',
    );

    const saved = reportRepository.save.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(saved).toMatchObject({
      userId: 'user-1',
      conversationId: 'conv-1',
      status: 'guidance',
      risk: null,
    });
    expect(saved).not.toHaveProperty('content');
    expect(saved).not.toHaveProperty('text');
    expect(Object.values(saved)).not.toContain(
      'Senti dor no peito e falta de ar.',
    );
  });

  it('escopa o relato pelo usuário e pela conversa', async () => {
    await build([
      {
        id: 'report-1',
        userId: 'user-1',
        conversationId: 'conv-1',
        status: 'guidance',
        risk: null,
        createdAt: new Date('2026-12-01T10:00:00Z'),
      },
    ]);

    const sameOwner = await service.attachReport(
      'user-1',
      'conv-1',
      'Oi, coach.',
    );
    const otherUser = await service.attachReport(
      'user-2',
      'conv-1',
      'Senti um desconforto.',
    );
    const otherConversation = await service.attachReport(
      'user-1',
      'conv-2',
      'Senti um desconforto.',
    );

    expect(sameOwner?.id).toBe('report-1');
    expect(otherUser?.id).not.toBe('report-1');
    expect(otherUser?.userId).toBe('user-2');
    expect(otherConversation?.id).not.toBe('report-1');
    expect(otherConversation?.conversationId).toBe('conv-2');
  });

  it('apaga os relatos das conversas do usuário', async () => {
    await build([
      {
        id: 'report-1',
        userId: 'user-1',
        conversationId: 'conv-1',
        status: 'guidance',
        risk: null,
      },
      {
        id: 'report-2',
        userId: 'user-1',
        conversationId: 'conv-2',
        status: 'closed',
        risk: 'self_care',
      },
      {
        id: 'report-3',
        userId: 'user-2',
        conversationId: 'conv-3',
        status: 'guidance',
        risk: null,
      },
    ]);

    await service.deleteReportsForConversations('user-1', ['conv-1', 'conv-2']);

    expect(reportRepository.rows().map((row) => row.id)).toEqual(['report-3']);
    expect(reportRepository.delete).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1' }),
    );
  });

  it('fecha o relato de urgência com risco emergency', async () => {
    await build();
    aiService.assessHealthRisk.mockResolvedValue('emergency');

    const report = await service.classifyReport(
      'user-1',
      openReport(),
      'Senti dor no peito e falta de ar durante o treino.',
      [],
    );

    expect(report).toMatchObject({ risk: 'emergency', status: 'closed' });
    expect(service.allowsPlanProposals(report)).toBe(false);
    expect(reportRepository.save).toHaveBeenCalledTimes(1);
    expect(reportRepository.rows()[0]).toMatchObject({
      risk: 'emergency',
      status: 'closed',
    });
  });

  it('fecha o relato de avaliação com risco professional', async () => {
    await build();
    aiService.assessHealthRisk.mockResolvedValue('professional');

    const report = await service.classifyReport(
      'user-1',
      openReport(),
      'A dor no joelho persiste e está limitando o movimento.',
      [],
      {
        dia: 'Qua',
        data: '16/12/2026',
        tipo: 'easy',
        distanciaKm: 8,
        pace: '5:50/km',
      },
    );

    expect(report).toMatchObject({ risk: 'professional', status: 'closed' });
    expect(service.allowsPlanProposals(report)).toBe(false);

    const context = (aiService.assessHealthRisk.mock.calls as [[string]])[0][0];
    expect(JSON.parse(context)).toMatchObject({
      mensagem: 'A dor no joelho persiste e está limitando o movimento.',
      treinoDeReferencia: { dia: 'Qua', tipo: 'easy' },
    });
  });

  it('mantém o relato leve em guidance e permite propostas', async () => {
    await build();
    aiService.assessHealthRisk.mockResolvedValue('self_care');

    const report = await service.classifyReport(
      'user-1',
      openReport(),
      'Senti um desconforto leve no fim da corrida e já passou.',
      [],
    );

    expect(report).toMatchObject({ risk: 'self_care', status: 'guidance' });
    expect(service.allowsPlanProposals(report)).toBe(true);
    expect(service.allowsPlanProposals(null)).toBe(true);
  });

  it('usa professional quando a classificação devolve null', async () => {
    await build();
    aiService.assessHealthRisk.mockResolvedValue(null);

    const report = await service.classifyReport(
      'user-1',
      openReport(),
      'Sinto um desconforto no joelho.',
      [],
    );

    expect(report).toMatchObject({ risk: 'professional', status: 'closed' });
    expect(service.allowsPlanProposals(report)).toBe(false);
  });

  it('mantém o maior risco e fecha o relato quando o risco escala', async () => {
    await build();
    aiService.assessHealthRisk.mockResolvedValue('professional');

    const report = await service.classifyReport(
      'user-1',
      openReport({ risk: 'self_care' }),
      'A dor voltou e agora piorou.',
      [],
    );

    expect(report).toMatchObject({ risk: 'professional', status: 'closed' });
    expect(service.allowsPlanProposals(report)).toBe(false);
  });

  it('não reduz o risco quando a mensagem seguinte parece leve', async () => {
    await build();
    aiService.assessHealthRisk.mockResolvedValue('self_care');

    const report = await service.classifyReport(
      'user-1',
      openReport({ risk: 'professional', status: 'closed' }),
      'Hoje já estou melhor, foi só um susto.',
      [],
    );

    expect(report).toMatchObject({ risk: 'professional', status: 'closed' });
  });

  it('cria outro relato depois de um relato fechado pela classificação', async () => {
    await build([
      {
        id: 'report-1',
        userId: 'user-1',
        conversationId: 'conv-1',
        status: 'guidance',
        risk: null,
        createdAt: new Date('2026-12-01T10:00:00Z'),
      },
    ]);
    aiService.assessHealthRisk.mockResolvedValue('emergency');

    const closed = await service.classifyReport(
      'user-1',
      reportRepository.rows()[0] as DiscomfortReport,
      'Senti falta de ar durante o treino.',
      [],
    );
    const next = await service.attachReport(
      'user-1',
      'conv-1',
      'Voltou a doer: senti um desconforto hoje depois do treino.',
    );

    expect(closed.status).toBe('closed');
    expect(next?.id).not.toBe('report-1');
    expect(next).toMatchObject({ status: 'guidance', risk: null });
    expect(reportRepository.rows()).toHaveLength(2);
  });

  const CONVERSATION_ID = '0192b1c2-0000-7000-8000-0000000000c1';
  const OTHER_CONVERSATION_ID = '0192b1c2-0000-7000-8000-0000000000c2';
  const STRANGER_CONVERSATION_ID = '0192b1c2-0000-7000-8000-0000000000c3';
  const REPORT_ID = '0192b1c2-0000-7000-8000-0000000000a1';
  const SECOND_REPORT_ID = '0192b1c2-0000-7000-8000-0000000000a2';
  const STRANGER_REPORT_ID = '0192b1c2-0000-7000-8000-0000000000a3';
  const GENERATED_AT = new Date('2026-12-14T10:00:00Z');

  function validatedProposal(
    overrides: Partial<ValidatedProposal> = {},
  ): ValidatedProposal {
    return {
      session: 2,
      sessionId: 'session-1',
      planId: 'plan-1',
      before: {
        day: 'Qua',
        type: 'easy',
        plannedDistance: 10000,
        plannedPace: 350,
      },
      changes: { plannedDistance: 8000 },
      reason: 'Aliviar o volume da semana',
      ...overrides,
    };
  }

  function validatedFreezeProposal(
    overrides: Partial<ValidatedProposal> = {},
  ): ValidatedProposal {
    return {
      kind: 'progression_freeze',
      before: {
        weeks: [
          { weekStart: localWeekStart(1), plannedKm: 32000 },
          { weekStart: localWeekStart(2), plannedKm: 24000 },
        ],
      },
      changes: {
        weeks: [
          { weekStart: localWeekStart(1), plannedKm: 20000 },
          { weekStart: localWeekStart(2), plannedKm: 20000 },
        ],
      },
      reason: 'Recuperação',
      ...overrides,
    };
  }

  function validatedReturnProposal(
    overrides: Partial<ValidatedProposal> = {},
  ): ValidatedProposal {
    return {
      kind: 'return_session',
      sessionId: 'rest-1',
      planId: 'plan-rest',
      before: {
        day: 'Qua',
        type: 'rest',
        plannedDistance: 0,
        plannedPace: 0,
      },
      changes: {
        type: 'recovery',
        plannedDistance: 3000,
        plannedPace: 440,
        notes: RETURN_SESSION_NOTE,
      },
      reason: 'Voltar com calma',
      ...overrides,
    };
  }

  function decisionEntry(
    proposalKey: string,
    overrides: Partial<Record<string, unknown>> = {},
  ) {
    return {
      proposalKey,
      kind: 'session_change',
      decision: 'applied',
      changes: { plannedDistance: 8000 },
      reason: { proposal: 'Aliviar o volume da semana' },
      decidedAt: '2026-12-13T10:00:00.000Z',
      ...overrides,
    };
  }

  function pendingReport(overrides: StoredReport = {}): StoredReport {
    return {
      id: REPORT_ID,
      userId: 'user-1',
      conversationId: CONVERSATION_ID,
      status: 'guidance',
      risk: 'self_care',
      guidanceMessageId: 'msg-1',
      createdAt: new Date('2026-12-13T10:00:00Z'),
      ...overrides,
    };
  }

  async function buildPendingDecision(
    proposal: ValidatedProposal = validatedProposal(),
  ) {
    const decorated = decorateGuidanceProposals(
      REPORT_ID,
      [proposal],
      GENERATED_AT,
    )[0];

    await build(
      [pendingReport()],
      [
        {
          id: 'msg-1',
          conversationId: CONVERSATION_ID,
          role: 'coach',
          content: 'Proponho aliviar o volume desta semana.',
          proposals: [decorated],
        },
      ],
    );

    return decorated;
  }

  it('gera `key` estável e `reportId` para a proposta de sessão do relato', async () => {
    await build();
    const report = openReport({ risk: 'self_care' });

    const [decorated] = service.decorateProposals(
      report,
      [validatedProposal()],
      GENERATED_AT,
    ) as GuidanceProposal[];

    expect(decorated).toMatchObject({
      kind: 'session_change',
      reportId: 'report-1',
      sessionId: 'session-1',
    });
    expect(decorated.key).toMatch(/^[0-9a-f]{12}$/);

    const [again] = service.decorateProposals(
      report,
      [validatedProposal()],
      GENERATED_AT,
    ) as GuidanceProposal[];
    expect(again.key).toBe(decorated.key);

    const [nextGeneration] = service.decorateProposals(
      report,
      [validatedProposal()],
      new Date('2026-12-14T10:05:00Z'),
    ) as GuidanceProposal[];
    expect(nextGeneration.key).not.toBe(decorated.key);

    const chatWithoutReport = service.decorateProposals(
      null,
      [validatedProposal()],
      GENERATED_AT,
    );
    expect(chatWithoutReport[0]).not.toHaveProperty('key');
    expect(chatWithoutReport[0]).not.toHaveProperty('reportId');
    expect(chatWithoutReport[0]).not.toHaveProperty('kind');
  });

  it('aplica a proposta de sessão, grava `applied` e devolve a decisão', async () => {
    const decorated = await buildPendingDecision();

    const view = await service.decideProposal(
      'user-1',
      REPORT_ID,
      decorated.key,
      'applied',
    );

    expect(trainingPlansService.updateSession).toHaveBeenCalledWith(
      'plan-1',
      'session-1',
      'user-1',
      { plannedDistance: 8000 },
    );
    expect(view.decisions).toHaveLength(1);
    expect(view.decisions[0]).toMatchObject({
      proposalKey: decorated.key,
      kind: 'session_change',
      decision: 'applied',
      changes: { plannedDistance: 8000 },
      reason: { proposal: 'Aliviar o volume da semana' },
    });
    expect(view.decisions[0].decidedAt).toEqual(expect.any(String));
    expect(reportRepository.rows()[0].decisions).toHaveLength(1);
  });

  it('não grava decisão quando a edição de sessão recusa a proposta', async () => {
    const decorated = await buildPendingDecision();
    trainingPlansService.updateSession.mockRejectedValue(
      new BadRequestException({
        code: 'DAY_COLLISION',
        message:
          'O dia Qui já tem sessão neste plano. Para trocar dias, aplique as mudanças em lote (swap) ou transforme uma delas em descanso.',
      }),
    );

    await expect(
      service.decideProposal('user-1', REPORT_ID, decorated.key, 'applied'),
    ).rejects.toMatchObject({
      response: {
        code: 'DAY_COLLISION',
        message: expect.stringContaining('O dia Qui já tem sessão') as string,
      },
    });

    expect(reportRepository.save).not.toHaveBeenCalled();
    expect(reportRepository.rows()[0].decisions ?? []).toHaveLength(0);
  });

  it('não grava decisão quando a sessão saiu do plano', async () => {
    const decorated = await buildPendingDecision();
    trainingPlansService.updateSession.mockResolvedValue(null);

    await expect(
      service.decideProposal('user-1', REPORT_ID, decorated.key, 'applied'),
    ).rejects.toMatchObject({
      response: { code: 'PROPOSAL_NOT_FOUND' },
    });

    expect(reportRepository.save).not.toHaveBeenCalled();
    expect(reportRepository.rows()[0].decisions ?? []).toHaveLength(0);
  });

  it('rejeita a proposta com motivo e mantém o plano', async () => {
    const decorated = await buildPendingDecision();

    const view = await service.decideProposal(
      'user-1',
      REPORT_ID,
      decorated.key,
      'rejected',
      'Prefiro manter o volume',
    );

    expect(trainingPlansService.updateSession).not.toHaveBeenCalled();
    expect(view.decisions).toHaveLength(1);
    expect(view.decisions[0]).toMatchObject({
      proposalKey: decorated.key,
      decision: 'rejected',
      reason: {
        proposal: 'Aliviar o volume da semana',
        athlete: 'Prefiro manter o volume',
      },
    });
    expect(reportRepository.rows()[0].decisions).toHaveLength(1);

    const withoutReason = await buildPendingDecision(
      validatedProposal({ changes: { plannedPace: 360 } }),
    );
    const other = await service.decideProposal(
      'user-1',
      REPORT_ID,
      withoutReason.key,
      'rejected',
    );
    expect(other.decisions[0].decision).toBe('rejected');
    expect(other.decisions[0].reason).not.toHaveProperty('athlete');
  });

  it('mantém as decisões ao registrar uma nova mensagem de orientação', async () => {
    const entry = decisionEntry('aaaaaaaaaaaa');
    await build([pendingReport({ decisions: [entry] })]);

    const updated = await service.recordGuidanceMessage(
      reportRepository.rows()[0] as DiscomfortReport,
      'msg-2',
    );

    expect(updated.guidanceMessageId).toBe('msg-2');
    expect(updated.decisions).toEqual([entry]);

    const [listed] = await service.listReports('user-1', CONVERSATION_ID);
    expect(listed.decisions).toEqual([entry]);
  });

  it('recusa a chave já decidida com `PROPOSAL_DECIDED`', async () => {
    const decorated = await buildPendingDecision();
    reportRepository.rows()[0].decisions = [decisionEntry(decorated.key)];

    await expect(
      service.decideProposal('user-1', REPORT_ID, decorated.key, 'applied'),
    ).rejects.toMatchObject({
      response: { code: 'PROPOSAL_DECIDED' },
    });

    expect(trainingPlansService.updateSession).not.toHaveBeenCalled();
    expect(reportRepository.save).not.toHaveBeenCalled();
  });

  it('devolve `PROPOSAL_NOT_FOUND` para chave fora da mensagem vigente', async () => {
    await buildPendingDecision();

    await expect(
      service.decideProposal('user-1', REPORT_ID, 'bbbbbbbbbbbb', 'applied'),
    ).rejects.toMatchObject({
      response: { code: 'PROPOSAL_NOT_FOUND' },
    });

    expect(trainingPlansService.updateSession).not.toHaveBeenCalled();
    expect(reportRepository.save).not.toHaveBeenCalled();
  });

  it('recusa a proposta de relato cujo risco escalou', async () => {
    const decorated = await buildPendingDecision();
    reportRepository.rows()[0].risk = 'professional';
    reportRepository.rows()[0].status = 'closed';

    await expect(
      service.decideProposal('user-1', REPORT_ID, decorated.key, 'applied'),
    ).rejects.toMatchObject({
      response: {
        code: 'PROPOSAL_NOT_FOUND',
        message:
          'O relato não permite mais ajustes no plano. Nada foi alterado.',
      },
    });

    expect(trainingPlansService.updateSession).not.toHaveBeenCalled();
    expect(reportRepository.save).not.toHaveBeenCalled();
  });

  it('devolve só os relatos da conversa do atleta', async () => {
    const entry = decisionEntry('aaaaaaaaaaaa');
    await build([
      {
        id: REPORT_ID,
        userId: 'user-1',
        conversationId: CONVERSATION_ID,
        status: 'guidance',
        risk: 'self_care',
        decisions: [entry],
        createdAt: new Date('2026-12-12T10:00:00Z'),
      },
      {
        id: SECOND_REPORT_ID,
        userId: 'user-1',
        conversationId: CONVERSATION_ID,
        status: 'closed',
        risk: 'professional',
        createdAt: new Date('2026-12-13T10:00:00Z'),
      },
      {
        id: STRANGER_REPORT_ID,
        userId: 'user-1',
        conversationId: OTHER_CONVERSATION_ID,
        status: 'guidance',
        risk: 'self_care',
        createdAt: new Date('2026-12-11T10:00:00Z'),
      },
      {
        id: 'report-do-outro',
        userId: 'user-2',
        conversationId: CONVERSATION_ID,
        status: 'guidance',
        risk: 'self_care',
        createdAt: new Date('2026-12-10T10:00:00Z'),
      },
    ]);

    const list = await service.listReports('user-1', CONVERSATION_ID);

    expect(list.map((item) => item.id)).toEqual([REPORT_ID, SECOND_REPORT_ID]);
    expect(list[0].decisions).toEqual([entry]);
    expect(list[1].decisions).toEqual([]);
  });

  it('devolve lista vazia para conversa de outro atleta', async () => {
    await build([
      {
        id: STRANGER_REPORT_ID,
        userId: 'user-2',
        conversationId: STRANGER_CONVERSATION_ID,
        status: 'guidance',
        risk: 'self_care',
      },
    ]);

    await expect(
      service.listReports('user-1', STRANGER_CONVERSATION_ID),
    ).resolves.toEqual([]);
    await expect(
      service.listReports('user-1', OTHER_CONVERSATION_ID),
    ).resolves.toEqual([]);
  });

  it('devolve `404` para relato de outro atleta', async () => {
    await build(
      [
        {
          id: STRANGER_REPORT_ID,
          userId: 'user-2',
          conversationId: CONVERSATION_ID,
          status: 'guidance',
          risk: 'self_care',
          guidanceMessageId: 'msg-1',
        },
      ],
      [
        {
          id: 'msg-1',
          conversationId: CONVERSATION_ID,
          role: 'coach',
          content: 'Proposta',
          proposals: [
            decorateGuidanceProposals(
              STRANGER_REPORT_ID,
              [validatedProposal()],
              GENERATED_AT,
            )[0],
          ],
        },
      ],
    );

    const proposalKey = (
      messageRepository.rows()[0].proposals as { key: string }[]
    )[0].key;

    await expect(
      service.decideProposal(
        'user-1',
        STRANGER_REPORT_ID,
        proposalKey,
        'applied',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.decideProposal('user-1', 'nao-e-um-uuid', proposalKey, 'applied'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(trainingPlansService.updateSession).not.toHaveBeenCalled();
    expect(reportRepository.save).not.toHaveBeenCalled();
  });

  it('devolve `INVALID_CONVERSATION` para conversa ausente ou inválida', async () => {
    await build();

    for (const conversationId of [undefined, 'conv-1']) {
      await expect(
        service.listReports('user-1', conversationId),
      ).rejects.toMatchObject({
        response: { code: 'INVALID_CONVERSATION' },
      });
    }
  });

  it('escolhe o próximo descanso depois de hoje e calcula a sessão de retorno', async () => {
    await build(
      [],
      [],
      [
        sessionRow({
          id: 'rest-today',
          planId: 'plan-current',
          day: 'Hoje',
          dayOrder: todayOrder(),
          type: 'rest',
          weekOffset: 0,
        }),
        sessionRow({
          id: 'rest-wed',
          planId: 'plan-next',
          day: 'Qua',
          dayOrder: 2,
          type: 'rest',
          weekOffset: 1,
        }),
        sessionRow({
          id: 'rest-fri',
          planId: 'plan-next',
          day: 'Sex',
          dayOrder: 4,
          type: 'rest',
          weekOffset: 1,
        }),
        sessionRow({
          id: 'recovery-1',
          planId: 'plan-next',
          day: 'Ter',
          dayOrder: 1,
          type: 'recovery',
          plannedDistance: 4000,
          plannedPace: 440,
          weekOffset: 1,
        }),
        sessionRow({
          id: 'easy-1',
          planId: 'plan-next',
          day: 'Seg',
          dayOrder: 0,
          type: 'easy',
          plannedDistance: 10000,
          plannedPace: 360,
          weekOffset: 1,
        }),
      ],
    );

    const result = await service.buildReturnSessionProposal(
      'user-1',
      'Quero voltar com calma',
    );

    expect(result.rejection).toBeUndefined();
    expect(result.proposal).toMatchObject({
      kind: 'return_session',
      sessionId: 'rest-wed',
      planId: 'plan-next',
      before: {
        day: 'Qua',
        type: 'rest',
        plannedDistance: 0,
        plannedPace: 0,
      },
      changes: {
        type: 'recovery',
        plannedDistance: 3000,
        plannedPace: 440,
        notes: RETURN_SESSION_NOTE,
      },
      reason: 'Quero voltar com calma',
    });
    expect(result.proposal).not.toHaveProperty('session');
  });

  it('calcula o pace de recuperação com fallback para easy e 420', async () => {
    const scenarios: Array<{
      extra: StoredSession[];
      expectedPace: number;
    }> = [
      {
        extra: [
          sessionRow({
            id: 'easy-1',
            planId: 'plan-next',
            day: 'Seg',
            dayOrder: 0,
            type: 'easy',
            plannedPace: 360,
          }),
        ],
        expectedPace: 380,
      },
      {
        extra: [
          sessionRow({
            id: 'easy-1',
            planId: 'plan-next',
            day: 'Seg',
            dayOrder: 0,
            type: 'easy',
            plannedPace: 550,
          }),
        ],
        expectedPace: 540,
      },
      {
        extra: [
          sessionRow({
            id: 'easy-1',
            planId: 'plan-next',
            day: 'Seg',
            dayOrder: 0,
            type: 'easy',
            plannedPace: 290,
          }),
        ],
        expectedPace: 320,
      },
      {
        extra: [
          sessionRow({
            id: 'recovery-zero',
            planId: 'plan-next',
            day: 'Seg',
            dayOrder: 0,
            type: 'recovery',
            plannedPace: 0,
          }),
          sessionRow({
            id: 'easy-1',
            planId: 'plan-next',
            day: 'Ter',
            dayOrder: 1,
            type: 'easy',
            plannedPace: 360,
          }),
        ],
        expectedPace: 380,
      },
      {
        extra: [],
        expectedPace: 420,
      },
    ];

    for (const scenario of scenarios) {
      await build(
        [],
        [],
        [
          sessionRow({
            id: 'rest-next',
            planId: 'plan-next',
            day: 'Qua',
            dayOrder: 2,
            type: 'rest',
          }),
          ...scenario.extra,
        ],
      );

      const result = await service.buildReturnSessionProposal(
        'user-1',
        'Voltar leve',
      );

      expect(result.proposal?.changes.plannedPace).toBe(scenario.expectedPace);
    }
  });

  it('recusa return_session com `NO_REST_DAY` sem descanso futuro', async () => {
    await build(
      [],
      [],
      [
        sessionRow({
          id: 'rest-today',
          planId: 'plan-current',
          day: 'Hoje',
          dayOrder: todayOrder(),
          type: 'rest',
          weekOffset: 0,
        }),
        sessionRow({
          id: 'rest-later-week',
          planId: 'plan-later',
          day: 'Seg',
          dayOrder: 0,
          type: 'rest',
          weekOffset: 2,
        }),
      ],
    );

    const result = await service.buildReturnSessionProposal(
      'user-1',
      'Quero voltar com calma',
    );

    expect(result.proposal).toBeUndefined();
    expect(result.rejection).toMatchObject({
      code: 'NO_REST_DAY',
      message: expect.stringContaining('descanso') as string,
    });
    expect(trainingPlansService.updateSession).not.toHaveBeenCalled();
    expect(reportRepository.save).not.toHaveBeenCalled();
  });

  it('recusa return_session com `AGE_CAP` quando a idade não permite 3 km', async () => {
    await build(
      [],
      [],
      [
        sessionRow({
          id: 'rest-next',
          planId: 'plan-next',
          day: 'Seg',
          dayOrder: 0,
          type: 'rest',
        }),
      ],
    );
    athleteProfileService.getAge.mockResolvedValue(10);

    const result = await service.buildReturnSessionProposal(
      'user-1',
      'Quero voltar com calma',
    );

    expect(result.proposal).toBeUndefined();
    expect(result.rejection).toMatchObject({
      code: 'AGE_CAP',
      message: expect.stringContaining('3 km') as string,
    });
    expect(trainingPlansService.updateSession).not.toHaveBeenCalled();
    expect(reportRepository.save).not.toHaveBeenCalled();
    expect(athleteProfileService.getAge).toHaveBeenCalledWith('user-1');
  });

  it('aplica return_session, grava `returnSessionId` e `awaiting_return`', async () => {
    const proposal = validatedReturnProposal();
    const decorated = await buildPendingDecision(proposal);

    const view = await service.decideProposal(
      'user-1',
      REPORT_ID,
      decorated.key,
      'applied',
    );

    expect(decorated.kind).toBe('return_session');
    expect(trainingPlansService.updateSession).toHaveBeenCalledWith(
      'plan-rest',
      'rest-1',
      'user-1',
      proposal.changes,
    );
    expect(view.status).toBe('awaiting_return');
    expect(view.returnSessionId).toBe('rest-1');
    expect(view.decisions).toHaveLength(1);
    expect(view.decisions[0]).toMatchObject({
      proposalKey: decorated.key,
      kind: 'return_session',
      decision: 'applied',
      changes: proposal.changes,
      reason: { proposal: 'Voltar com calma' },
    });
    expect(reportRepository.rows()[0]).toMatchObject({
      status: 'awaiting_return',
      returnSessionId: 'rest-1',
    });
    expect(reportRepository.rows()[0].decisions).toHaveLength(1);
  });

  it('não muda status nem grava decisão quando a edição de sessão recusa', async () => {
    const decorated = await buildPendingDecision(validatedReturnProposal());
    trainingPlansService.updateSession.mockRejectedValue(
      new BadRequestException({
        code: 'AGE_POLICY',
        message: 'Distância acima do recomendado para a sua idade.',
      }),
    );

    await expect(
      service.decideProposal('user-1', REPORT_ID, decorated.key, 'applied'),
    ).rejects.toMatchObject({
      response: { code: 'AGE_POLICY' },
    });

    expect(reportRepository.save).not.toHaveBeenCalled();
    expect(reportRepository.rows()[0]).toMatchObject({ status: 'guidance' });
    expect(reportRepository.rows()[0].returnSessionId ?? null).toBeNull();
    expect(reportRepository.rows()[0].decisions ?? []).toHaveLength(0);
  });

  it('recusa aplicar return_session com relato fora de `guidance`', async () => {
    const proposal = validatedReturnProposal();
    const decorated = decorateGuidanceProposals(
      REPORT_ID,
      [proposal],
      GENERATED_AT,
    )[0];
    await build(
      [pendingReport({ status: 'awaiting_return' })],
      [
        {
          id: 'msg-1',
          conversationId: CONVERSATION_ID,
          role: 'coach',
          content: 'Proponho a sessão de retorno.',
          proposals: [decorated],
        },
      ],
    );

    await expect(
      service.decideProposal('user-1', REPORT_ID, decorated.key, 'applied'),
    ).rejects.toMatchObject({
      response: { code: 'PROPOSAL_NOT_FOUND' },
    });

    expect(trainingPlansService.updateSession).not.toHaveBeenCalled();
    expect(reportRepository.save).not.toHaveBeenCalled();
  });

  it('fecha em `closed` o relato awaiting_return sem sessão de retorno', async () => {
    await build([
      pendingReport({
        id: REPORT_ID,
        status: 'awaiting_return',
        returnSessionId: null,
      }),
      pendingReport({
        id: SECOND_REPORT_ID,
        status: 'awaiting_return',
        returnSessionId: 'missing-session',
      }),
    ]);

    const list = await service.listReports('user-1', CONVERSATION_ID);

    expect(list.map((item) => item.status)).toEqual(['closed', 'closed']);
    expect(reportRepository.rows().map((row) => row.status)).toEqual([
      'closed',
      'closed',
    ]);
    expect(messageRepository.findOne).not.toHaveBeenCalled();
  });

  it('fecha em `closed` o relato awaiting_return quando a sessão virou rest', async () => {
    await build(
      [
        pendingReport({
          id: REPORT_ID,
          status: 'awaiting_return',
          returnSessionId: 'rest-1',
        }),
        pendingReport({
          id: SECOND_REPORT_ID,
          status: 'awaiting_return',
          returnSessionId: 'recovery-1',
        }),
      ],
      [],
      [
        sessionRow({
          id: 'rest-1',
          planId: 'plan-1',
          day: 'Qua',
          dayOrder: 2,
          type: 'rest',
        }),
        sessionRow({
          id: 'recovery-1',
          planId: 'plan-1',
          day: 'Qui',
          dayOrder: 3,
          type: 'recovery',
        }),
      ],
    );

    const list = await service.listReports('user-1', CONVERSATION_ID);

    expect(list.find((item) => item.id === REPORT_ID)?.status).toBe('closed');
    expect(list.find((item) => item.id === SECOND_REPORT_ID)?.status).toBe(
      'awaiting_return',
    );
    expect(
      reportRepository.rows().find((row) => row.id === REPORT_ID)?.status,
    ).toBe('closed');
    expect(
      reportRepository.rows().find((row) => row.id === SECOND_REPORT_ID)
        ?.status,
    ).toBe('awaiting_return');
    expect(messageRepository.findOne).not.toHaveBeenCalled();
  });

  it('grava uma pergunta única na primeira leitura da conversa depois da sessão de retorno concluída', async () => {
    await build(
      [
        pendingReport({
          id: REPORT_ID,
          status: 'awaiting_return',
          returnSessionId: 'return-1',
        }),
      ],
      [],
      [
        sessionRow({
          id: 'return-1',
          planId: 'plan-1',
          day: 'Qua',
          dayOrder: 2,
          type: 'recovery',
          completed: true,
        }),
      ],
    );

    const [view] = await service.listReports('user-1', CONVERSATION_ID);

    expect(view).toMatchObject({
      id: REPORT_ID,
      status: 'awaiting_follow_up',
      question: FOLLOW_UP_QUESTION,
    });
    expect(view.followUpMessageId).toEqual(expect.any(String));
    expect(view.followUpAskedAt).toEqual(expect.any(String));
    expect(messageRepository.rows()).toHaveLength(1);
    expect(messageRepository.rows()[0]).toMatchObject({
      conversationId: CONVERSATION_ID,
      role: 'coach',
      content: FOLLOW_UP_QUESTION,
    });
    expect(messageRepository.rows()[0].proposals ?? null).toBeNull();
    expect(redisService.setNx).toHaveBeenCalledWith(
      `health-guidance:follow-up:${REPORT_ID}`,
      expect.any(String),
      60,
    );
    expect(reportRepository.rows()[0]).toMatchObject({
      status: 'awaiting_follow_up',
      followUpMessageId: messageRepository.rows()[0].id,
    });
    expect(reportRepository.rows()[0].followUpAskedAt).toBeInstanceOf(Date);
  });

  it('não duplica a pergunta na segunda leitura e mantém awaiting_follow_up', async () => {
    await build(
      [
        pendingReport({
          id: REPORT_ID,
          status: 'awaiting_return',
          returnSessionId: 'return-1',
        }),
      ],
      [],
      [
        sessionRow({
          id: 'return-1',
          planId: 'plan-1',
          day: 'Qua',
          dayOrder: 2,
          type: 'recovery',
          completed: true,
        }),
      ],
    );

    await service.listReports('user-1', CONVERSATION_ID);
    const [view] = await service.listReports('user-1', CONVERSATION_ID);

    expect(view).toMatchObject({
      status: 'awaiting_follow_up',
      question: FOLLOW_UP_QUESTION,
    });
    expect(messageRepository.rows()).toHaveLength(1);
    expect(messageRepository.save).toHaveBeenCalledTimes(1);
    expect(redisService.setNx).toHaveBeenCalledTimes(1);
  });

  it('não grava a pergunta quando a trava health-guidance:follow-up:<reportId> está ocupada', async () => {
    await build(
      [
        pendingReport({
          id: REPORT_ID,
          status: 'awaiting_return',
          returnSessionId: 'return-1',
        }),
      ],
      [],
      [
        sessionRow({
          id: 'return-1',
          planId: 'plan-1',
          day: 'Qua',
          dayOrder: 2,
          type: 'recovery',
          completed: true,
        }),
      ],
    );
    redisService.setNx.mockResolvedValue(false);

    const [view] = await service.listReports('user-1', CONVERSATION_ID);

    expect(view).toMatchObject({
      status: 'awaiting_return',
      question: null,
      followUpMessageId: null,
      followUpAskedAt: null,
    });
    expect(messageRepository.rows()).toHaveLength(0);
    expect(messageRepository.create).not.toHaveBeenCalled();
    expect(redisService.setNx).toHaveBeenCalledWith(
      `health-guidance:follow-up:${REPORT_ID}`,
      expect.any(String),
      60,
    );
  });

  it('tolera Redis fora e os campos do relato impedem a duplicidade', async () => {
    const session = sessionRow({
      id: 'return-1',
      planId: 'plan-1',
      day: 'Qua',
      dayOrder: 2,
      type: 'recovery',
      completed: true,
    });

    await build(
      [
        pendingReport({
          id: REPORT_ID,
          status: 'awaiting_return',
          returnSessionId: 'return-1',
        }),
      ],
      [],
      [session],
    );
    redisService.setNx.mockRejectedValue(new Error('redis fora'));

    await service.listReports('user-1', CONVERSATION_ID);
    const savedMessage = messageRepository.rows()[0];
    const savedReport = reportRepository.rows()[0];
    expect(savedReport.followUpMessageId).toBe(savedMessage.id);
    expect(savedReport.followUpAskedAt).toBeInstanceOf(Date);

    // Uma leitura concorrente que ainda vê o relato em awaiting_return com os
    // campos já preenchidos não grava outra pergunta.
    await build(
      [
        pendingReport({
          id: REPORT_ID,
          status: 'awaiting_return',
          returnSessionId: 'return-1',
          followUpMessageId: savedMessage.id,
          followUpAskedAt: savedReport.followUpAskedAt,
        }),
      ],
      [savedMessage],
      [session],
    );
    redisService.setNx.mockRejectedValue(new Error('redis fora'));

    await service.listReports('user-1', CONVERSATION_ID);

    expect(messageRepository.rows()).toHaveLength(1);
    expect(messageRepository.save).not.toHaveBeenCalled();
    expect(reportRepository.rows()[0].followUpMessageId).toBe(savedMessage.id);
    expect(reportRepository.rows()[0].followUpAskedAt).toEqual(
      savedReport.followUpAskedAt,
    );
  });

  it('promove awaiting_return ao ler GET /health-guidance/reports/active', async () => {
    await build(
      [
        pendingReport({
          id: REPORT_ID,
          status: 'awaiting_return',
          returnSessionId: 'return-1',
        }),
      ],
      [],
      [
        sessionRow({
          id: 'return-1',
          planId: 'plan-1',
          day: 'Qua',
          dayOrder: 2,
          type: 'recovery',
          completed: true,
        }),
      ],
    );

    const view = await service.getActiveReport('user-1');

    expect(view).toMatchObject({
      id: REPORT_ID,
      status: 'awaiting_follow_up',
      question: FOLLOW_UP_QUESTION,
    });
    expect(view?.followUpMessageId).toEqual(expect.any(String));
    expect(messageRepository.rows()).toHaveLength(1);
    expect(reportRepository.create).not.toHaveBeenCalled();
  });

  it('mantém awaiting_return quando a sessão de retorno ainda não foi concluída', async () => {
    await build(
      [
        pendingReport({
          id: REPORT_ID,
          status: 'awaiting_return',
          returnSessionId: 'return-1',
        }),
      ],
      [],
      [
        sessionRow({
          id: 'return-1',
          planId: 'plan-1',
          day: 'Qua',
          dayOrder: 2,
          type: 'recovery',
          completed: false,
        }),
      ],
    );

    const [view] = await service.listReports('user-1', CONVERSATION_ID);
    const active = await service.getActiveReport('user-1');

    expect(view).toMatchObject({
      status: 'awaiting_return',
      question: null,
      followUpMessageId: null,
      followUpAskedAt: null,
    });
    expect(active).toMatchObject({
      status: 'awaiting_return',
      question: null,
      followUpMessageId: null,
    });
    expect(messageRepository.rows()).toHaveLength(0);
    expect(redisService.setNx).not.toHaveBeenCalled();
  });

  it('devolve o relato não fechado mais recente ou null em GET /health-guidance/reports/active sem criar relato', async () => {
    await build();

    await expect(service.getActiveReport('user-1')).resolves.toBeNull();
    expect(reportRepository.create).not.toHaveBeenCalled();
    expect(reportRepository.rows()).toHaveLength(0);

    await build([
      {
        id: SECOND_REPORT_ID,
        userId: 'user-1',
        conversationId: CONVERSATION_ID,
        status: 'closed',
        risk: 'self_care',
        createdAt: new Date('2026-12-13T10:00:00Z'),
      },
      {
        id: REPORT_ID,
        userId: 'user-1',
        conversationId: CONVERSATION_ID,
        status: 'guidance',
        risk: 'self_care',
        createdAt: new Date('2026-12-12T10:00:00Z'),
      },
      {
        id: STRANGER_REPORT_ID,
        userId: 'user-2',
        conversationId: OTHER_CONVERSATION_ID,
        status: 'guidance',
        risk: 'self_care',
        createdAt: new Date('2026-12-14T10:00:00Z'),
      },
    ]);

    const view = await service.getActiveReport('user-1');

    expect(view).toMatchObject({
      id: REPORT_ID,
      status: 'guidance',
      question: null,
    });
    expect(reportRepository.create).not.toHaveBeenCalled();
  });

  it('promove awaiting_return antigo mesmo com relato em guidance mais recente na leitura do plano', async () => {
    await build(
      [
        pendingReport({
          id: SECOND_REPORT_ID,
          status: 'guidance',
          risk: 'self_care',
          createdAt: new Date('2026-12-14T10:00:00Z'),
        }),
        pendingReport({
          id: REPORT_ID,
          status: 'awaiting_return',
          returnSessionId: 'return-1',
          createdAt: new Date('2026-12-13T10:00:00Z'),
        }),
      ],
      [],
      [
        sessionRow({
          id: 'return-1',
          planId: 'plan-1',
          day: 'Qua',
          dayOrder: 2,
          type: 'recovery',
          completed: true,
        }),
      ],
    );

    const view = await service.getActiveReport('user-1');

    expect(view).toMatchObject({
      id: SECOND_REPORT_ID,
      status: 'guidance',
      question: null,
    });
    expect(
      reportRepository.rows().find((row) => row.id === REPORT_ID)?.status,
    ).toBe('awaiting_follow_up');
    expect(messageRepository.rows()).toHaveLength(1);
    expect(messageRepository.rows()[0].content).toBe(FOLLOW_UP_QUESTION);
  });

  it('fecha o relato awaiting_follow_up, grava followUpAnsweredAt e recalcula o risco na resposta', async () => {
    await build([
      pendingReport({
        status: 'awaiting_follow_up',
        risk: null,
        followUpMessageId: 'msg-follow-up',
        followUpAskedAt: new Date('2026-12-14T09:00:00Z'),
      }),
    ]);
    aiService.assessHealthRisk.mockResolvedValue('self_care');

    const report = await service.classifyReport(
      'user-1',
      reportRepository.rows()[0] as DiscomfortReport,
      'A dor passou e me senti bem na sessão de retorno.',
      [],
    );

    expect(report).toMatchObject({ status: 'closed', risk: 'self_care' });
    expect(report.followUpAnsweredAt).toBeInstanceOf(Date);
    expect(service.allowsPlanProposals(report)).toBe(true);
    expect(reportRepository.save).toHaveBeenCalledTimes(1);
  });

  it('mantém o maior risco observado ao responder o follow-up', async () => {
    await build([
      pendingReport({
        status: 'awaiting_follow_up',
        risk: 'professional',
        followUpMessageId: 'msg-follow-up',
        followUpAskedAt: new Date('2026-12-14T09:00:00Z'),
      }),
    ]);
    aiService.assessHealthRisk.mockResolvedValue('self_care');

    const report = await service.classifyReport(
      'user-1',
      reportRepository.rows()[0] as DiscomfortReport,
      'Hoje já estou melhor, foi só um susto.',
      [],
    );

    expect(report).toMatchObject({
      status: 'closed',
      risk: 'professional',
    });
    expect(report.followUpAnsweredAt).toBeInstanceOf(Date);
    expect(service.allowsPlanProposals(report)).toBe(false);
  });

  it('eleva o risco para emergency na resposta ao follow-up e fecha o relato', async () => {
    await build([
      pendingReport({
        status: 'awaiting_follow_up',
        risk: 'self_care',
        followUpMessageId: 'msg-follow-up',
        followUpAskedAt: new Date('2026-12-14T09:00:00Z'),
      }),
    ]);
    aiService.assessHealthRisk.mockResolvedValue('emergency');

    const report = await service.classifyReport(
      'user-1',
      reportRepository.rows()[0] as DiscomfortReport,
      'Senti dor no peito e falta de ar depois da sessão de retorno.',
      [],
    );

    expect(report).toMatchObject({ status: 'closed', risk: 'emergency' });
    expect(report.followUpAnsweredAt).toBeInstanceOf(Date);
    expect(service.allowsPlanProposals(report)).toBe(false);
  });

  it('não repete a pergunta enquanto o relato está awaiting_follow_up', async () => {
    await build(
      [
        pendingReport({
          status: 'awaiting_follow_up',
          risk: 'self_care',
          returnSessionId: 'return-1',
          followUpMessageId: 'msg-1',
          followUpAskedAt: new Date('2026-12-14T09:00:00Z'),
        }),
      ],
      [
        {
          id: 'msg-1',
          conversationId: CONVERSATION_ID,
          role: 'coach',
          content: FOLLOW_UP_QUESTION,
          proposals: null,
        },
      ],
      [
        sessionRow({
          id: 'return-1',
          planId: 'plan-1',
          day: 'Qua',
          dayOrder: 2,
          type: 'recovery',
          completed: true,
        }),
      ],
    );

    const [first] = await service.listReports('user-1', CONVERSATION_ID);
    const active = await service.getActiveReport('user-1');
    const [second] = await service.listReports('user-1', CONVERSATION_ID);

    expect(first).toMatchObject({
      status: 'awaiting_follow_up',
      question: FOLLOW_UP_QUESTION,
    });
    expect(active).toMatchObject({
      status: 'awaiting_follow_up',
      question: FOLLOW_UP_QUESTION,
    });
    expect(second).toMatchObject({
      status: 'awaiting_follow_up',
      question: FOLLOW_UP_QUESTION,
    });
    expect(messageRepository.rows()).toHaveLength(1);
    expect(messageRepository.save).not.toHaveBeenCalled();
    expect(redisService.setNx).not.toHaveBeenCalled();
  });

  it('não altera o plano ao reler o relato sem resposta', async () => {
    await build(
      [
        pendingReport({
          status: 'awaiting_follow_up',
          risk: 'self_care',
          returnSessionId: 'return-1',
          followUpMessageId: 'msg-1',
          followUpAskedAt: new Date('2026-12-14T09:00:00Z'),
        }),
      ],
      [
        {
          id: 'msg-1',
          conversationId: CONVERSATION_ID,
          role: 'coach',
          content: FOLLOW_UP_QUESTION,
          proposals: null,
        },
      ],
      [
        sessionRow({
          id: 'return-1',
          planId: 'plan-1',
          day: 'Qua',
          dayOrder: 2,
          type: 'recovery',
          completed: true,
        }),
      ],
    );

    await service.listReports('user-1', CONVERSATION_ID);
    await service.getActiveReport('user-1');

    expect(trainingPlansService.updateSession).not.toHaveBeenCalled();
    expect(sessionRepository.findOne).not.toHaveBeenCalled();
    expect(messageRepository.rows()).toHaveLength(1);
  });

  it('monta a proposta progression_freeze com as duas semanas seguintes e os volumes antes/depois', async () => {
    await build();
    const preview = {
      before: {
        weeks: [
          { weekStart: localWeekStart(1), plannedKm: 32000 },
          { weekStart: localWeekStart(2), plannedKm: 25000 },
        ],
      },
      changes: {
        weeks: [
          { weekStart: localWeekStart(1), plannedKm: 20000 },
          { weekStart: localWeekStart(2), plannedKm: 20000 },
        ],
      },
    };
    trainingPlansService.previewProgressionFreeze.mockResolvedValueOnce(
      preview,
    );
    const reportCreatedAt = new Date(2026, 11, 13, 10, 0, 0);
    const expectedWeekStart = new Date(2026, 11, 7, 0, 0, 0, 0);

    const result = await service.buildProgressionFreezeProposal(
      'user-1',
      'Recuperação',
      reportCreatedAt,
    );

    expect(trainingPlansService.getWeekVolumeBaseline).toHaveBeenCalledWith(
      'user-1',
      expectedWeekStart.toISOString(),
    );
    expect(trainingPlansService.previewProgressionFreeze).toHaveBeenCalledWith(
      'user-1',
      20000,
      2,
    );
    expect(result.rejection).toBeUndefined();
    expect(result.proposal).toEqual({
      kind: 'progression_freeze',
      before: preview.before,
      changes: preview.changes,
      reason: 'Recuperação',
    });
    expect(result.proposal).not.toHaveProperty('session');
    expect(result.proposal).not.toHaveProperty('sessionId');
    expect(result.proposal).not.toHaveProperty('planId');
  });

  it('recusa progression_freeze com `NO_FUTURE_WEEK` quando não há semanas seguintes', async () => {
    await build();
    trainingPlansService.previewProgressionFreeze.mockResolvedValueOnce(null);

    const result = await service.buildProgressionFreezeProposal(
      'user-1',
      'Recuperação',
    );

    expect(result.proposal).toBeUndefined();
    expect(result.rejection).toMatchObject({
      code: 'NO_FUTURE_WEEK',
      message: expect.stringContaining('semana') as string,
    });
  });

  it('devolve em `changes.weeks` o volume final da prévia quando os pisos limitam o corte', async () => {
    await build();
    const preview = {
      before: {
        weeks: [
          { weekStart: localWeekStart(1), plannedKm: 28000 },
          { weekStart: localWeekStart(2), plannedKm: 24000 },
        ],
      },
      changes: {
        weeks: [
          { weekStart: localWeekStart(1), plannedKm: 17400 },
          { weekStart: localWeekStart(2), plannedKm: 20000 },
        ],
      },
    };
    trainingPlansService.previewProgressionFreeze.mockResolvedValueOnce(
      preview,
    );

    const result = await service.buildProgressionFreezeProposal(
      'user-1',
      'Recuperação',
    );

    expect(result.proposal?.changes).toEqual({
      weeks: [
        { weekStart: localWeekStart(1), plannedKm: 17400 },
        { weekStart: localWeekStart(2), plannedKm: 20000 },
      ],
    });
    expect(result.proposal?.changes).not.toEqual(result.proposal?.before);
  });

  it('aplica progression_freeze, chama freezeProgression e grava `applied` com o retrato das semanas', async () => {
    const freezeResult = {
      before: {
        weeks: [
          { weekStart: localWeekStart(1), plannedKm: 30000 },
          { weekStart: localWeekStart(2), plannedKm: 24000 },
        ],
      },
      changes: {
        weeks: [
          { weekStart: localWeekStart(1), plannedKm: 17400 },
          { weekStart: localWeekStart(2), plannedKm: 20000 },
        ],
      },
    };
    const proposal = validatedFreezeProposal();
    const decorated = await buildPendingDecision(proposal);
    trainingPlansService.freezeProgression.mockResolvedValueOnce(freezeResult);

    const view = await service.decideProposal(
      'user-1',
      REPORT_ID,
      decorated.key,
      'applied',
    );

    expect(trainingPlansService.updateSession).not.toHaveBeenCalled();
    expect(trainingPlansService.getWeekVolumeBaseline).toHaveBeenCalledWith(
      'user-1',
      expect.any(String),
    );
    expect(trainingPlansService.freezeProgression).toHaveBeenCalledWith(
      'user-1',
      20000,
      2,
      proposal.reason,
    );
    expect(view.status).toBe('guidance');
    expect(view.decisions).toHaveLength(1);
    expect(view.decisions[0]).toMatchObject({
      proposalKey: decorated.key,
      kind: 'progression_freeze',
      decision: 'applied',
      changes: freezeResult.changes,
      reason: { proposal: proposal.reason },
    });
    expect(reportRepository.rows()[0].decisions).toHaveLength(1);
    expect(reportRepository.rows()[0].status).toBe('guidance');
  });

  it('não grava decisão quando freezeProgression recusa', async () => {
    const proposal = validatedFreezeProposal();
    const decorated = await buildPendingDecision(proposal);
    trainingPlansService.freezeProgression.mockRejectedValueOnce(
      new BadRequestException({
        code: 'NO_FUTURE_WEEK',
        message: 'Não há semanas seguintes para congelar.',
      }),
    );

    await expect(
      service.decideProposal('user-1', REPORT_ID, decorated.key, 'applied'),
    ).rejects.toMatchObject({
      response: {
        code: 'NO_FUTURE_WEEK',
        message: 'Não há semanas seguintes para congelar.',
      },
    });

    expect(reportRepository.save).not.toHaveBeenCalled();
    expect(reportRepository.rows()[0].decisions ?? []).toHaveLength(0);
    expect(reportRepository.rows()[0].status).toBe('guidance');
  });

  it('recusa aplicar progression_freeze com relato fora de `guidance`', async () => {
    const proposal = validatedFreezeProposal();
    const decorated = decorateGuidanceProposals(
      REPORT_ID,
      [proposal],
      GENERATED_AT,
    )[0];
    await build(
      [pendingReport({ status: 'awaiting_return' })],
      [
        {
          id: 'msg-1',
          conversationId: CONVERSATION_ID,
          role: 'coach',
          content: 'Proponho congelar a progressão.',
          proposals: [decorated],
        },
      ],
    );

    await expect(
      service.decideProposal('user-1', REPORT_ID, decorated.key, 'applied'),
    ).rejects.toMatchObject({
      response: { code: 'PROPOSAL_NOT_FOUND' },
    });

    expect(trainingPlansService.freezeProgression).not.toHaveBeenCalled();
    expect(reportRepository.save).not.toHaveBeenCalled();
    expect(reportRepository.rows()[0].decisions ?? []).toHaveLength(0);
  });

  it('recusa progression_freeze com `NO_FUTURE_WEEK` na prévia e na aplicação sem gravar decisão', async () => {
    await build();
    trainingPlansService.getWeekVolumeBaseline.mockResolvedValueOnce(null);

    const noBasePreview = await service.buildProgressionFreezeProposal(
      'user-1',
      'Recuperação',
    );
    expect(noBasePreview.proposal).toBeUndefined();
    expect(noBasePreview.rejection?.code).toBe('NO_FUTURE_WEEK');

    trainingPlansService.getWeekVolumeBaseline.mockResolvedValueOnce(0);
    const zeroPreview = await service.buildProgressionFreezeProposal(
      'user-1',
      'Recuperação',
    );
    expect(zeroPreview.proposal).toBeUndefined();
    expect(zeroPreview.rejection?.code).toBe('NO_FUTURE_WEEK');
    expect(
      trainingPlansService.previewProgressionFreeze,
    ).not.toHaveBeenCalled();

    const proposal = validatedFreezeProposal();
    const decorated = await buildPendingDecision(proposal);
    trainingPlansService.getWeekVolumeBaseline.mockResolvedValueOnce(null);

    await expect(
      service.decideProposal('user-1', REPORT_ID, decorated.key, 'applied'),
    ).rejects.toMatchObject({
      response: { code: 'NO_FUTURE_WEEK' },
    });

    expect(trainingPlansService.freezeProgression).not.toHaveBeenCalled();
    expect(reportRepository.save).not.toHaveBeenCalled();
    expect(reportRepository.rows()[0].decisions ?? []).toHaveLength(0);
  });
});
