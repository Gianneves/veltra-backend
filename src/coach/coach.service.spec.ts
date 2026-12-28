import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Activity } from 'src/activities/entities/activity.entity';
import { AiProviderStateService } from 'src/ai/ai-provider-state.service';
import { AiService } from 'src/ai/ai.service';
import { CRITICAL_EVIDENCE_RULES } from 'src/ai/evidence-rules';
import { BodyMeasurementsService } from 'src/body-measurements/body-measurements.service';
import {
  BODY_MEASUREMENTS_RULES,
  type BodyMeasurementsSnapshot,
} from 'src/body-measurements/body-measurements-context';
import { Goal } from 'src/goals/entities/goal.entity';
import { HealthAlertsService } from 'src/health/health-alerts.service';
import { HealthGuidanceService } from 'src/health-guidance/health-guidance.service';
import { RedisService } from 'src/redis/redis.service';
import { StrengthWorkoutsService } from 'src/strength-workouts/strength-workouts.service';
import { AthleteProfileService } from 'src/training-plans/athlete-profile.service';
import { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import { CoachService } from './coach.service';
import { CoachConversation } from './entities/coach-conversation.entity';
import { CoachMessage } from './entities/coach-message.entity';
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
  type: string;
  plannedDistance?: number;
  plannedPace?: number;
  planId?: string;
}) {
  return {
    id: overrides.id,
    planId: overrides.planId ?? 'plan-2',
    day: overrides.day,
    dayOrder: overrides.dayOrder,
    type: overrides.type,
    plannedDistance: overrides.plannedDistance ?? 0,
    plannedPace: overrides.plannedPace ?? 0,
    completed: false,
    actualDistance: null,
    actualPace: null,
  };
}

function systemPromptFrom(mock: jest.Mock): string {
  const [firstCall] = mock.mock.calls as [[string, ...unknown[]]];
  return firstCall[0];
}

function healthReport(overrides: Record<string, unknown> = {}) {
  return {
    id: 'report-1',
    userId: 'user-1',
    conversationId: 'conv-1',
    status: 'guidance',
    risk: null,
    ...overrides,
  };
}

function fakeRedis() {
  const values = new Map<string, string>();
  return {
    values,
    get: jest.fn((key: string) => Promise.resolve(values.get(key) ?? null)),
    set: jest.fn((key: string, value: string) => {
      values.set(key, value);
      return Promise.resolve();
    }),
    setNx: jest.fn((key: string, value: string) => {
      if (values.has(key)) return Promise.resolve(false);
      values.set(key, value);
      return Promise.resolve(true);
    }),
    del: jest.fn((key: string) => {
      values.delete(key);
      return Promise.resolve();
    }),
  };
}

const PROVIDER_NOTICE =
  '_Tive uma instabilidade no coach agora. As respostas podem variar um pouco até o serviço voltar ao normal; seu plano e suas corridas não mudam._';

describe('CoachService', () => {
  let service: CoachService;
  let conversationRepository: {
    findOne: jest.Mock;
    find: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
  };
  let messageRepository: {
    find: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    delete: jest.Mock;
  };
  let goalRepository: { findOne: jest.Mock };
  let planRepository: { find: jest.Mock; findOne: jest.Mock };
  let sessionRepository: { find: jest.Mock; findOne: jest.Mock };
  let activityRepository: { find: jest.Mock };
  let athleteProfileService: { build: jest.Mock; getAge: jest.Mock };
  let aiService: { generateCoachReplyStream: jest.Mock };
  let healthAlertsService: { getAlerts: jest.Mock };
  let bodyMeasurementsService: { getSnapshot: jest.Mock };
  let healthGuidanceService: {
    attachReport: jest.Mock;
    classifyReport: jest.Mock;
    allowsPlanProposals: jest.Mock;
    deleteReportsForConversations: jest.Mock;
  };
  let redis: ReturnType<typeof fakeRedis>;
  let strengthWorkoutsService: { findForCoach: jest.Mock };

  beforeEach(async () => {
    conversationRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: 'conv-1',
        userId: 'user-1',
        title: 'Nova conversa',
      }),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((value: object) => ({ ...value })),
      save: jest.fn((value: Record<string, unknown>) =>
        Promise.resolve({
          ...value,
          id: (value.id as string | undefined) ?? 'conv-1',
        }),
      ),
      update: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    messageRepository = {
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((value: object) => ({ ...value })),
      save: jest.fn((value: Record<string, unknown>) =>
        Promise.resolve({
          ...value,
          id: (value.id as string | undefined) ?? 'msg-1',
          createdAt: new Date('2026-05-01T10:00:00Z'),
        }),
      ),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    const upcomingSession = {
      id: 'session-1',
      planId: 'plan-1',
      day: 'Qua',
      dayOrder: 2,
      plannedDistance: 10000,
      plannedPace: 350,
      actualDistance: null,
      actualPace: null,
    };

    goalRepository = { findOne: jest.fn().mockResolvedValue(null) };
    planRepository = {
      find: jest
        .fn()
        .mockResolvedValue([
          { weekStart: futureWeekStart(7), sessions: [upcomingSession] },
        ]),
      findOne: jest.fn().mockResolvedValue(null),
    };
    sessionRepository = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue({
        ...upcomingSession,
        plan: { id: 'plan-1', userId: 'user-1', weekStart: futureWeekStart(7) },
      }),
    };
    activityRepository = { find: jest.fn().mockResolvedValue([]) };
    athleteProfileService = {
      build: jest.fn().mockResolvedValue({ hasData: false }),
      getAge: jest.fn().mockResolvedValue(undefined),
    };
    healthAlertsService = { getAlerts: jest.fn().mockResolvedValue([]) };
    bodyMeasurementsService = {
      getSnapshot: jest.fn().mockResolvedValue(null),
    };
    healthGuidanceService = {
      attachReport: jest.fn().mockResolvedValue(null),
      classifyReport: jest.fn(
        (_userId: string, report: Record<string, unknown>) =>
          Promise.resolve(report),
      ),
      allowsPlanProposals: jest.fn(
        (report: { risk?: string | null } | null) =>
          !report || report.risk === 'self_care',
      ),
      deleteReportsForConversations: jest.fn().mockResolvedValue(undefined),
    };
    redis = fakeRedis();
    strengthWorkoutsService = {
      findForCoach: jest.fn().mockResolvedValue([]),
    };
    aiService = {
      generateCoachReplyStream: jest
        .fn()
        .mockImplementation(
          (
            _system: string,
            _history: unknown,
            _message: string,
            onToken: (token: string) => void,
          ) => {
            onToken('Olá');
            return Promise.resolve({ text: 'Olá', proposal: null });
          },
        ),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CoachService,
        AiProviderStateService,
        ProposalValidationService,
        { provide: RedisService, useValue: redis },
        {
          provide: getRepositoryToken(CoachConversation),
          useValue: conversationRepository,
        },
        {
          provide: getRepositoryToken(CoachMessage),
          useValue: messageRepository,
        },
        { provide: getRepositoryToken(Goal), useValue: goalRepository },
        { provide: getRepositoryToken(TrainingPlan), useValue: planRepository },
        {
          provide: getRepositoryToken(TrainingSession),
          useValue: sessionRepository,
        },
        { provide: getRepositoryToken(Activity), useValue: activityRepository },
        { provide: AthleteProfileService, useValue: athleteProfileService },
        { provide: AiService, useValue: aiService },
        { provide: HealthAlertsService, useValue: healthAlertsService },
        { provide: BodyMeasurementsService, useValue: bodyMeasurementsService },
        {
          provide: StrengthWorkoutsService,
          useValue: strengthWorkoutsService,
        },
        {
          provide: HealthGuidanceService,
          useValue: healthGuidanceService,
        },
      ],
    }).compile();

    service = module.get<CoachService>(CoachService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('streams tokens and persists both messages', async () => {
    const onToken = jest.fn();

    const result = await service.streamMessage(
      'user-1',
      'Como foi meu treino?',
      'conv-1',
      onToken,
    );

    expect(onToken).toHaveBeenCalledWith('Olá');
    expect(result.conversationId).toBe('conv-1');
    expect(result.message.content).toBe('Olá');
    expect(messageRepository.save).toHaveBeenCalledTimes(2);
    expect(conversationRepository.update).toHaveBeenCalledTimes(1);
    const updateArgs = conversationRepository.update.mock.calls[0] as [
      string,
      { updatedAt: Date },
    ];
    expect(updateArgs[0]).toBe('conv-1');
    expect(updateArgs[1].updatedAt).toBeInstanceOf(Date);
  });

  it('inclui o resumo rico das corridas recentes no contexto do chat', async () => {
    const recentDate = new Date();
    recentDate.setDate(recentDate.getDate() - 1);
    activityRepository.find.mockResolvedValue([
      {
        id: 'activity-rich',
        name: 'Corrida com dados',
        type: 'Run',
        sport_type: 'Run',
        distance: 10000,
        moving_time: 3300,
        average_heartrate: 152,
        max_heartrate: 176,
        total_elevation_gain: 85,
        average_cadence: 178,
        suffer_score: 142,
        start_date_local: recentDate,
        start_date: recentDate,
        laps: [{ distance: 5000, moving_time: 1650, elapsed_time: 1650 }],
      },
    ]);

    await service.streamMessage('user-1', 'Como foi?', 'conv-1', jest.fn());

    const prompt = systemPromptFrom(aiService.generateCoachReplyStream);
    const marker = 'Resumo rico de corridas recentes (JSON):\n';
    const index = prompt.indexOf(marker);
    expect(index).toBeGreaterThanOrEqual(0);
    const block = JSON.parse(
      prompt.slice(index + marker.length).split('\n')[0],
    ) as {
      corridas: Array<Record<string, unknown>>;
      melhoresTemposRecentes: unknown[];
    };
    expect(block.corridas[0]).toMatchObject({
      nome: 'Corrida com dados',
      fcMedia: 152,
      esforcoRelativo: 142,
    });
    expect(block.corridas[0].voltas).toMatchObject({ quantidade: 1 });
    expect(Array.isArray(block.melhoresTemposRecentes)).toBe(true);
    const [query] = activityRepository.find.mock.calls[0] as [
      { where: { user: { id: string } }; take: number },
    ];
    expect(query.where.user).toEqual({ id: 'user-1' });
    expect(query.take).toBe(10);
  });

  it('inclui as regras críticas no prompt do chat', async () => {
    await service.streamMessage('user-1', 'Como estou?', 'conv-1', jest.fn());

    const prompt = systemPromptFrom(aiService.generateCoachReplyStream);
    expect(prompt).toContain(CRITICAL_EVIDENCE_RULES);
  });

  it('inclui os Treinos de força da janela recente no contexto do chat', async () => {
    strengthWorkoutsService.findForCoach.mockResolvedValue([
      {
        id: 'workout-1',
        userId: 'user-1',
        date: '2026-12-01',
        name: 'Upper 1',
        completed: true,
        exercises: [
          {
            id: 'ex-2',
            workoutId: 'workout-1',
            position: 1,
            name: 'Remada',
            sets: 4,
            reps: 8,
            loadKg: 30,
          },
          {
            id: 'ex-1',
            workoutId: 'workout-1',
            position: 0,
            name: 'Supino',
            sets: 3,
            reps: 10,
            loadKg: 40,
          },
        ],
      },
      {
        id: 'workout-2',
        userId: 'user-1',
        date: '2026-12-05',
        name: 'Lower',
        completed: false,
        exercises: [
          {
            id: 'ex-3',
            workoutId: 'workout-2',
            position: 0,
            name: 'Agachamento',
            sets: 4,
            reps: 6,
            loadKg: 60,
          },
        ],
      },
    ]);

    await service.streamMessage(
      'user-1',
      'Como estão meus treinos?',
      'conv-1',
      jest.fn(),
    );

    expect(strengthWorkoutsService.findForCoach).toHaveBeenCalledTimes(1);
    const [userId, calledNow] = strengthWorkoutsService.findForCoach.mock
      .calls[0] as [string, Date];
    expect(userId).toBe('user-1');
    expect(calledNow).toBeInstanceOf(Date);
    const today = new Date();
    expect(calledNow.getFullYear()).toBe(today.getFullYear());
    expect(calledNow.getMonth()).toBe(today.getMonth());
    expect(calledNow.getDate()).toBe(today.getDate());

    const prompt = systemPromptFrom(aiService.generateCoachReplyStream);
    expect(prompt).toContain('Treinos de força do atleta:');
    expect(prompt).toContain(
      '- 2026-12-01 · Upper 1 · concluído · Supino: 3x10, 40 kg; Remada: 4x8, 30 kg',
    );
    expect(prompt).toContain(
      '- 2026-12-05 · Lower · planejado · Agachamento: 4x6, 60 kg',
    );
    expect(prompt.indexOf('2026-12-01')).toBeLessThan(
      prompt.indexOf('2026-12-05'),
    );
    expect(prompt).not.toContain('outro atleta');
  });

  it('omite a seção de Treinos de força quando não há treinos', async () => {
    await service.streamMessage('user-1', 'Como estou?', 'conv-1', jest.fn());

    const prompt = systemPromptFrom(aiService.generateCoachReplyStream);
    expect(prompt).not.toContain('Treinos de força do atleta:');
  });

  it('prompt do chat comenta Treinos de força em texto e proíbe criar, alterar ou propor', async () => {
    await service.streamMessage('user-1', 'Como estou?', 'conv-1', jest.fn());

    const prompt = systemPromptFrom(aiService.generateCoachReplyStream);
    expect(prompt).toMatch(/Treinos de força[\s\S]{0,160}em texto/i);
    expect(prompt).toMatch(
      /nunca[\s\S]{0,60}(cria|crie|criar|altera|altere|alterar|propõe|proponha|propor)[\s\S]{0,40}Treino de força/i,
    );
    expect(prompt).toMatch(/Propostas[\s\S]{0,100}Sessões de corrida/i);
  });

  it('inclui o bloco de Medidas corporais e a regra no contexto do chat e no streaming sem chamada nova de IA', async () => {
    const snapshot: BodyMeasurementsSnapshot = {
      current: {
        weightKg: { value: 72.5, date: '2026-12-01' },
        heightCm: null,
        waistCm: { value: 80, date: '2026-12-01' },
        hipCm: null,
        armCm: null,
        thighCm: null,
      },
      history: [
        {
          date: '2026-12-01',
          weightKg: 72.5,
          heightCm: null,
          waistCm: 80,
          hipCm: null,
          armCm: null,
          thighCm: null,
        },
      ],
    };
    bodyMeasurementsService.getSnapshot.mockResolvedValue(snapshot);

    const chat = await service.sendMessage(
      'user-1',
      'Como estão minhas medidas?',
      'conv-1',
    );
    const chatPrompt = systemPromptFrom(aiService.generateCoachReplyStream);
    await service.streamMessage(
      'user-1',
      'E o histórico?',
      'conv-1',
      jest.fn(),
    );
    const streamPrompt = (
      aiService.generateCoachReplyStream.mock.calls[1] as [string]
    )[0];

    const marker = 'Medidas corporais (JSON):\n';
    const blockFrom = (prompt: string) => {
      const index = prompt.indexOf(marker);
      expect(index).toBeGreaterThanOrEqual(0);
      return JSON.parse(
        prompt.slice(index + marker.length).split('\n')[0],
      ) as BodyMeasurementsSnapshot;
    };
    expect(blockFrom(chatPrompt)).toEqual(snapshot);
    expect(blockFrom(streamPrompt)).toEqual(snapshot);
    expect(chatPrompt).toContain(BODY_MEASUREMENTS_RULES);
    expect(streamPrompt).toContain(BODY_MEASUREMENTS_RULES);
    expect(aiService.generateCoachReplyStream).toHaveBeenCalledTimes(2);
    expect(Object.keys(chat).sort()).toEqual([
      'conversationId',
      'message',
      'proposal',
      'proposals',
      'rejections',
    ]);
  });

  it('omite o bloco de Medidas corporais quando o snapshot é nulo', async () => {
    bodyMeasurementsService.getSnapshot.mockResolvedValue(null);

    await service.sendMessage('user-1', 'Como estou?', 'conv-1');

    const prompt = systemPromptFrom(aiService.generateCoachReplyStream);
    expect(prompt).not.toContain('Medidas corporais (JSON):');
  });

  it('mantém a proposta do chat sujeita à validação existente', async () => {
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Sugiro aumentar.',
      proposal: {
        session: 1,
        changes: { plannedDistance: 20000, plannedPace: 250 },
        reason: 'Aumento forte',
      },
    });

    const result = await service.streamMessage(
      'user-1',
      'Posso aumentar bastante?',
      'conv-1',
      jest.fn(),
    );

    const prompt = systemPromptFrom(aiService.generateCoachReplyStream);
    expect(prompt).toContain(CRITICAL_EVIDENCE_RULES);
    expect(result.proposal).toBeNull();
    expect(result.proposals).toHaveLength(0);
    expect(result.rejections[0].code).toBe('OUT_OF_RANGE');
  });

  it('responde em pt-BR quando a IA não devolve resposta', async () => {
    aiService.generateCoachReplyStream.mockResolvedValue(null);

    const result = await service.streamMessage(
      'user-1',
      'Como estou indo?',
      'conv-1',
      jest.fn(),
    );

    expect(result.message.content).toBe(
      'Desculpe, não consegui responder agora. Tente novamente.',
    );
    expect(messageRepository.save).toHaveBeenCalledTimes(2);
    expect(redis.get).not.toHaveBeenCalled();
    expect(redis.setNx).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
    expect(redis.del).not.toHaveBeenCalled();
  });

  it('acrescenta o aviso único à primeira resposta do alternativo e grava no texto', async () => {
    redis.values.set('ai:provider:primary:down', '1111');
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Resposta do alternativo',
      proposal: null,
      proposals: [],
      malformed: false,
      provider: 'deepseek',
    });

    const result = await service.streamMessage(
      'user-1',
      'Como estou indo?',
      'conv-1',
      jest.fn(),
    );

    const expected = `Resposta do alternativo\n\n${PROVIDER_NOTICE}`;
    expect(result.message.content).toBe(expected);
    const coachMessage = (
      messageRepository.save.mock.calls[1] as [{ content: string }]
    )[0];
    expect(coachMessage.content).toBe(expected);
    expect(redis.values.get('ai:provider:notice:user-1')).toBe('1111');
    expect(redis.setNx).toHaveBeenCalledWith(
      'ai:provider:notice:user-1',
      '1111',
      7 * 24 * 60 * 60,
    );
  });

  it('omite o aviso quando não há episódio de falha', async () => {
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Resposta do alternativo',
      proposal: null,
      proposals: [],
      malformed: false,
      provider: 'deepseek',
    });

    const result = await service.streamMessage(
      'user-1',
      'Como estou indo?',
      'conv-1',
      jest.fn(),
    );

    expect(result.message.content).toBe('Resposta do alternativo');
    expect(redis.values.has('ai:provider:notice:user-1')).toBe(false);
  });

  it('omite o aviso quando o Redis está fora', async () => {
    redis.get.mockRejectedValue(new Error('redis fora'));
    redis.setNx.mockRejectedValue(new Error('redis fora'));
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Resposta do alternativo',
      proposal: null,
      proposals: [],
      malformed: false,
      provider: 'deepseek',
    });

    const warning = jest.spyOn(console, 'warn').mockImplementation();

    const result = await service.streamMessage(
      'user-1',
      'Como estou indo?',
      'conv-1',
      jest.fn(),
    );

    expect(result.message.content).toBe('Resposta do alternativo');
    expect(redis.values.has('ai:provider:notice:user-1')).toBe(false);
    expect(redis.set).not.toHaveBeenCalled();
    warning.mockRestore();
  });

  it('não avisa quando o alternativo responde sem texto', async () => {
    redis.values.set('ai:provider:primary:down', '1111');
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: '   ',
      proposal: null,
      proposals: [],
      malformed: false,
      provider: 'deepseek',
    });

    const result = await service.streamMessage(
      'user-1',
      'Como estou indo?',
      'conv-1',
      jest.fn(),
    );

    expect(result.message.content).toBe(
      'Desculpe, não consegui responder agora. Tente novamente.',
    );
    expect(redis.values.has('ai:provider:notice:user-1')).toBe(false);
    expect(redis.setNx).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('não repete o aviso nas respostas seguintes do mesmo episódio', async () => {
    redis.values.set('ai:provider:primary:down', '1111');
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Resposta do alternativo',
      proposal: null,
      proposals: [],
      malformed: false,
      provider: 'deepseek',
    });

    const first = await service.streamMessage(
      'user-1',
      'Primeira mensagem',
      'conv-1',
      jest.fn(),
    );
    const second = await service.streamMessage(
      'user-1',
      'Segunda mensagem',
      'conv-1',
      jest.fn(),
    );

    expect(first.message.content).toBe(
      `Resposta do alternativo\n\n${PROVIDER_NOTICE}`,
    );
    expect(second.message.content).toBe('Resposta do alternativo');
    expect(redis.values.get('ai:provider:notice:user-1')).toBe('1111');
  });

  it('apaga a marca quando o principal atende', async () => {
    redis.values.set('ai:provider:notice:user-1', '1111');
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Resposta do principal',
      proposal: null,
      proposals: [],
      malformed: false,
      provider: 'opencode-go',
    });

    const result = await service.streamMessage(
      'user-1',
      'Como estou indo?',
      'conv-1',
      jest.fn(),
    );

    expect(result.message.content).toBe('Resposta do principal');
    expect(redis.values.has('ai:provider:notice:user-1')).toBe(false);
    expect(redis.del).toHaveBeenCalledWith('ai:provider:notice:user-1');
  });

  it('não apaga a marca quando o principal só entrega resposta parcial', async () => {
    redis.values.set('ai:provider:notice:user-1', '1111');
    redis.values.set('ai:provider:primary:down', '2222');
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Resposta parcial do principal',
      proposal: null,
      proposals: [],
      malformed: false,
      provider: 'opencode-go',
    });

    const result = await service.streamMessage(
      'user-1',
      'Como estou indo?',
      'conv-1',
      jest.fn(),
    );

    expect(result.message.content).toBe('Resposta parcial do principal');
    expect(redis.values.get('ai:provider:notice:user-1')).toBe('1111');
    expect(redis.del).not.toHaveBeenCalledWith('ai:provider:notice:user-1');
  });

  it('avisa de novo em um novo episódio mesmo com a marca anterior', async () => {
    redis.values.set('ai:provider:notice:user-1', '1111');
    redis.values.set('ai:provider:primary:down', '2222');
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Resposta do alternativo',
      proposal: null,
      proposals: [],
      malformed: false,
      provider: 'deepseek',
    });

    const result = await service.streamMessage(
      'user-1',
      'Como estou indo?',
      'conv-1',
      jest.fn(),
    );

    expect(result.message.content).toBe(
      `Resposta do alternativo\n\n${PROVIDER_NOTICE}`,
    );
    expect(redis.values.get('ai:provider:notice:user-1')).toBe('2222');
  });

  it('accepts a cautious proposal for a future session', async () => {
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Sugiro ajustar.',
      proposal: {
        session: 1,
        changes: {
          plannedDistance: 11500,
          plannedPace: 360,
          type: 'easy',
          day: 'Qua',
        },
        reason: 'Recuperação',
      },
    });

    const result = await service.streamMessage(
      'user-1',
      'Posso mudar o treino?',
      'conv-1',
      jest.fn(),
    );

    expect(result.proposal).toMatchObject({
      session: 1,
      sessionId: 'session-1',
      planId: 'plan-1',
    });
    expect(result.proposal?.changes.plannedDistance).toBe(11500);
    expect(result.proposal?.changes.plannedPace).toBe(360);
  });

  it('drops proposals with aggressive changes', async () => {
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Sugiro ajustar.',
      proposal: {
        session: 1,
        changes: { plannedDistance: 20000, plannedPace: 250 },
        reason: 'Treino forte',
      },
    });
    sessionRepository.findOne.mockResolvedValue({
      id: 'session-1',
      planId: 'plan-1',
      day: 'Qua',
      dayOrder: 2,
      plannedDistance: 10000,
      plannedPace: 350,
      actualDistance: null,
      actualPace: null,
      plan: { id: 'plan-1', userId: 'user-1', weekStart: futureWeekStart(7) },
    });

    const result = await service.streamMessage(
      'user-1',
      'Posso mudar o treino?',
      'conv-1',
      jest.fn(),
    );

    expect(result.proposal).toBeNull();
    expect(result.proposals).toHaveLength(0);
    expect(result.rejections).toHaveLength(1);
    expect(result.rejections[0].code).toBe('OUT_OF_RANGE');
  });

  it('activates future rest sessions and still blocks past ones', async () => {
    sessionRepository.findOne.mockResolvedValue({
      id: 'session-rest',
      planId: 'plan-1',
      day: 'Seg',
      dayOrder: 0,
      type: 'rest',
      plannedDistance: 0,
      plannedPace: 0,
      plan: { id: 'plan-1', userId: 'user-1', weekStart: futureWeekStart(7) },
    });
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Sugiro ativar.',
      proposal: {
        session: 1,
        changes: {
          type: 'easy',
          plannedDistance: 5000,
          plannedPace: 360,
        },
        reason: 'Ativar',
      },
    });

    const result = await service.streamMessage(
      'user-1',
      'Posso mudar?',
      'conv-1',
      jest.fn(),
    );

    expect(result.proposal).toMatchObject({ sessionId: 'session-rest' });
    expect(result.proposal?.changes.type).toBe('easy');
    expect(result.rejections).toHaveLength(0);

    sessionRepository.findOne.mockResolvedValue({
      id: 'session-rest-past',
      planId: 'plan-1',
      day: 'Seg',
      dayOrder: 0,
      type: 'rest',
      plannedDistance: 0,
      plannedPace: 0,
      plan: { id: 'plan-1', userId: 'user-1', weekStart: futureWeekStart(-14) },
    });
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Sugiro ativar.',
      proposal: {
        session: 1,
        changes: {
          type: 'easy',
          plannedDistance: 5000,
          plannedPace: 360,
        },
        reason: 'Ativar',
      },
    });

    const past = await service.streamMessage(
      'user-1',
      'Posso mudar?',
      'conv-1',
      jest.fn(),
    );
    expect(past.proposal).toBeNull();
    expect(past.rejections).toHaveLength(1);
    expect(past.rejections[0].code).toBe('PAST_OR_REST');
  });

  it('rejects proposals for past sessions or other users', async () => {
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Sugiro ajustar.',
      proposal: {
        session: 1,
        changes: { notes: 'mais leve' },
        reason: 'Recuperação',
      },
    });

    sessionRepository.findOne.mockResolvedValue({
      id: 'session-1',
      planId: 'plan-1',
      day: 'Dom',
      dayOrder: 6,
      plannedDistance: 10000,
      plannedPace: 350,
      plan: { id: 'plan-1', userId: 'user-1', weekStart: futureWeekStart(-14) },
    });

    const past = await service.streamMessage(
      'user-1',
      'Posso mudar?',
      'conv-1',
      jest.fn(),
    );
    expect(past.proposal).toBeNull();
    expect(past.rejections).toHaveLength(1);
    expect(past.rejections[0].code).toBe('PAST_OR_REST');

    sessionRepository.findOne.mockResolvedValue({
      id: 'session-1',
      planId: 'plan-1',
      day: 'Qua',
      dayOrder: 2,
      plannedDistance: 10000,
      plannedPace: 350,
      plan: { id: 'plan-1', userId: 'user-2', weekStart: futureWeekStart(7) },
    });

    const foreign = await service.streamMessage(
      'user-1',
      'Posso mudar?',
      'conv-1',
      jest.fn(),
    );
    expect(foreign.proposal).toBeNull();
    expect(foreign.rejections).toHaveLength(1);
    expect(foreign.rejections[0].code).toBe('INVALID_SESSION');
  });

  it('numbers future rest days and keeps past ones out of proposals', async () => {
    planRepository.find.mockResolvedValue([
      {
        id: 'plan-2',
        weekStart: futureWeekStart(7),
        sessions: [
          buildSession({
            id: 'session-long',
            day: 'Dom',
            dayOrder: 6,
            type: 'long_run',
            plannedDistance: 19500,
            plannedPace: 400,
          }),
          buildSession({
            id: 'session-rest-seg',
            day: 'Seg',
            dayOrder: 0,
            type: 'rest',
          }),
          buildSession({
            id: 'session-tempo',
            day: 'Ter',
            dayOrder: 1,
            type: 'tempo',
            plannedDistance: 5100,
            plannedPace: 360,
          }),
          buildSession({
            id: 'session-rest-sab',
            day: 'Sáb',
            dayOrder: 5,
            type: 'rest',
          }),
        ],
      },
    ]);

    await service.streamMessage(
      'user-1',
      'Como está minha semana?',
      'conv-1',
      jest.fn(),
    );

    const systemPrompt = systemPromptFrom(aiService.generateCoachReplyStream);

    expect(systemPrompt).toContain('Próxima semana (');
    expect(systemPrompt).toContain('[1] Dom');
    expect(systemPrompt).toContain('[2] Seg');
    expect(systemPrompt).toContain('descanso (descanso futuro');
    expect(systemPrompt).toContain('[3] Ter');
    expect(systemPrompt).toContain('[4] Sáb');
    expect(systemPrompt).toContain('Resumo da semana: 2 treinos, 24.6 km');
    expect(systemPrompt).not.toContain('- Descanso:');
    expect(systemPrompt).toContain('Próximo longão: Dom');
    expect(systemPrompt).toContain('19.5 km');
    expect(systemPrompt).toContain('Não liste sessões de descanso');
    expect(systemPrompt).toContain('Cite sempre o próximo longão');
  });

  it('marks past sessions and never numbers them', async () => {
    planRepository.find.mockResolvedValue([
      {
        id: 'plan-past',
        weekStart: futureWeekStart(-7),
        sessions: [
          buildSession({
            id: 'session-past-long',
            day: 'Dom',
            dayOrder: 6,
            type: 'long_run',
            plannedDistance: 17700,
            plannedPace: 400,
            planId: 'plan-past',
          }),
          buildSession({
            id: 'session-past-rest',
            day: 'Seg',
            dayOrder: 0,
            type: 'rest',
            planId: 'plan-past',
          }),
        ],
      },
    ]);

    await service.streamMessage('user-1', 'Resumo', 'conv-1', jest.fn());

    const systemPrompt = systemPromptFrom(aiService.generateCoachReplyStream);

    expect(systemPrompt).toContain('(passado — não pode ser alterado)');
    expect(systemPrompt).not.toMatch(/\[\d+\] Dom/);
    expect(systemPrompt).toContain('- Descanso passado: Seg');
  });

  it('maps proposal numbers past rest days to the right workout', async () => {
    const weekStart = futureWeekStart(7);

    planRepository.find.mockResolvedValue([
      {
        id: 'plan-2',
        weekStart,
        sessions: [
          buildSession({
            id: 'session-long',
            day: 'Dom',
            dayOrder: 6,
            type: 'long_run',
            plannedDistance: 19500,
            plannedPace: 400,
          }),
          buildSession({
            id: 'session-rest-seg',
            day: 'Seg',
            dayOrder: 0,
            type: 'rest',
          }),
          buildSession({
            id: 'session-tempo',
            day: 'Ter',
            dayOrder: 1,
            type: 'tempo',
            plannedDistance: 5100,
            plannedPace: 360,
          }),
        ],
      },
    ]);
    sessionRepository.findOne.mockResolvedValue({
      id: 'session-tempo',
      planId: 'plan-2',
      day: 'Ter',
      dayOrder: 1,
      type: 'tempo',
      plannedDistance: 5100,
      plannedPace: 360,
      actualDistance: null,
      actualPace: null,
      plan: { id: 'plan-2', userId: 'user-1', weekStart },
    });
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Sugiro ajustar.',
      proposal: {
        session: 3,
        changes: { plannedDistance: 5500 },
        reason: 'Ajuste leve',
      },
    });

    const result = await service.streamMessage(
      'user-1',
      'Ajusta o treino?',
      'conv-1',
      jest.fn(),
    );

    expect(sessionRepository.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'session-tempo' } }),
    );
    expect(result.proposal?.sessionId).toBe('session-tempo');
  });

  it('validates multiple proposals with partial rejection', async () => {
    const weekStart = futureWeekStart(7);
    planRepository.find.mockResolvedValue([
      {
        id: 'plan-2',
        weekStart,
        sessions: [
          buildSession({
            id: 'session-a',
            day: 'Ter',
            dayOrder: 1,
            type: 'easy',
            plannedDistance: 8000,
            plannedPace: 360,
          }),
          buildSession({
            id: 'session-b',
            day: 'Qui',
            dayOrder: 3,
            type: 'tempo',
            plannedDistance: 6000,
            plannedPace: 340,
          }),
        ],
      },
    ]);
    const byId: Record<string, object> = {
      'session-a': {
        id: 'session-a',
        planId: 'plan-2',
        day: 'Ter',
        dayOrder: 1,
        type: 'easy',
        plannedDistance: 8000,
        plannedPace: 360,
        actualDistance: null,
        actualPace: null,
        plan: { id: 'plan-2', userId: 'user-1', weekStart },
      },
      'session-b': {
        id: 'session-b',
        planId: 'plan-2',
        day: 'Qui',
        dayOrder: 3,
        type: 'tempo',
        plannedDistance: 6000,
        plannedPace: 340,
        actualDistance: null,
        actualPace: null,
        plan: { id: 'plan-2', userId: 'user-1', weekStart },
      },
    };
    sessionRepository.findOne.mockImplementation(
      ({ where }: { where: { id: string } }) =>
        Promise.resolve(byId[where.id] ?? null),
    );
    // proposalSessions é montado a partir de planRepository.find (ordem das sessões):
    // [1] -> session-a, [2] -> session-b
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Ajustes.',
      proposals: [
        { session: 1, changes: { plannedDistance: 8800 }, reason: 'leve' },
        { session: 2, changes: { plannedDistance: 20000 }, reason: 'forte' },
      ],
    });

    const result = await service.streamMessage(
      'user-1',
      'Alivia?',
      'conv-1',
      jest.fn(),
    );

    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0].sessionId).toBe('session-a');
    expect(result.proposal?.sessionId).toBe('session-a');
    expect(result.rejections).toHaveLength(1);
    expect(result.rejections[0]).toMatchObject({
      session: 2,
      code: 'OUT_OF_RANGE',
    });
    expect(result.rejections[0].message).toContain('Nada foi alterado');
  });

  it('allows day swaps but rejects intra-batch day collisions', async () => {
    const weekStart = futureWeekStart(7);
    planRepository.find.mockResolvedValue([
      {
        id: 'plan-2',
        weekStart,
        sessions: [
          buildSession({
            id: 'session-a',
            day: 'Ter',
            dayOrder: 1,
            type: 'easy',
            plannedDistance: 8000,
            plannedPace: 360,
          }),
          buildSession({
            id: 'session-b',
            day: 'Qui',
            dayOrder: 3,
            type: 'tempo',
            plannedDistance: 6000,
            plannedPace: 340,
          }),
          buildSession({
            id: 'session-c',
            day: 'Sáb',
            dayOrder: 5,
            type: 'long_run',
            plannedDistance: 12000,
            plannedPace: 380,
          }),
        ],
      },
    ]);
    const byId: Record<string, object> = {
      'session-a': {
        id: 'session-a',
        planId: 'plan-2',
        day: 'Ter',
        dayOrder: 1,
        type: 'easy',
        plannedDistance: 8000,
        plannedPace: 360,
        actualDistance: null,
        actualPace: null,
        plan: { id: 'plan-2', userId: 'user-1', weekStart },
      },
      'session-b': {
        id: 'session-b',
        planId: 'plan-2',
        day: 'Qui',
        dayOrder: 3,
        type: 'tempo',
        plannedDistance: 6000,
        plannedPace: 340,
        actualDistance: null,
        actualPace: null,
        plan: { id: 'plan-2', userId: 'user-1', weekStart },
      },
      'session-c': {
        id: 'session-c',
        planId: 'plan-2',
        day: 'Sáb',
        dayOrder: 5,
        type: 'long_run',
        plannedDistance: 12000,
        plannedPace: 380,
        actualDistance: null,
        actualPace: null,
        plan: { id: 'plan-2', userId: 'user-1', weekStart },
      },
    };
    sessionRepository.findOne.mockImplementation(
      ({ where }: { where: { id: string } }) =>
        Promise.resolve(byId[where.id] ?? null),
    );
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Troca.',
      proposals: [
        { session: 1, changes: { day: 'Qui' }, reason: 'swap' },
        { session: 2, changes: { day: 'Ter' }, reason: 'swap' },
      ],
    });

    const swap = await service.streamMessage(
      'user-1',
      'Inverte?',
      'conv-1',
      jest.fn(),
    );
    expect(swap.proposals).toHaveLength(2);
    expect(swap.rejections).toHaveLength(0);

    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Colisão.',
      proposals: [
        { session: 1, changes: { day: 'Qui' }, reason: 'x' },
        { session: 3, changes: { day: 'Qui' }, reason: 'y' },
      ],
    });

    const collision = await service.streamMessage(
      'user-1',
      'Move?',
      'conv-1',
      jest.fn(),
    );
    expect(collision.proposals).toHaveLength(1);
    expect(collision.rejections).toHaveLength(1);
    expect(collision.rejections[0].code).toBe('DAY_COLLISION');
  });

  it('rejects moves to days already occupied in the plan', async () => {
    const weekStart = futureWeekStart(7);
    const sessionA = buildSession({
      id: 'session-a',
      day: 'Ter',
      dayOrder: 1,
      type: 'easy',
      plannedDistance: 8000,
      plannedPace: 360,
    });
    const sessionRest = buildSession({
      id: 'session-rest',
      day: 'Seg',
      dayOrder: 0,
      type: 'rest',
    });
    const sessionB = buildSession({
      id: 'session-b',
      day: 'Qui',
      dayOrder: 3,
      type: 'tempo',
      plannedDistance: 6000,
      plannedPace: 340,
    });
    planRepository.find.mockResolvedValue([
      { id: 'plan-2', weekStart, sessions: [sessionA, sessionRest, sessionB] },
    ]);
    const byId: Record<string, object> = {
      'session-a': {
        ...sessionA,
        actualDistance: null,
        actualPace: null,
        plan: { id: 'plan-2', userId: 'user-1', weekStart },
      },
      'session-b': {
        ...sessionB,
        actualDistance: null,
        actualPace: null,
        plan: { id: 'plan-2', userId: 'user-1', weekStart },
      },
    };
    sessionRepository.findOne.mockImplementation(
      ({ where }: { where: { id: string } }) =>
        Promise.resolve(byId[where.id] ?? null),
    );
    sessionRepository.find.mockImplementation(
      (args?: { where?: { planId?: string } }) =>
        Promise.resolve(
          args?.where?.planId ? [sessionA, sessionRest, sessionB] : [],
        ),
    );
    // [1] Ter-a, [2] Seg-rest, [3] Qui-b. Mover [1] para Qui sem
    // contrapartida criaria duas Quis — deve ser rejeitado.
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Move.',
      proposals: [{ session: 1, changes: { day: 'Qui' }, reason: 'x' }],
    });

    const result = await service.streamMessage(
      'user-1',
      'Move?',
      'conv-1',
      jest.fn(),
    );

    expect(result.proposals).toHaveLength(0);
    expect(result.rejections).toHaveLength(1);
    expect(result.rejections[0].code).toBe('DAY_COLLISION');
  });

  it('accepts swaps and workout-to-rest deactivation', async () => {
    const weekStart = futureWeekStart(7);
    const sessionA = buildSession({
      id: 'session-a',
      day: 'Ter',
      dayOrder: 1,
      type: 'easy',
      plannedDistance: 8000,
      plannedPace: 360,
    });
    const sessionRest = buildSession({
      id: 'session-rest',
      day: 'Seg',
      dayOrder: 0,
      type: 'rest',
    });
    const sessionB = buildSession({
      id: 'session-b',
      day: 'Qui',
      dayOrder: 3,
      type: 'tempo',
      plannedDistance: 6000,
      plannedPace: 340,
    });
    planRepository.find.mockResolvedValue([
      { id: 'plan-2', weekStart, sessions: [sessionA, sessionRest, sessionB] },
    ]);
    const byId: Record<string, object> = {
      'session-a': {
        ...sessionA,
        actualDistance: null,
        actualPace: null,
        plan: { id: 'plan-2', userId: 'user-1', weekStart },
      },
      'session-rest': {
        ...sessionRest,
        actualDistance: null,
        actualPace: null,
        plan: { id: 'plan-2', userId: 'user-1', weekStart },
      },
      'session-b': {
        ...sessionB,
        actualDistance: null,
        actualPace: null,
        plan: { id: 'plan-2', userId: 'user-1', weekStart },
      },
    };
    sessionRepository.findOne.mockImplementation(
      ({ where }: { where: { id: string } }) =>
        Promise.resolve(byId[where.id] ?? null),
    );
    sessionRepository.find.mockImplementation(
      (args?: { where?: { planId?: string } }) =>
        Promise.resolve(
          args?.where?.planId ? [sessionA, sessionRest, sessionB] : [],
        ),
    );

    // Swap Ter<->Qui com contrapartida: aceito, sem duplicata.
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Troca.',
      proposals: [
        { session: 1, changes: { day: 'Qui' }, reason: 'swap' },
        { session: 3, changes: { day: 'Ter' }, reason: 'swap' },
      ],
    });

    const swap = await service.streamMessage(
      'user-1',
      'Inverte?',
      'conv-1',
      jest.fn(),
    );
    expect(swap.proposals).toHaveLength(2);
    expect(swap.rejections).toHaveLength(0);

    // Redução: desativa o treino de Ter (vira descanso).
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Reduz.',
      proposals: [{ session: 1, changes: { type: 'rest' }, reason: '3x' }],
    });

    const reduce = await service.streamMessage(
      'user-1',
      'Reduz?',
      'conv-1',
      jest.fn(),
    );
    expect(reduce.proposals).toHaveLength(1);
    expect(reduce.proposals[0].changes.type).toBe('rest');
    expect(reduce.rejections).toHaveLength(0);
  });

  it('rejects unknown session numbers with chat-ready message', async () => {
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Ajuste.',
      proposals: [
        { session: 99, changes: { plannedDistance: 8000 }, reason: 'x' },
      ],
    });

    const result = await service.streamMessage(
      'user-1',
      'Muda?',
      'conv-1',
      jest.fn(),
    );

    expect(result.proposals).toHaveLength(0);
    expect(result.proposal).toBeNull();
    expect(result.rejections).toHaveLength(1);
    expect(result.rejections[0].code).toBe('INVALID_SESSION');
  });

  it('appends a fallback note when text promises a button but no proposal exists', async () => {
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Resumo dos ajustes. Clique em "Aplicar mudança" para salvar.',
      proposal: null,
      proposals: [],
      malformed: false,
    });

    const result = await service.streamMessage(
      'user-1',
      'Ajusta minha semana?',
      'conv-1',
      jest.fn(),
    );

    expect(result.proposals).toHaveLength(0);
    expect(result.rejections).toHaveLength(0);
    expect(result.message.content).toContain('não gerei nenhuma mudança');
    expect(result.message.content).toContain('nada foi alterado');
  });

  it('appends a fallback note when text presents sessions as updated without proposals', async () => {
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Aqui está o seu plano atualizado:\n[1] Qua easy 5.8 km\n[2] Sex easy 5.8 km',
      proposal: null,
      proposals: [],
      malformed: false,
    });

    const result = await service.streamMessage(
      'user-1',
      'Só posso correr 3 vezes',
      'conv-1',
      jest.fn(),
    );

    expect(result.proposals).toHaveLength(0);
    expect(result.message.content).toContain('não gerei nenhuma mudança');
  });

  it('does not append the fallback note for a plain week summary', async () => {
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Sua semana:\n[1] Qua easy 5.8 km\n[2] Sex easy 5.8 km',
      proposal: null,
      proposals: [],
      malformed: false,
    });

    const result = await service.streamMessage(
      'user-1',
      'Como está minha semana?',
      'conv-1',
      jest.fn(),
    );

    expect(result.message.content).toBe(
      'Sua semana:\n[1] Qua easy 5.8 km\n[2] Sex easy 5.8 km',
    );
  });

  it('does not append the fallback note for plain advice', async () => {
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Continue assim, bom trabalho!',
      proposal: null,
      proposals: [],
      malformed: false,
    });

    const result = await service.streamMessage(
      'user-1',
      'Como estou indo?',
      'conv-1',
      jest.fn(),
    );

    expect(result.message.content).toBe('Continue assim, bom trabalho!');
  });

  it('retries the proposal block when the reply promises buttons but has none', async () => {
    aiService.generateCoachReplyStream
      .mockResolvedValueOnce({
        text: 'Vou ajustar seus treinos. Clique em Aplicar para salvar.',
        proposal: null,
        proposals: [],
        malformed: false,
      })
      .mockResolvedValueOnce({
        text: '',
        proposal: {
          session: 1,
          changes: { plannedDistance: 11000 },
          reason: 'ajuste',
        },
        proposals: [
          {
            session: 1,
            changes: { plannedDistance: 11000 },
            reason: 'ajuste',
          },
        ],
        malformed: false,
      });

    const result = await service.streamMessage(
      'user-1',
      'Muda meus dias?',
      'conv-1',
      jest.fn(),
    );

    expect(aiService.generateCoachReplyStream).toHaveBeenCalledTimes(2);
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0].changes.plannedDistance).toBe(11000);
    expect(result.message.content).not.toContain('não gerei nenhuma mudança');
  });

  it('keeps the fallback note when the retry also yields nothing', async () => {
    aiService.generateCoachReplyStream
      .mockResolvedValueOnce({
        text: 'Novo plano abaixo. Clique em Aplicar para salvar.',
        proposal: null,
        proposals: [],
        malformed: false,
      })
      .mockResolvedValueOnce({
        text: 'Sem mudanças.',
        proposal: null,
        proposals: [],
        malformed: false,
      });

    const result = await service.streamMessage(
      'user-1',
      'Muda meus dias?',
      'conv-1',
      jest.fn(),
    );

    expect(aiService.generateCoachReplyStream).toHaveBeenCalledTimes(2);
    expect(result.proposals).toHaveLength(0);
    expect(result.message.content).toContain('não gerei nenhuma mudança');
  });
  it('does not retry plain summaries without promised changes', async () => {
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Sua semana está boa. Continue assim!',
      proposal: null,
      proposals: [],
      malformed: false,
    });

    const result = await service.streamMessage(
      'user-1',
      'Como está minha semana?',
      'conv-1',
      jest.fn(),
    );

    expect(aiService.generateCoachReplyStream).toHaveBeenCalledTimes(1);
    expect(result.proposals).toHaveLength(0);
    expect(result.message.content).toBe('Sua semana está boa. Continue assim!');
  });

  it('registra o relato ao enviar a mensagem', async () => {
    await service.streamMessage(
      'user-1',
      'Senti um desconforto no joelho durante o treino.',
      'conv-1',
      jest.fn(),
    );

    expect(healthGuidanceService.attachReport).toHaveBeenCalledWith(
      'user-1',
      'conv-1',
      'Senti um desconforto no joelho durante o treino.',
    );
  });

  it('não expõe propostas quando a classificação bloqueia o relato', async () => {
    healthGuidanceService.attachReport.mockResolvedValue(healthReport());
    healthGuidanceService.classifyReport.mockResolvedValue(
      healthReport({ status: 'closed', risk: 'professional' }),
    );
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Pare e não force. Se a dor continuar, procure uma avaliação profissional.',
      proposal: {
        session: 1,
        changes: { plannedDistance: 8000 },
        reason: 'reduzir volume',
      },
      proposals: [
        {
          session: 1,
          changes: { plannedDistance: 8000 },
          reason: 'reduzir volume',
        },
      ],
      malformed: false,
    });

    const result = await service.streamMessage(
      'user-1',
      'Senti uma dor no joelho.',
      'conv-1',
      jest.fn(),
    );

    expect(result.proposals).toEqual([]);
    expect(result.proposal).toBeNull();
    expect(result.message.content).toContain('Pare e não force');
    expect(aiService.generateCoachReplyStream).toHaveBeenCalledTimes(1);

    const savedCoachMessage = (
      messageRepository.save.mock.calls[1] as [
        { proposals?: unknown; rejections?: unknown },
      ]
    )[0];
    expect(savedCoachMessage.proposals).toBeNull();
    expect(savedCoachMessage.rejections).toBeNull();
  });

  it('mantém a resposta sem proposta em uma mensagem de continuação do relato, mesmo sem palavra-chave', async () => {
    healthGuidanceService.attachReport.mockResolvedValue(healthReport());
    healthGuidanceService.classifyReport.mockResolvedValue(
      healthReport({ status: 'closed', risk: 'professional' }),
    );
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Entendi. Continue de olho e me avise se voltar.',
      proposal: null,
      proposals: [
        {
          session: 1,
          changes: { plannedDistance: 8000 },
          reason: 'reduzir volume',
        },
      ],
      malformed: false,
    });

    const result = await service.streamMessage(
      'user-1',
      'Já passou, obrigado.',
      'conv-1',
      jest.fn(),
    );

    expect(healthGuidanceService.attachReport).toHaveBeenCalledWith(
      'user-1',
      'conv-1',
      'Já passou, obrigado.',
    );
    expect(result.proposals).toHaveLength(0);
    expect(aiService.generateCoachReplyStream).toHaveBeenCalledTimes(1);
  });

  it('suprime propostas e orienta emergência no relato de urgência', async () => {
    healthGuidanceService.attachReport.mockResolvedValue(healthReport());
    healthGuidanceService.classifyReport.mockResolvedValue(
      healthReport({ status: 'closed', risk: 'emergency' }),
    );
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Pare agora e procure atendimento de emergência.',
      proposal: {
        session: 1,
        changes: { plannedDistance: 8000 },
        reason: 'reduzir volume',
      },
      proposals: [
        {
          session: 1,
          changes: { plannedDistance: 8000 },
          reason: 'reduzir volume',
        },
      ],
      malformed: false,
    });

    const result = await service.streamMessage(
      'user-1',
      'Sinto dor no peito e falta de ar.',
      'conv-1',
      jest.fn(),
    );

    expect(result.proposals).toEqual([]);
    expect(result.proposal).toBeNull();
    expect(result.rejections).toEqual([]);
    expect(aiService.generateCoachReplyStream).toHaveBeenCalledTimes(1);
    expect(
      healthGuidanceService.classifyReport.mock.invocationCallOrder[0],
    ).toBeLessThan(
      aiService.generateCoachReplyStream.mock.invocationCallOrder[0],
    );

    const prompt = systemPromptFrom(aiService.generateCoachReplyStream);
    expect(prompt).toContain('classificado como urgência');
    expect(prompt).toContain('parar, não continuar o treino');
    expect(prompt).toContain('atendimento de emergência');
    expect(prompt).not.toContain('classificado como cuidado leve');

    const savedCoachMessage = (
      messageRepository.save.mock.calls[1] as [
        { proposals?: unknown; rejections?: unknown },
      ]
    )[0];
    expect(savedCoachMessage.proposals).toBeNull();
    expect(savedCoachMessage.rejections).toBeNull();
    expect(result.message.content).not.toContain('não gerei nenhuma mudança');
  });

  it('suprime propostas e orienta avaliação no relato professional', async () => {
    healthGuidanceService.attachReport.mockResolvedValue(healthReport());
    healthGuidanceService.classifyReport.mockResolvedValue(
      healthReport({ status: 'closed', risk: 'professional' }),
    );
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Procure uma avaliação antes de voltar a treinar.',
      proposal: null,
      proposals: [
        {
          session: 1,
          changes: { plannedDistance: 8000 },
          reason: 'reduzir volume',
        },
      ],
      malformed: false,
    });

    const result = await service.streamMessage(
      'user-1',
      'A dor no joelho persiste há uma semana.',
      'conv-1',
      jest.fn(),
    );

    expect(result.proposals).toEqual([]);
    expect(result.proposal).toBeNull();
    expect(aiService.generateCoachReplyStream).toHaveBeenCalledTimes(1);

    const prompt = systemPromptFrom(aiService.generateCoachReplyStream);
    expect(prompt).toContain('pede avaliação profissional');
    expect(prompt).toContain(
      'procurar ajuda profissional antes de voltar a treinar',
    );
    expect(prompt).not.toContain('classificado como urgência');
  });

  it('expõe a proposta validada quando o relato é cuidado leve', async () => {
    healthGuidanceService.attachReport.mockResolvedValue(healthReport());
    healthGuidanceService.classifyReport.mockResolvedValue(
      healthReport({ risk: 'self_care' }),
    );
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'Dá para aliviar um pouco o volume desta semana.',
      proposal: {
        session: 1,
        changes: { plannedDistance: 8000 },
        reason: 'reduzir volume',
      },
      proposals: [
        {
          session: 1,
          changes: { plannedDistance: 8000 },
          reason: 'reduzir volume',
        },
      ],
      malformed: false,
    });

    const result = await service.streamMessage(
      'user-1',
      'Senti um desconforto leve no fim da corrida.',
      'conv-1',
      jest.fn(),
    );

    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0]).toMatchObject({
      session: 1,
      changes: { plannedDistance: 8000 },
    });

    const prompt = systemPromptFrom(aiService.generateCoachReplyStream);
    expect(prompt).toContain('classificado como cuidado leve');
    expect(prompt).toContain('pode propor ajuste no plano');
    expect(prompt).toContain('sem diagnóstico, prescrição ou tratamento');
  });

  it('não expõe propostas quando o relato escala para professional', async () => {
    healthGuidanceService.attachReport.mockResolvedValue(
      healthReport({ risk: 'self_care' }),
    );
    healthGuidanceService.classifyReport.mockResolvedValue(
      healthReport({ status: 'closed', risk: 'professional' }),
    );
    aiService.generateCoachReplyStream.mockResolvedValue({
      text: 'A dor que piora pede uma avaliação profissional.',
      proposal: null,
      proposals: [
        {
          session: 1,
          changes: { plannedDistance: 8000 },
          reason: 'reduzir volume',
        },
      ],
      malformed: false,
    });

    const result = await service.streamMessage(
      'user-1',
      'A dor voltou e agora piorou.',
      'conv-1',
      jest.fn(),
    );

    expect(result.proposals).toEqual([]);
    expect(result.proposal).toBeNull();
    expect(result.message.content).not.toContain('não gerei nenhuma mudança');
    expect(systemPromptFrom(aiService.generateCoachReplyStream)).toContain(
      'pede avaliação profissional',
    );
  });

  it('deletes all conversations and messages for the user', async () => {
    conversationRepository.find.mockResolvedValue([
      { id: 'conv-1', userId: 'user-1' },
      { id: 'conv-2', userId: 'user-1' },
    ]);

    const result = await service.deleteConversations('user-1');

    expect(result).toEqual({ deleted: true });
    expect(
      healthGuidanceService.deleteReportsForConversations,
    ).toHaveBeenCalledWith('user-1', ['conv-1', 'conv-2']);
    expect(
      healthGuidanceService.deleteReportsForConversations.mock
        .invocationCallOrder[0],
    ).toBeLessThan(messageRepository.delete.mock.invocationCallOrder[0]);
    expect(messageRepository.delete).toHaveBeenCalledTimes(1);
    expect(conversationRepository.delete).toHaveBeenCalledWith({
      userId: 'user-1',
    });
    // O plano não é tocado ao apagar as conversas.
    expect(planRepository.findOne).not.toHaveBeenCalled();
  });

  it('does nothing when there are no conversations', async () => {
    conversationRepository.find.mockResolvedValue([]);

    const result = await service.deleteConversations('user-1');

    expect(result).toEqual({ deleted: true });
    expect(
      healthGuidanceService.deleteReportsForConversations,
    ).not.toHaveBeenCalled();
    expect(messageRepository.delete).not.toHaveBeenCalled();
    expect(conversationRepository.delete).not.toHaveBeenCalled();
  });
});
