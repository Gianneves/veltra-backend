import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { FindOperator } from 'typeorm';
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

  async function build(initial: StoredReport[] = []) {
    reportRepository = createReportRepository(initial);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HealthGuidanceService,
        {
          provide: getRepositoryToken(DiscomfortReport),
          useValue: reportRepository,
        },
      ],
    }).compile();

    service = module.get<HealthGuidanceService>(HealthGuidanceService);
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
});
