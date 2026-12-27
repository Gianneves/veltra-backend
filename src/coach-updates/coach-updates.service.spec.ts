import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Activity } from 'src/activities/entities/activity.entity';
import { Goal } from 'src/goals/entities/goal.entity';
import { Insight } from 'src/insights/entities/insight.entity';
import { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import { User } from 'src/users/entities/user.entity';
import { WeeklyReview } from 'src/weekly-reviews/entities/weekly-review.entity';
import {
  buildWeeklyReviewInputHash,
  type WeeklyReviewHashInput,
} from 'src/weekly-reviews/weekly-review-context';
import { CoachUpdatesService } from './coach-updates.service';
import { CoachUpdateMark } from './entities/coach-update-mark.entity';

const USER_ID = 'user-1';
const GOAL_ID = 'goal-active';
const PLAN_ID = 'plan-1';
const REVIEW_ID = '0190a000-0000-7000-8000-000000000001';
const INSIGHT_ID = '0190a000-0000-7000-8000-000000000002';
const ACTIVITY_ID = '0190a000-0000-7000-8000-000000000003';
const WEEK_START = '2026-11-30';
const NOW = new Date(2026, 11, 2, 12, 0, 0);

const weeklyContent = {
  overview: 'Semana consistente.',
  wentWell: ['Longão concluído'],
  toImprove: ['Sessões leves'],
  goalLink: 'Aproxima da meta.',
  achievements: [],
};

const insightContent = {
  summary: 'Boa corrida.',
  performance: 'Pace consistente.',
  workoutType: 'Rodagem leve.',
  plan: null,
  tips: ['Hidrate-se melhor.'],
};

function baseSession() {
  return {
    id: 'session-1',
    planId: PLAN_ID,
    day: 'Ter',
    dayOrder: 1,
    type: 'easy',
    plannedDistance: 5000,
    plannedPace: 360,
    completed: true,
    activityId: ACTIVITY_ID,
    actualDistance: 5000,
    actualPace: 355,
  };
}

function basePlan(overrides: Record<string, unknown> = {}) {
  return {
    id: PLAN_ID,
    userId: USER_ID,
    goalId: GOAL_ID,
    weekStart: WEEK_START,
    focus: 'Base',
    coachNotes: 'Semana de base',
    sessions: [baseSession()],
    ...overrides,
  };
}

function baseActivity(overrides: Record<string, unknown> = {}) {
  return {
    id: ACTIVITY_ID,
    activityStravaId: 1,
    elapsed_time: 1810,
    moving_time: 1810,
    name: 'Rodagem',
    type: 'Run',
    sport_type: 'Run',
    distance: 5100,
    start_date: new Date(2026, 11, 1, 7, 0, 0),
    ...overrides,
  };
}

function baseReview(overrides: Record<string, unknown> = {}) {
  return {
    id: REVIEW_ID,
    userId: USER_ID,
    planId: PLAN_ID,
    weekStart: WEEK_START,
    status: 'partial',
    content: {
      ...weeklyContent,
      wentWell: [...weeklyContent.wentWell],
      toImprove: [...weeklyContent.toImprove],
      achievements: [],
    },
    proposals: [],
    decisions: [],
    includedActivityIds: [ACTIVITY_ID],
    generatedAt: new Date(2026, 11, 2, 8, 0, 0),
    finalizedAt: null,
    ...overrides,
  };
}

function baseInsight(overrides: Record<string, unknown> = {}) {
  return {
    id: INSIGHT_ID,
    activityId: ACTIVITY_ID,
    status: 'completed',
    content: JSON.stringify(insightContent),
    activity: {
      id: ACTIVITY_ID,
      user: { id: USER_ID },
    },
    ...overrides,
  };
}

interface HarnessOptions {
  startedAt?: Date | null;
  plans?: Array<Record<string, unknown>>;
  reviews?: Array<Record<string, unknown>>;
  activities?: Array<Record<string, unknown>>;
  insights?: Array<Record<string, unknown>>;
}

function createHarness(options: HarnessOptions = {}) {
  const users = new Map<string, Record<string, unknown>>([
    [
      USER_ID,
      { id: USER_ID, coachShortcutStartedAt: options.startedAt ?? null },
    ],
  ]);
  const plans = options.plans ?? [basePlan()];
  const reviews = options.reviews ?? [baseReview()];
  const activities = options.activities ?? [baseActivity()];
  const insights = options.insights ?? [baseInsight()];
  const marks = new Map<string, Record<string, unknown>>();
  let markSequence = 0;

  const markRepository = {
    find: jest.fn(({ where }: { where: { userId: string } }) =>
      Promise.resolve(
        [...marks.values()]
          .filter((mark) => mark.userId === where.userId)
          .map((mark) => ({ ...mark })),
      ),
    ),
    upsert: jest.fn(
      (entities: Array<Record<string, unknown>>, conflictPaths: string[]) => {
        for (const entity of entities) {
          const key = conflictPaths
            .map((path) => String(entity[path]))
            .join(':');
          const existing = marks.get(key);
          marks.set(
            key,
            existing
              ? { ...existing, ...entity }
              : {
                  ...entity,
                  id: `mark-${++markSequence}`,
                  createdAt: NOW,
                  updatedAt: entity.updatedAt ?? NOW,
                },
          );
        }
        return Promise.resolve();
      },
    ),
  };

  const userRepository = {
    findOne: jest.fn(({ where }: { where: { id: string } }) =>
      Promise.resolve((users.get(where.id) as User | undefined) ?? null),
    ),
    save: jest.fn((user: User) => {
      users.set(user.id, { ...user });
      return Promise.resolve(user);
    }),
  };

  const goalRepository = {
    findOne: jest.fn(
      ({ where }: { where: { userId: string; status: unknown } }) =>
        Promise.resolve(
          matchesGoalStatus('active', where.status)
            ? { id: GOAL_ID, userId: where.userId, status: 'active' }
            : null,
        ),
    ),
  };

  const planRepository = {
    find: jest.fn().mockResolvedValue(plans),
    save: jest.fn(),
  };

  const reviewRepository = {
    find: jest.fn().mockResolvedValue(reviews),
    save: jest.fn(),
  };

  const activityRepository = {
    find: jest.fn().mockResolvedValue(activities),
    save: jest.fn(),
  };

  const insightRepository = {
    find: jest.fn(
      ({
        where,
      }: {
        where: { status: string; activity: { user: { id: string } } };
      }) =>
        Promise.resolve(
          insights.filter(
            (insight) =>
              insight.status === where.status &&
              (insight.activity as { user?: { id?: string } } | undefined)?.user
                ?.id === where.activity.user.id,
          ),
        ),
    ),
    save: jest.fn(),
  };

  return {
    users,
    marks,
    plans,
    reviews,
    activities,
    insights,
    markRepository,
    userRepository,
    goalRepository,
    planRepository,
    reviewRepository,
    activityRepository,
    insightRepository,
    service: undefined as unknown as CoachUpdatesService,
  };
}

async function buildService(harness: ReturnType<typeof createHarness>) {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      CoachUpdatesService,
      {
        provide: getRepositoryToken(CoachUpdateMark),
        useValue: harness.markRepository,
      },
      { provide: getRepositoryToken(User), useValue: harness.userRepository },
      { provide: getRepositoryToken(Goal), useValue: harness.goalRepository },
      {
        provide: getRepositoryToken(TrainingPlan),
        useValue: harness.planRepository,
      },
      {
        provide: getRepositoryToken(WeeklyReview),
        useValue: harness.reviewRepository,
      },
      {
        provide: getRepositoryToken(Activity),
        useValue: harness.activityRepository,
      },
      {
        provide: getRepositoryToken(Insight),
        useValue: harness.insightRepository,
      },
    ],
  }).compile();

  return module.get<CoachUpdatesService>(CoachUpdatesService);
}

function matchesGoalStatus(actual: string, condition: unknown): boolean {
  if (typeof condition === 'string') return actual === condition;
  if (condition && typeof condition === 'object' && 'type' in condition) {
    const operator = condition as { type: string; value?: unknown };
    if (operator.type === 'not') return actual !== operator.value;
  }
  return true;
}

describe('CoachUpdatesService', () => {
  it('inicializa o corte e o baseline no primeiro GET e devolve hasUnread falso', async () => {
    const harness = createHarness();
    const service = await buildService(harness);

    const result = await service.getUpdates(USER_ID, NOW);

    expect(result).toEqual({ hasUnread: false });
    expect(harness.users.get(USER_ID)?.coachShortcutStartedAt).toEqual(NOW);
    expect([...harness.marks.values()]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: USER_ID,
          kind: 'weekly_review',
          contentId: REVIEW_ID,
        }),
        expect.objectContaining({
          userId: USER_ID,
          kind: 'insight',
          contentId: INSIGHT_ID,
        }),
      ]),
    );
    expect(harness.marks.size).toBe(2);

    const second = await service.getUpdates(USER_ID, NOW);

    expect(second).toEqual({ hasUnread: false });
  });

  it('acende com Balanço novo, leitura, métricas, propostas, nota de atraso e finalização diferentes', async () => {
    const cases: Array<
      [string, (harness: ReturnType<typeof createHarness>) => void]
    > = [
      [
        'leitura',
        (harness) => {
          const review = harness.reviews[0];
          review.content = {
            ...(review.content as Record<string, unknown>),
            overview: 'Leitura atualizada.',
          };
        },
      ],
      [
        'métricas',
        (harness) => {
          harness.activities[0].distance = 6500;
        },
      ],
      [
        'propostas',
        (harness) => {
          harness.reviews[0].proposals = [
            { key: 'proposal-1', sessionId: 'session-1', changes: {} },
          ];
        },
      ],
      [
        'nota de atraso',
        (harness) => {
          harness.reviews[0].includedActivityIds = [];
        },
      ],
      [
        'finalização',
        (harness) => {
          harness.reviews[0].status = 'final';
        },
      ],
    ];

    for (const [label, mutate] of cases) {
      const harness = createHarness({ insights: [] });
      const service = await buildService(harness);
      expect(await service.getUpdates(USER_ID, NOW)).toEqual({
        hasUnread: false,
      });

      mutate(harness);

      expect(await service.getUpdates(USER_ID, NOW)).toEqual(
        { hasUnread: true },
        label,
      );
    }
  });

  it('não reacende o Balanço com a mesma versão, mudança só em decisões ou timestamps, ou estados com conteúdo anterior', async () => {
    const harness = createHarness({ insights: [] });
    const service = await buildService(harness);
    await service.getUpdates(USER_ID, NOW);

    const review = harness.reviews[0];
    review.decisions = [{ proposalKey: 'proposal-1', decision: 'applied' }];
    review.generatedAt = new Date(2026, 11, 3, 8, 0, 0);
    review.finalizedAt = new Date(2026, 11, 3, 9, 0, 0);
    review.status = 'pending';
    expect(await service.getUpdates(USER_ID, NOW)).toEqual({
      hasUnread: false,
    });

    review.status = 'failed';
    expect(await service.getUpdates(USER_ID, NOW)).toEqual({
      hasUnread: false,
    });

    review.status = 'partial';
    review.content = {
      ...(review.content as Record<string, unknown>),
    };
    expect(await service.getUpdates(USER_ID, NOW)).toEqual({
      hasUnread: false,
    });
  });

  it('ignora Balanço sem conteúdo, de plano fora do plano vigente e de outro atleta', async () => {
    const cases: Array<{
      label: string;
      options: HarnessOptions;
      noActiveGoal?: boolean;
    }> = [
      {
        label: 'sem conteúdo',
        options: {
          startedAt: NOW,
          insights: [],
          reviews: [baseReview({ content: null })],
        },
      },
      {
        label: 'meta antiga',
        options: {
          startedAt: NOW,
          insights: [],
          plans: [basePlan({ goalId: 'goal-old' })],
        },
      },
      {
        label: 'plano órfão',
        options: {
          startedAt: NOW,
          insights: [],
          reviews: [baseReview({ planId: 'plan-missing' })],
        },
      },
      {
        label: 'plano de outro atleta',
        options: {
          startedAt: NOW,
          insights: [],
          plans: [basePlan({ userId: 'user-2' })],
        },
      },
      {
        label: 'revisão de outro atleta',
        options: {
          startedAt: NOW,
          insights: [],
          reviews: [baseReview({ userId: 'user-2' })],
        },
      },
      {
        label: 'meta inativa ou ausente',
        options: {
          startedAt: NOW,
          insights: [],
        },
        noActiveGoal: true,
      },
    ];

    for (const { label, options, noActiveGoal } of cases) {
      const harness = createHarness(options);
      if (noActiveGoal) {
        harness.goalRepository.findOne.mockResolvedValue(null);
      }
      const service = await buildService(harness);

      expect(await service.getUpdates(USER_ID, NOW)).toEqual(
        { hasUnread: false },
        label,
      );
    }
  });

  it('reutiliza a canonicalização do Balanço sem mudar o hash de insumo', () => {
    const input = {
      weekStart: new Date('2026-11-30T00:00:00.000Z'),
      weekEnd: new Date('2026-12-07T00:00:00.000Z'),
      plan: {
        id: PLAN_ID,
        weekStart: WEEK_START,
        focus: 'Base',
        coachNotes: 'Semana de base',
      },
      sessions: [baseSession()],
      activities: [
        baseActivity({ start_date: new Date('2026-12-01T10:00:00.000Z') }),
      ],
      goal: null,
      profile: {
        level: 'intermediate',
        recentWeeklyKm: 20,
        longestRunKm: 10,
        runsPerWeek: 3,
      },
      achievements: [],
    } as unknown as WeeklyReviewHashInput;

    expect(buildWeeklyReviewInputHash(input)).toBe(
      'a3f3952a90c0bff5f794fe0caca3fff2d4b1eddff6da5298535db69288e01024',
    );
  });

  it('acende com Insight concluído novo e com conteúdo alterado', async () => {
    const newHarness = createHarness({
      startedAt: NOW,
      reviews: [],
    });
    const newService = await buildService(newHarness);

    expect(await newService.getUpdates(USER_ID, NOW)).toEqual({
      hasUnread: true,
    });

    const changedHarness = createHarness({ reviews: [] });
    const changedService = await buildService(changedHarness);
    expect(await changedService.getUpdates(USER_ID, NOW)).toEqual({
      hasUnread: false,
    });

    changedHarness.insights[0].content = JSON.stringify({
      ...insightContent,
      summary: 'Outro resumo.',
    });

    expect(await changedService.getUpdates(USER_ID, NOW)).toEqual({
      hasUnread: true,
    });
  });

  it('não acende com Insight pendente, falho, sem conteúdo válido, de outro atleta ou com o mesmo conteúdo regerado', async () => {
    const cases: Array<{
      label: string;
      insights: Array<Record<string, unknown>>;
    }> = [
      {
        label: 'pendente',
        insights: [baseInsight({ status: 'pending' })],
      },
      {
        label: 'falho',
        insights: [baseInsight({ status: 'failed' })],
      },
      {
        label: 'conteúdo inválido',
        insights: [baseInsight({ content: 'texto sem JSON' })],
      },
      {
        label: 'JSON sem campos obrigatórios',
        insights: [baseInsight({ content: '{"summary":"x"}' })],
      },
      {
        label: 'outro atleta',
        insights: [
          baseInsight({
            activity: { id: ACTIVITY_ID, user: { id: 'user-2' } },
          }),
        ],
      },
    ];

    for (const { label, insights } of cases) {
      const harness = createHarness({
        startedAt: NOW,
        reviews: [],
        insights,
      });
      const service = await buildService(harness);

      expect(await service.getUpdates(USER_ID, NOW)).toEqual(
        { hasUnread: false },
        label,
      );
    }

    const regeneratedHarness = createHarness({ reviews: [] });
    const regeneratedService = await buildService(regeneratedHarness);
    await regeneratedService.getUpdates(USER_ID, NOW);

    regeneratedHarness.insights[0].content = JSON.stringify({
      tips: [...insightContent.tips],
      plan: insightContent.plan,
      workoutType: insightContent.workoutType,
      performance: insightContent.performance,
      summary: insightContent.summary,
    });

    expect(await regeneratedService.getUpdates(USER_ID, NOW)).toEqual({
      hasUnread: false,
    });
  });

  it('inicializa o corte no primeiro POST e marca o item enviado', async () => {
    const harness = createHarness();
    const service = await buildService(harness);

    const result = await service.markSeen(
      USER_ID,
      [{ kind: 'weekly_review', contentId: REVIEW_ID }],
      NOW,
    );

    expect(result).toEqual({ hasUnread: false });
    expect(harness.users.get(USER_ID)?.coachShortcutStartedAt).toEqual(NOW);
    expect(
      [...harness.marks.values()].some(
        (mark) =>
          mark.kind === 'weekly_review' &&
          mark.contentId === REVIEW_ID &&
          mark.userId === USER_ID,
      ),
    ).toBe(true);
  });

  it('devolve hasUnread verdadeiro após conteúdo novo ou alterado depois do baseline', async () => {
    const changedHarness = createHarness();
    const changedService = await buildService(changedHarness);
    await changedService.getUpdates(USER_ID, NOW);
    changedHarness.reviews[0].content = {
      ...(changedHarness.reviews[0].content as Record<string, unknown>),
      overview: 'Novo texto do balanço.',
    };

    expect(await changedService.getUpdates(USER_ID, NOW)).toEqual({
      hasUnread: true,
    });

    const createdHarness = createHarness({ startedAt: NOW });
    const createdService = await buildService(createdHarness);
    const newInsight = baseInsight({
      id: '0190a000-0000-7000-8000-000000000099',
      content: JSON.stringify({ ...insightContent, summary: 'Insight novo.' }),
    });
    createdHarness.insights.push(newInsight);

    expect(await createdService.getUpdates(USER_ID, NOW)).toEqual({
      hasUnread: true,
    });
  });

  it('marca vistos em lote, ignora itens de outro atleta, inexistentes e ocultos e é idempotente', async () => {
    const SECOND_INSIGHT_ID = '0190a000-0000-7000-8000-000000000010';
    const PENDING_INSIGHT_ID = '0190a000-0000-7000-8000-000000000011';
    const OTHER_INSIGHT_ID = '0190a000-0000-7000-8000-000000000012';
    const harness = createHarness({
      startedAt: NOW,
      reviews: [],
      insights: [
        baseInsight(),
        baseInsight({
          id: SECOND_INSIGHT_ID,
          content: JSON.stringify({ ...insightContent, summary: 'Segundo.' }),
        }),
        baseInsight({ id: PENDING_INSIGHT_ID, status: 'pending' }),
        baseInsight({
          id: OTHER_INSIGHT_ID,
          activity: { id: ACTIVITY_ID, user: { id: 'user-2' } },
        }),
      ],
    });
    const service = await buildService(harness);

    expect(await service.getUpdates(USER_ID, NOW)).toEqual({
      hasUnread: true,
    });

    const items = [
      { kind: 'insight' as const, contentId: INSIGHT_ID },
      { kind: 'insight' as const, contentId: SECOND_INSIGHT_ID },
      { kind: 'insight' as const, contentId: 'missing-id' },
      { kind: 'insight' as const, contentId: PENDING_INSIGHT_ID },
      { kind: 'insight' as const, contentId: OTHER_INSIGHT_ID },
      { kind: 'weekly_review' as const, contentId: INSIGHT_ID },
    ];
    const first = await service.markSeen(USER_ID, items, NOW);

    expect(first).toEqual({ hasUnread: false });
    expect(
      [...harness.marks.values()]
        .map((mark) => `${String(mark.kind)}:${String(mark.contentId)}`)
        .sort(),
    ).toEqual([`insight:${INSIGHT_ID}`, `insight:${SECOND_INSIGHT_ID}`].sort());

    const second = await service.markSeen(USER_ID, items, NOW);

    expect(second).toEqual({ hasUnread: false });
    expect(harness.marks.size).toBe(2);
  });

  it('mantém hasUnread enquanto restar conteúdo novo e zera ao marcar o último', async () => {
    const harness = createHarness();
    const service = await buildService(harness);
    await service.getUpdates(USER_ID, NOW);
    const newInsightId = '0190a000-0000-7000-8000-000000000020';
    harness.insights.push(
      baseInsight({
        id: newInsightId,
        content: JSON.stringify({ ...insightContent, summary: 'Novo.' }),
      }),
    );
    harness.reviews[0].content = {
      ...(harness.reviews[0].content as Record<string, unknown>),
      overview: 'Balanço alterado.',
    };

    expect(await service.getUpdates(USER_ID, NOW)).toEqual({
      hasUnread: true,
    });

    const afterReview = await service.markSeen(
      USER_ID,
      [{ kind: 'weekly_review', contentId: REVIEW_ID }],
      NOW,
    );
    expect(afterReview).toEqual({ hasUnread: true });

    const afterInsight = await service.markSeen(
      USER_ID,
      [{ kind: 'insight', contentId: newInsightId }],
      NOW,
    );
    expect(afterInsight).toEqual({ hasUnread: false });
  });

  it('não chama IA nem altera conteúdo, plano, propostas, decisões ou conversas', async () => {
    const harness = createHarness();
    const service = await buildService(harness);
    const before = JSON.stringify({
      plans: harness.plans,
      reviews: harness.reviews,
      activities: harness.activities,
      insights: harness.insights,
    });
    await service.getUpdates(USER_ID, NOW);
    await service.markSeen(
      USER_ID,
      [
        { kind: 'weekly_review', contentId: REVIEW_ID },
        { kind: 'insight', contentId: INSIGHT_ID },
      ],
      NOW,
    );

    expect(
      JSON.stringify({
        plans: harness.plans,
        reviews: harness.reviews,
        activities: harness.activities,
        insights: harness.insights,
      }),
    ).toBe(before);
    expect(harness.reviewRepository.save).not.toHaveBeenCalled();
    expect(harness.planRepository.save).not.toHaveBeenCalled();
    expect(harness.activityRepository.save).not.toHaveBeenCalled();
    expect(harness.insightRepository.save).not.toHaveBeenCalled();
  });
});
