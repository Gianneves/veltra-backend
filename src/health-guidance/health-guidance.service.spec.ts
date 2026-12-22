import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { FindOperator } from 'typeorm';
import { AiService } from 'src/ai/ai.service';
import { DiscomfortReport } from './entities/discomfort-report.entity';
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

  return {
    rows: () => rows,
    findOne: jest.fn(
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
        return Promise.resolve(found[0] ?? null);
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
  };
}

describe('HealthGuidanceService', () => {
  let service: HealthGuidanceService;
  let reportRepository: ReturnType<typeof createReportRepository>;
  let aiService: { assessHealthRisk: jest.Mock };

  async function build(initial: StoredReport[] = []) {
    reportRepository = createReportRepository(initial);
    aiService = { assessHealthRisk: jest.fn().mockResolvedValue('self_care') };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HealthGuidanceService,
        {
          provide: getRepositoryToken(DiscomfortReport),
          useValue: reportRepository,
        },
        { provide: AiService, useValue: aiService },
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
});
