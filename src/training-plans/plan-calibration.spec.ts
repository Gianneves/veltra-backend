import 'reflect-metadata';
import { getMetadataArgsStorage } from 'typeorm';
import { PlanCalibration } from './entities/plan-calibration.entity';
import { TrainingPlan } from './entities/training-plan.entity';
import {
  CALIBRATION_NOT_ENOUGH_EVIDENCE_PLAN_MESSAGE,
  applyCalibrationAgePolicy,
  applyCalibrationDiffToPlan,
  buildCalibrationInputHash,
  buildCalibrationMissingEvidence,
  buildPlanCalibrationContent,
  hasCalibrationEvidence,
  isCalibrationTargetSession,
  type CalibrationSessionLike,
  type PlanCalibrationPaces,
  type PlanCalibrationWeekDiff,
} from './plan-calibration';

describe('PlanCalibration', () => {
  it('define plan_calibrations com UUID v7, planId único e FK em cascata', () => {
    const metadata = getMetadataArgsStorage();

    const table = metadata.tables.find(
      (item) => item.target === PlanCalibration,
    );
    expect(table?.name).toBe('plan_calibrations');

    const columns = metadata.columns
      .filter((item) => item.target === PlanCalibration)
      .map((item) => item.propertyName);
    expect(columns).toEqual(
      expect.arrayContaining([
        'id',
        'userId',
        'planId',
        'weekStart',
        'status',
        'content',
        'inputHash',
        'generatedAt',
        'finalizedAt',
        'decidedAt',
        'decisionReason',
        'createdAt',
        'updatedAt',
      ]),
    );

    const statusColumn = metadata.columns.find(
      (item) =>
        item.target === PlanCalibration && item.propertyName === 'status',
    );
    expect(statusColumn?.options.type).toBe('varchar');

    const contentColumn = metadata.columns.find(
      (item) =>
        item.target === PlanCalibration && item.propertyName === 'content',
    );
    expect(contentColumn?.options.type).toBe('jsonb');
    expect(contentColumn?.options.nullable).toBe(true);

    const uniquePlanIndex = metadata.indices.find(
      (item) =>
        item.target === PlanCalibration &&
        item.name === 'UQ_plan_calibrations_planId',
    );
    expect(uniquePlanIndex).toBeDefined();
    expect(uniquePlanIndex?.unique).toBe(true);
    expect(uniquePlanIndex?.columns).toEqual(['planId']);

    const userStatusIndex = metadata.indices.find(
      (item) =>
        item.target === PlanCalibration &&
        item.name === 'IDX_plan_calibrations_user_status',
    );
    expect(userStatusIndex?.unique).toBeFalsy();
    expect(userStatusIndex?.columns).toEqual(['userId', 'status']);

    const planRelation = metadata.relations.find(
      (item) => item.target === PlanCalibration && item.propertyName === 'plan',
    );
    expect(planRelation?.relationType).toBe('many-to-one');
    expect(planRelation?.type).toBeInstanceOf(Function);
    expect((planRelation?.type as () => unknown)()).toBe(TrainingPlan);
    expect(planRelation?.options.onDelete).toBe('CASCADE');
  });

  it('gera UUID v7 no BeforeInsert', () => {
    const calibration = new PlanCalibration();
    calibration.generateId();

    expect(calibration.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });
});

function session(
  id: string,
  overrides: Partial<CalibrationSessionLike> = {},
): CalibrationSessionLike {
  return {
    id,
    day: 'Seg',
    dayOrder: 0,
    type: 'easy',
    plannedDistance: 5000,
    plannedPace: 380,
    notes: 'Corrida leve',
    completed: false,
    ...overrides,
  };
}

describe('plan-calibration helper', () => {
  const now = new Date(2026, 8, 16, 12, 0, 0); // qua, 16/09/2026 local
  const weekOneStart = '2026-09-07'; // seg, semana 1
  const weekTwo = { weekStart: '2026-09-14', frozenAt: null };

  it('seleciona só sessões alvo e exclui semana 1, passado, concluídas e semanas congeladas', () => {
    const mondayPast = session('w2-past', { day: 'Seg', dayOrder: 0 });
    const wednesdayToday = session('w2-today', { day: 'Qua', dayOrder: 2 });
    const fridayFuture = session('w2-future', { day: 'Sex', dayOrder: 4 });
    const completed = session('w2-completed', {
      day: 'Qui',
      dayOrder: 3,
      completed: true,
    });
    const rest = session('w2-rest', { day: 'Ter', dayOrder: 1, type: 'rest' });

    expect(
      isCalibrationTargetSession(weekTwo, wednesdayToday, weekOneStart, now),
    ).toBe(true);
    expect(
      isCalibrationTargetSession(weekTwo, fridayFuture, weekOneStart, now),
    ).toBe(true);
    expect(
      isCalibrationTargetSession(weekTwo, mondayPast, weekOneStart, now),
    ).toBe(false);
    expect(
      isCalibrationTargetSession(weekTwo, completed, weekOneStart, now),
    ).toBe(false);
    expect(isCalibrationTargetSession(weekTwo, rest, weekOneStart, now)).toBe(
      false,
    );

    // Semana 1, semana anterior e plano congelado ficam de fora.
    const weekOne = { weekStart: '2026-09-07', frozenAt: null };
    expect(
      isCalibrationTargetSession(weekOne, fridayFuture, weekOneStart, now),
    ).toBe(false);
    const pastPlan = { weekStart: '2026-08-31', frozenAt: null };
    expect(
      isCalibrationTargetSession(pastPlan, fridayFuture, weekOneStart, now),
    ).toBe(false);
    const frozenPlan = {
      weekStart: '2026-09-14',
      frozenAt: new Date(2026, 8, 15, 10, 0, 0),
    };
    expect(
      isCalibrationTargetSession(frozenPlan, fridayFuture, weekOneStart, now),
    ).toBe(false);
  });

  it('reconhece evidência por Benchmark concluído ou duas sessões concluídas', () => {
    const empty = buildCalibrationMissingEvidence([]);
    expect(hasCalibrationEvidence([])).toBe(false);
    expect(empty).toEqual({
      benchmarkCompleted: false,
      completedSessions: 0,
      requiredSessions: 2,
    });

    const oneSession = [session('s1', { type: 'easy', completed: true })];
    expect(hasCalibrationEvidence(oneSession)).toBe(false);
    expect(buildCalibrationMissingEvidence(oneSession).completedSessions).toBe(
      1,
    );

    const benchmark = [
      session('s1', { type: 'benchmark', completed: true }),
      session('s2', { type: 'easy', completed: false }),
      session('rest', { type: 'rest', completed: false }),
    ];
    expect(hasCalibrationEvidence(benchmark)).toBe(true);
    expect(buildCalibrationMissingEvidence(benchmark)).toEqual({
      benchmarkCompleted: true,
      completedSessions: 1,
      requiredSessions: 2,
    });

    const twoSessions = [
      session('s1', { type: 'easy', completed: true }),
      session('s2', { type: 'interval', completed: true }),
      session('rest', { type: 'rest', completed: true }),
    ];
    expect(hasCalibrationEvidence(twoSessions)).toBe(true);
    expect(buildCalibrationMissingEvidence(twoSessions).completedSessions).toBe(
      2,
    );
  });

  it('exige duas sessões não-descanso concluídas na semana 1 para plano novo', () => {
    const benchmarkOnly = [
      session('bench', { type: 'benchmark', completed: true }),
      session('rest', { type: 'rest', completed: true }),
    ];
    expect(
      hasCalibrationEvidence(benchmarkOnly, { benchmarkBeforePlan: true }),
    ).toBe(false);

    const benchmarkAndOneSession = [
      session('bench', { type: 'benchmark', completed: true }),
      session('s1', { type: 'easy', completed: true }),
    ];
    expect(
      hasCalibrationEvidence(benchmarkAndOneSession, {
        benchmarkBeforePlan: true,
      }),
    ).toBe(false);

    const oneSession = [
      session('s1', { type: 'easy', completed: true }),
      session('rest', { type: 'rest', completed: true }),
    ];
    expect(
      hasCalibrationEvidence(oneSession, { benchmarkBeforePlan: true }),
    ).toBe(false);

    const twoSessions = [
      session('s1', { type: 'easy', completed: true }),
      session('s2', { type: 'interval', completed: true }),
      session('rest', { type: 'rest', completed: true }),
    ];
    expect(
      hasCalibrationEvidence(twoSessions, { benchmarkBeforePlan: true }),
    ).toBe(true);
    expect(
      buildCalibrationMissingEvidence(twoSessions, {
        benchmarkBeforePlan: true,
      }),
    ).toEqual({
      benchmarkCompleted: true,
      completedSessions: 2,
      requiredSessions: 2,
    });
  });

  it('mantém a regra F07 para plano legado', () => {
    const benchmarkOnly = [
      session('bench', { type: 'benchmark', completed: true }),
      session('rest', { type: 'rest', completed: true }),
    ];
    expect(
      hasCalibrationEvidence(benchmarkOnly, { benchmarkBeforePlan: false }),
    ).toBe(true);
    expect(
      buildCalibrationMissingEvidence(benchmarkOnly, {
        benchmarkBeforePlan: false,
      }),
    ).toEqual({
      benchmarkCompleted: true,
      completedSessions: 1,
      requiredSessions: 2,
    });

    const oneSession = [session('s1', { type: 'easy', completed: true })];
    expect(
      hasCalibrationEvidence(oneSession, { benchmarkBeforePlan: false }),
    ).toBe(false);
    expect(
      buildCalibrationMissingEvidence(oneSession, {
        benchmarkBeforePlan: false,
      }),
    ).toEqual({
      benchmarkCompleted: false,
      completedSessions: 1,
      requiredSessions: 2,
    });
  });

  it('devolve missingEvidence com benchmarkCompleted verdadeiro no plano novo', () => {
    expect(
      buildCalibrationMissingEvidence([], { benchmarkBeforePlan: true }),
    ).toEqual({
      benchmarkCompleted: true,
      completedSessions: 0,
      requiredSessions: 2,
    });
    expect(
      buildCalibrationMissingEvidence(
        [session('s1', { type: 'easy', completed: true })],
        { benchmarkBeforePlan: true },
      ),
    ).toEqual({
      benchmarkCompleted: true,
      completedSessions: 1,
      requiredSessions: 2,
    });
    expect(CALIBRATION_NOT_ENOUGH_EVIDENCE_PLAN_MESSAGE).toBe(
      'Ainda não dá para calibrar esta semana. Falta concluir pelo menos duas sessões do plano. Quando houver essa evidência, a Calibração do plano aparece aqui.',
    );
  });

  it('monta diff de paces, volume, longão e qualidade preservando dia e tipo', () => {
    const beforePaces: PlanCalibrationPaces = {
      easy: 380,
      recovery: 420,
      threshold: 350,
      interval: 330,
      rep: 310,
      goal: 345,
    };
    const afterPaces: PlanCalibrationPaces = {
      easy: 370,
      recovery: 410,
      threshold: 340,
      interval: 320,
      rep: 300,
      goal: 335,
    };
    const weekOnePlan = {
      weekStart: '2026-09-07',
      sessions: [
        session('w1-easy', { plannedDistance: 5000, plannedPace: 380 }),
      ],
    };
    const weekTwoPlan = {
      weekStart: '2026-09-14',
      frozenAt: null,
      sessions: [
        session('w2-easy-today', {
          day: 'Qua',
          dayOrder: 2,
          type: 'easy',
          plannedDistance: 6000,
          plannedPace: 380,
          notes: 'leve antiga',
        }),
        session('w2-long', {
          day: 'Sáb',
          dayOrder: 5,
          type: 'long_run',
          plannedDistance: 12000,
          plannedPace: 380,
          notes: 'longão antigo',
        }),
        session('w2-completed', {
          day: 'Ter',
          dayOrder: 1,
          type: 'interval',
          completed: true,
          plannedDistance: 8000,
          plannedPace: 330,
          notes: 'concluída',
        }),
      ],
    };
    const weekThreeFrozen = {
      weekStart: '2026-09-21',
      frozenAt: new Date(2026, 8, 20, 10, 0, 0),
      sessions: [
        session('w3-frozen', {
          day: 'Sex',
          dayOrder: 4,
          type: 'easy',
          plannedDistance: 5000,
        }),
      ],
    };

    const content = buildPlanCalibrationContent({
      weekOneStart,
      now,
      pacesBefore: beforePaces,
      pacesAfter: afterPaces,
      plans: [weekOnePlan, weekTwoPlan, weekThreeFrozen],
      proposed: {
        // Tenta trocar dia/tipo: o helper preserva os da sessão original.
        'w2-easy-today': {
          day: 'Sex',
          type: 'tempo',
          plannedDistance: 6400,
          plannedPace: 370,
          notes: 'leve nova',
        },
        'w2-long': {
          day: 'Sáb',
          type: 'long_run',
          plannedDistance: 13000,
          plannedPace: 370,
          notes: 'longão novo',
        },
        'w2-completed': {
          day: 'Ter',
          type: 'interval',
          plannedDistance: 1000,
          plannedPace: 200,
          notes: 'não pode entrar',
        },
      },
    });

    expect(content.changes.paces).toEqual({
      before: beforePaces,
      after: afterPaces,
    });
    expect(content.changes.weeks).toHaveLength(1);
    const week = content.changes.weeks[0];
    expect(week.weekStart).toBe('2026-09-14');
    expect(week.plannedKmBefore).toBe(26);
    expect(week.plannedKmAfter).toBe(27.4);
    expect(week.longRunKmBefore).toBe(12);
    expect(week.longRunKmAfter).toBe(13);
    expect(week.sessions).toHaveLength(2);

    const easyDiff = week.sessions.find(
      (item) => item.sessionId === 'w2-easy-today',
    )!;
    expect(easyDiff.day).toBe('Qua');
    expect(easyDiff.type).toBe('easy');
    expect(easyDiff.before).toEqual({
      type: 'easy',
      day: 'Qua',
      plannedDistance: 6000,
      plannedPace: 380,
      notes: 'leve antiga',
    });
    expect(easyDiff.after).toEqual({
      type: 'easy',
      day: 'Qua',
      plannedDistance: 6400,
      plannedPace: 370,
      notes: 'leve nova',
    });
    expect(easyDiff.changes).toEqual({
      plannedDistance: 6400,
      plannedPace: 370,
      notes: 'leve nova',
    });

    const longDiff = week.sessions.find(
      (item) => item.sessionId === 'w2-long',
    )!;
    expect(longDiff.changes).toEqual({
      plannedDistance: 13000,
      plannedPace: 370,
      notes: 'longão novo',
    });
  });

  it('aplica política de idade e guarda de salto no diff', () => {
    const sessions = [
      { ...session('long', { type: 'long_run', plannedDistance: 14000 }) },
      { ...session('easy', { type: 'easy', plannedDistance: 8000 }) },
      { ...session('race', { type: 'race', plannedDistance: 42000 }) },
    ];

    const adjusted = applyCalibrationAgePolicy(sessions, {
      guardReferenceKm: 10,
      ageMaxLongRunKm: 6,
      ageMaxWeeklyKm: 20,
    });

    expect(adjusted).not.toBe(sessions);
    expect(adjusted[0]).not.toBe(sessions[0]);
    expect(sessions[0].plannedDistance).toBe(14000);
    expect(adjusted[0].plannedDistance).toBeLessThanOrEqual(6000);
    const weeklyNonRaceTotal = adjusted
      .filter((item) => item.type !== 'race')
      .reduce((sum, item) => sum + item.plannedDistance, 0);
    expect(weeklyNonRaceTotal).toBeLessThanOrEqual(20000);
    // `race` não é cortada pela guarda nem pelo encaixe de volume.
    expect(adjusted[2].plannedDistance).toBe(42000);
  });

  it('aplica o diff preservando campos não alterados e mantém notas fora do diff', () => {
    const matchedAt = new Date(2026, 8, 10, 10, 0, 0);
    const original: Array<CalibrationSessionLike & Record<string, unknown>> = [
      {
        ...session('w2-a', {
          day: 'Qua',
          dayOrder: 2,
          type: 'easy',
          plannedDistance: 6000,
          plannedPace: 380,
          notes: 'nota original',
          completed: false,
        }),
        planId: 'plan-w2',
        activityId: 'act-1',
        actualDistance: 6100,
        actualPace: 375,
        actualMovingTime: 2288,
        matchScore: 0.9,
        matchMethod: 'auto',
        matchedAt,
        adjusted: true,
        adjustmentNote: 'ajuste',
      },
      session('w2-b', {
        day: 'Sex',
        dayOrder: 4,
        type: 'tempo',
        plannedDistance: 5000,
        plannedPace: 350,
        notes: 'antiga',
      }),
      session('w2-rest', {
        day: 'Dom',
        dayOrder: 6,
        type: 'rest',
        plannedDistance: 0,
        plannedPace: 0,
        notes: 'descanso',
      }),
    ];
    const weekDiff: PlanCalibrationWeekDiff = {
      weekStart: '2026-09-14',
      plannedKmBefore: 11,
      plannedKmAfter: 12.4,
      longRunKmBefore: 0,
      longRunKmAfter: 0,
      sessions: [
        {
          sessionId: 'w2-a',
          day: 'Qua',
          type: 'easy',
          before: {
            type: 'easy',
            day: 'Qua',
            plannedDistance: 6000,
            plannedPace: 380,
            notes: 'nota original',
          },
          after: {
            type: 'easy',
            day: 'Qua',
            plannedDistance: 6400,
            plannedPace: 370,
            notes: 'nota original',
          },
          changes: { plannedDistance: 6400, plannedPace: 370 },
        },
        {
          sessionId: 'w2-b',
          day: 'Sex',
          type: 'tempo',
          before: {
            type: 'tempo',
            day: 'Sex',
            plannedDistance: 5000,
            plannedPace: 350,
            notes: 'antiga',
          },
          after: {
            type: 'tempo',
            day: 'Sex',
            plannedDistance: 5000,
            plannedPace: 350,
            notes: 'nova',
          },
          changes: { notes: 'nova' },
        },
      ],
    };

    const result = applyCalibrationDiffToPlan(
      { weekStart: '2026-09-14', frozenAt: null },
      original,
      weekDiff,
    );

    expect(result.sessions).toHaveLength(3);
    expect(result.sessions.find((item) => item.id === 'w2-a')).toMatchObject({
      planId: 'plan-w2',
      day: 'Qua',
      dayOrder: 2,
      type: 'easy',
      completed: false,
      activityId: 'act-1',
      actualDistance: 6100,
      actualPace: 375,
      actualMovingTime: 2288,
      matchScore: 0.9,
      matchMethod: 'auto',
      matchedAt,
      adjusted: true,
      adjustmentNote: 'ajuste',
      plannedDistance: 6400,
      plannedPace: 370,
      notes: 'nota original',
    });
    expect(result.sessions.find((item) => item.id === 'w2-b')).toMatchObject({
      plannedDistance: 5000,
      plannedPace: 350,
      notes: 'nova',
    });
    expect(result.sessions.find((item) => item.id === 'w2-rest')).toMatchObject(
      { plannedDistance: 0, plannedPace: 0, notes: 'descanso' },
    );
    expect(result.changedSessions.map((item) => item.id).sort()).toEqual([
      'w2-a',
      'w2-b',
    ]);
    expect(result.missingSessionIds).toEqual([]);
    expect(result.plannedWeeklyKm).toBe(6400 + 5000);
    // As sessões originais não são mutadas.
    expect(original[0].plannedDistance).toBe(6000);
    expect(original[0].notes).toBe('nota original');
  });

  it('aplica idade e guarda de salto no estado final sem tocar em semana 1, passado, concluídas ou congeladas', () => {
    const thursday = new Date(2026, 8, 17, 12, 0, 0); // qui, 17/09/2026
    const weekOneStart = '2026-09-07';
    const weekOnePlan = {
      weekStart: '2026-09-07',
      frozenAt: null,
      sessions: [
        session('w1', {
          completed: true,
          plannedDistance: 5000,
          plannedPace: 380,
        }),
      ],
    };
    const past = session('w2-past', {
      day: 'Seg',
      dayOrder: 0,
      plannedDistance: 5000,
      plannedPace: 380,
      notes: 'passado',
    });
    const completed = session('w2-completed', {
      day: 'Ter',
      dayOrder: 1,
      type: 'interval',
      completed: true,
      plannedDistance: 7000,
      plannedPace: 330,
      notes: 'feito',
    });
    const rest = session('w2-rest', {
      day: 'Qua',
      dayOrder: 2,
      type: 'rest',
      plannedDistance: 0,
      plannedPace: 0,
    });
    const race = session('w2-race', {
      day: 'Dom',
      dayOrder: 6,
      type: 'race',
      plannedDistance: 10000,
      plannedPace: 300,
      notes: 'prova',
    });
    const easy = session('w2-easy', {
      day: 'Qui',
      dayOrder: 3,
      type: 'easy',
      plannedDistance: 9000,
      plannedPace: 380,
      notes: 'leve',
    });
    const longRun = session('w2-long', {
      day: 'Sáb',
      dayOrder: 5,
      type: 'long_run',
      plannedDistance: 18000,
      plannedPace: 400,
      notes: 'longão',
    });
    const weekTwoPlan = {
      weekStart: '2026-09-14',
      frozenAt: null,
      sessions: [past, completed, rest, easy, race, longRun],
    };
    const frozenPlan = {
      weekStart: '2026-09-21',
      frozenAt: new Date(2026, 8, 19, 10, 0, 0),
      sessions: [
        session('w3', {
          day: 'Sex',
          dayOrder: 4,
          type: 'easy',
          plannedDistance: 5000,
          plannedPace: 380,
          notes: 'congelada',
        }),
      ],
    };
    const policy = {
      guardReferenceKm: 8,
      ageMaxLongRunKm: 6,
      ageMaxWeeklyKm: 20,
    };
    const proposedSessions = applyCalibrationAgePolicy(
      [
        { ...easy, plannedDistance: 9000, plannedPace: 370 },
        { ...longRun, plannedDistance: 18000, plannedPace: 390 },
      ],
      policy,
    );
    const proposed = new Map([
      [
        'w2-easy',
        {
          day: 'Qui',
          type: 'easy',
          plannedDistance: proposedSessions[0].plannedDistance,
          plannedPace: 370,
          notes: 'leve nova',
        },
      ],
      [
        'w2-long',
        {
          day: 'Sáb',
          type: 'long_run',
          plannedDistance: proposedSessions[1].plannedDistance,
          plannedPace: 390,
          notes: 'longão novo',
        },
      ],
    ]);
    const content = buildPlanCalibrationContent({
      weekOneStart,
      now: thursday,
      pacesBefore: {
        easy: 380,
        recovery: 420,
        threshold: 350,
        interval: 330,
        rep: 310,
        goal: 345,
      },
      pacesAfter: {
        easy: 370,
        recovery: 410,
        threshold: 340,
        interval: 320,
        rep: 300,
        goal: 335,
      },
      plans: [weekOnePlan, weekTwoPlan, frozenPlan],
      proposed,
    });

    expect(content.changes.weeks).toHaveLength(1);
    const weekDiff = content.changes.weeks[0];
    const result = applyCalibrationDiffToPlan(
      weekTwoPlan,
      weekTwoPlan.sessions,
      weekDiff,
    );

    const appliedLong = result.sessions.find((item) => item.id === 'w2-long')!;
    expect(appliedLong.plannedDistance).toBeLessThanOrEqual(6000);
    expect(appliedLong.plannedPace).toBe(390);
    expect(appliedLong.notes).toBe('longão novo');
    const appliedEasy = result.sessions.find((item) => item.id === 'w2-easy')!;
    expect(appliedEasy.plannedPace).toBe(370);
    expect(appliedEasy.notes).toBe('leve nova');

    for (const untouched of ['w2-past', 'w2-completed', 'w2-rest', 'w2-race']) {
      const original = weekTwoPlan.sessions.find(
        (item) => item.id === untouched,
      )!;
      expect(result.sessions.find((item) => item.id === untouched)).toEqual(
        original,
      );
    }
    expect(weekOnePlan.sessions[0]).toMatchObject({
      plannedDistance: 5000,
      plannedPace: 380,
      completed: true,
    });
    expect(result.plannedWeeklyKm).toBe(
      result.sessions
        .filter((item) => item.type !== 'rest')
        .reduce((sum, item) => sum + item.plannedDistance, 0),
    );

    const frozenResult = applyCalibrationDiffToPlan(
      frozenPlan,
      frozenPlan.sessions,
      weekDiff,
    );
    expect(frozenResult.sessions).toEqual(frozenPlan.sessions);
    expect(frozenResult.changedSessions).toEqual([]);

    expect(proposedSessions[1].plannedDistance).toBeLessThanOrEqual(6000);
  });

  it('gera resumo determinístico em pt-BR', () => {
    const input = {
      weekOneStart,
      now,
      pacesBefore: {
        easy: 380,
        recovery: 420,
        threshold: 350,
        interval: 330,
        rep: 310,
        goal: 345,
      },
      pacesAfter: {
        easy: 370,
        recovery: 410,
        threshold: 340,
        interval: 320,
        rep: 300,
        goal: 335,
      },
      plans: [
        {
          weekStart: '2026-09-07',
          sessions: [session('w1')],
        },
        {
          weekStart: '2026-09-14',
          sessions: [
            session('w2', {
              day: 'Qua',
              dayOrder: 2,
              plannedDistance: 5000,
            }),
          ],
        },
      ],
      proposed: {
        w2: {
          day: 'Qua',
          type: 'easy',
          plannedDistance: 6000,
          plannedPace: 370,
          notes: 'Corrida leve',
        },
      },
    };

    const first = buildPlanCalibrationContent(input);
    const second = buildPlanCalibrationContent(input);

    expect(first.summary).toBe(second.summary);
    expect(first.summary).toBe(
      'Sua Calibração do plano está pronta: 1 sessão em 1 semana futura será ajustada com a evidência atual, incluindo os paces. A semana 1, dias passados e sessões concluídas ficam como estão.',
    );

    const unchanged = buildPlanCalibrationContent({
      ...input,
      pacesAfter: input.pacesBefore,
      proposed: {
        w2: {
          day: 'Qua',
          type: 'easy',
          plannedDistance: 5000,
          plannedPace: 380,
          notes: 'Corrida leve',
        },
      },
    });
    expect(unchanged.changes.weeks).toEqual([]);
    expect(unchanged.summary).toBe(
      'Sua Calibração do plano está pronta: o plano atual já está alinhado à sua evidência e nenhuma sessão futura precisa mudar.',
    );
  });

  it('hash canônico muda com Meta, evidência, semana 1, plano futuro e política e permanece estável com o mesmo insumo', () => {
    const base = {
      goal: { id: 'goal-1', targetDate: '2026-12-06', targetDistance: 10000 },
      profile: { level: 'intermediate', recentWeeklyKm: 40 },
      weekOne: {
        weekStart: '2026-09-07',
        sessions: [
          session('w1', {
            type: 'benchmark',
            completed: true,
            activityId: 'act-1',
          }),
        ],
        activities: [{ id: 'act-1', distance: 6500 }],
      },
      futurePlans: [
        {
          weekStart: '2026-09-14',
          frozenAt: null,
          sessions: [
            session('w2', {
              day: 'Qua',
              dayOrder: 2,
              plannedDistance: 6000,
            }),
          ],
        },
      ],
      policy: { age: 34, maxWeeklyKm: null },
      now,
    };

    const baseHash = buildCalibrationInputHash(base);
    expect(baseHash).toMatch(/^[0-9a-f]{64}$/);
    expect(buildCalibrationInputHash(base)).toBe(baseHash);

    // Ordem das chaves dos objetos não muda o hash canônico.
    expect(
      buildCalibrationInputHash({
        policy: { maxWeeklyKm: null, age: 34 },
        futurePlans: [
          {
            sessions: [
              session('w2', {
                day: 'Qua',
                dayOrder: 2,
                plannedDistance: 6000,
              }),
            ],
            frozenAt: null,
            weekStart: '2026-09-14',
          },
        ],
        weekOne: {
          activities: [{ distance: 6500, id: 'act-1' }],
          sessions: [
            session('w1', {
              type: 'benchmark',
              completed: true,
              activityId: 'act-1',
            }),
          ],
          weekStart: '2026-09-07',
        },
        profile: { recentWeeklyKm: 40, level: 'intermediate' },
        goal: { targetDistance: 10000, targetDate: '2026-12-06', id: 'goal-1' },
        now,
      }),
    ).toBe(baseHash);

    expect(
      buildCalibrationInputHash({
        ...base,
        goal: { ...base.goal, targetDate: '2026-12-13' },
      }),
    ).not.toBe(baseHash);
    expect(
      buildCalibrationInputHash({
        ...base,
        profile: { ...base.profile, recentWeeklyKm: 42 },
      }),
    ).not.toBe(baseHash);
    expect(
      buildCalibrationInputHash({
        ...base,
        weekOne: {
          ...base.weekOne,
          sessions: [session('w1', { type: 'benchmark', completed: true })],
        },
      }),
    ).not.toBe(baseHash);
    expect(
      buildCalibrationInputHash({
        ...base,
        weekOne: {
          ...base.weekOne,
          activities: [{ id: 'act-1', distance: 7000 }],
        },
      }),
    ).not.toBe(baseHash);
    expect(
      buildCalibrationInputHash({
        ...base,
        futurePlans: [
          {
            ...base.futurePlans[0],
            sessions: [
              session('w2', {
                day: 'Qua',
                dayOrder: 2,
                plannedDistance: 6200,
              }),
            ],
          },
        ],
      }),
    ).not.toBe(baseHash);
    expect(
      buildCalibrationInputHash({
        ...base,
        policy: { age: 34, maxWeeklyKm: 20 },
      }),
    ).not.toBe(baseHash);

    // Quando a sessão futura deixa de ser alvo pelo passar do dia, o hash muda.
    const afterSessionDay = new Date(2026, 8, 18, 12, 0, 0);
    expect(
      buildCalibrationInputHash({ ...base, now: afterSessionDay }),
    ).not.toBe(baseHash);
  });
});
