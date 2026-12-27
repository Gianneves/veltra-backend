import { BadRequestException } from '@nestjs/common';
import type {
  AthleteProfile,
  RecentForm,
} from 'src/training-plans/athlete-profile.service';
import { emptyTrainingPattern } from 'src/training-plans/training-pattern';
import {
  calculateVdot,
  resolveThreeKmEquivalent,
} from 'src/training-plans/recent-evidence';
import {
  GOAL_ASSESSMENT_FALLBACK_SUMMARY,
  GOAL_ASSESSMENT_FALLBACK_SUMMARY_UNDER_12,
  applyAssessmentChoices,
  evaluateGoalAssessment,
  validateAssessmentChoices,
  type GoalAssessmentDraft,
} from './goal-assessment';

function recentForm(overrides: Partial<RecentForm> = {}): RecentForm {
  return {
    windowStart: '2026-08-30T03:00:00.000Z',
    windowEnd: '2026-09-20T03:00:00.000Z',
    weeks: 3,
    hasData: false,
    runs: 0,
    weeklyKm: 0,
    peakWeeklyKm: 0,
    runsPerWeek: 0,
    longestKm: 0,
    ...overrides,
  };
}

function profile(overrides: Partial<AthleteProfile> = {}): AthleteProfile {
  return {
    level: 'beginner',
    hasData: false,
    recentWeeklyKm: 0,
    peakWeeklyKm: 0,
    typicalWeeklyKm: 0,
    longestRunKm: 0,
    runsPerWeek: 0,
    pattern: emptyTrainingPattern(),
    recentForm: recentForm(),
    recentBestEfforts: [],
    recentLongest90dKm: 0,
    referenceLongestKm: 0,
    ...overrides,
  };
}

function draft(
  overrides: Partial<GoalAssessmentDraft> = {},
): GoalAssessmentDraft {
  return {
    title: 'Meia maratona',
    targetDistance: 10000,
    targetDate: '2026-12-20T12:00:00.000Z',
    discipline: 'Rua',
    threeKmTime: 1200,
    ...overrides,
  };
}

describe('goal-assessment', () => {
  it('mantém o fallback padrão com a redação de teste de 3 km', () => {
    expect(GOAL_ASSESSMENT_FALLBACK_SUMMARY).toBe(
      'Não consegui analisar sua Meta agora. Apliquei as verificações de segurança; o teste de 3 km será criado e o Plano será gerado depois que você concluir e enviar essa corrida.',
    );
    expect(GOAL_ASSESSMENT_FALLBACK_SUMMARY).not.toContain('base conservadora');
  });

  it('usa a variante do fallback abaixo de 12 anos sem prometer teste de 3 km', () => {
    expect(GOAL_ASSESSMENT_FALLBACK_SUMMARY_UNDER_12).toBe(
      'Não consegui analisar sua Meta agora. Apliquei as verificações de segurança e você pode salvar sua Meta normalmente. Como sua idade não permite o teste de 3 km, o Plano conservador será gerado direto.',
    );
    expect(GOAL_ASSESSMENT_FALLBACK_SUMMARY_UNDER_12).not.toContain(
      'será criado',
    );
    expect(GOAL_ASSESSMENT_FALLBACK_SUMMARY_UNDER_12).not.toContain(
      'depois que',
    );
  });

  it('não emite BENCHMARK_INCONSISTENT nem declaredBenchmark e mantém tempo-alvo, maior corrida e dias', () => {
    const equivalent = resolveThreeKmEquivalent(calculateVdot(5, 1500))!;
    const effort = {
      distanceKm: 5,
      timeSeconds: 1500,
      paceSecondsPerKm: 300,
      source: 'laps' as const,
      achievedAt: '2026-09-10T12:00:00.000Z',
    };
    const p = profile({
      level: 'beginner',
      recentBestEfforts: [effort],
      recentLongest90dRun: {
        distanceKm: 10,
        timeSeconds: 3300,
        achievedAt: '2026-09-10T12:00:00.000Z',
      },
    });
    const predictedTime = Math.round(367.2 * 10);

    const result = evaluateGoalAssessment({
      draft: draft({
        threeKmTime: Math.ceil(equivalent * 0.95) - 1,
        targetTime: Math.round(predictedTime * 0.95),
        longestRunDistance: 13000,
        runDays: ['Seg', 'Ter', 'Qua', 'Qui', 'Sex'],
        longRunDay: 'Sáb',
      }),
      profile: p,
      weeksToGoal: 6,
    });

    const codes = result.inconsistencies.map((item) => item.code);
    expect(codes).not.toContain('BENCHMARK_INCONSISTENT');
    expect(codes).toContain('RACE_TARGET_AGGRESSIVE');
    expect(codes).toContain('LONGEST_RUN_DECLARED');
    expect(codes).toContain('TRAINING_DAYS');
    expect(result.evidence.declaredBenchmark).toBeNull();
    const context = JSON.parse(result.context) as {
      meta: { benchmark3KmSegundos: unknown };
    };
    expect(context.meta.benchmark3KmSegundos).toBeNull();

    const verified = evaluateGoalAssessment({
      draft: draft({
        threeKmTime: Math.ceil(equivalent * 0.95) - 1,
        threeKmVerifiedAt: '2026-09-15T12:00:00.000Z',
      }),
      profile: p,
      weeksToGoal: 12,
    });
    expect(
      verified.inconsistencies.some(
        (item) => item.code === 'BENCHMARK_INCONSISTENT',
      ),
    ).toBe(false);
    expect(verified.evidence.declaredBenchmark).toBeNull();
    expect(verified.evidence.verifiedBenchmark).toMatchObject({
      timeSeconds: Math.ceil(equivalent * 0.95) - 1,
      verifiedAt: '2026-09-15T12:00:00.000Z',
    });
  });

  it('separa tempo-alvo agressivo e improvável com tempo realista', () => {
    const p = profile({ level: 'beginner' });
    // Fallback beginner: intervalo 340, limiar 360, meta prevista 367,2 s/km.
    const predictedTime = Math.round(367.2 * 10);
    const aggressive = evaluateGoalAssessment({
      draft: draft({
        targetDistance: 10000,
        targetTime: Math.round(predictedTime * 0.95),
      }),
      profile: p,
      weeksToGoal: 6,
    });
    const aggressiveItem = aggressive.inconsistencies.find(
      (item) => item.code === 'RACE_TARGET_AGGRESSIVE',
    );
    expect(aggressiveItem).toBeDefined();
    expect(aggressiveItem?.message).toContain('agressivo');
    expect(aggressiveItem?.message).toContain('6 semanas');
    expect(
      Number(
        (aggressiveItem?.conservative as { targetTime?: number }).targetTime,
      ),
    ).toBeGreaterThan(Math.round(predictedTime * 0.95));

    const improbable = evaluateGoalAssessment({
      draft: draft({
        targetDistance: 10000,
        targetTime: Math.round(predictedTime * 0.88),
      }),
      profile: p,
      weeksToGoal: 6,
    });
    const improbableItem = improbable.inconsistencies.find(
      (item) => item.code === 'RACE_TARGET_IMPROBABLE',
    );
    expect(improbableItem).toBeDefined();
    expect(improbableItem?.message).toContain('improvável');
  });

  it('detecta maior corrida declarada acima de 25%', () => {
    const p = profile({
      recentLongest90dKm: 10,
      recentLongest90dRun: {
        distanceKm: 10,
        timeSeconds: 3300,
        achievedAt: '2026-09-10T12:00:00.000Z',
      },
    });

    const exact = evaluateGoalAssessment({
      draft: draft({ longestRunDistance: 12500 }),
      profile: p,
      weeksToGoal: 12,
    });
    expect(
      exact.inconsistencies.some(
        (item) => item.code === 'LONGEST_RUN_DECLARED',
      ),
    ).toBe(false);

    const over = evaluateGoalAssessment({
      draft: draft({
        longestRunDistance: 13000,
        longestRunTime: 4000,
      }),
      profile: p,
      weeksToGoal: 12,
    });
    const item = over.inconsistencies.find(
      (item) => item.code === 'LONGEST_RUN_DECLARED',
    );
    expect(item).toBeDefined();
    expect(item?.declared).toMatchObject({ longestRunDistance: 13000 });
    expect(item?.conservative).toEqual({
      longestRunDistance: 10000,
      longestRunTime: 3300,
    });
    expect(item?.message).toContain('10,0 km');
  });

  it('aplica os dois limites de dias e preserva o longão em ordem da semana', () => {
    const withHistory = profile({
      level: 'novice',
      recentForm: recentForm({
        hasData: true,
        runs: 9,
        runsPerWeek: 2.4,
      }),
    });

    const days = ['Seg', 'Ter', 'Qui', 'Sáb'];
    const over = evaluateGoalAssessment({
      draft: draft({ runDays: days, longRunDay: 'Sáb' }),
      profile: withHistory,
      weeksToGoal: 12,
    });
    const item = over.inconsistencies.find(
      (entry) => entry.code === 'TRAINING_DAYS',
    );
    expect(item).toBeDefined();
    expect(item?.message).toContain('sugiro 3 dias');
    expect(item?.conservative).toEqual({
      daysPerWeek: 3,
      runDays: ['Seg', 'Ter', 'Sáb'],
    });

    const within = evaluateGoalAssessment({
      draft: draft({
        runDays: ['Seg', 'Ter', 'Sáb'],
        longRunDay: 'Sáb',
      }),
      profile: withHistory,
      weeksToGoal: 12,
    });
    expect(
      within.inconsistencies.some((entry) => entry.code === 'TRAINING_DAYS'),
    ).toBe(false);

    const noEvidence = profile({
      level: 'advanced',
      recentForm: recentForm({ hasData: false }),
    });
    const noEvidenceOver = evaluateGoalAssessment({
      draft: draft({
        runDays: ['Seg', 'Ter', 'Qua', 'Qui', 'Sex'],
        longRunDay: 'Sáb',
      }),
      profile: noEvidence,
      weeksToGoal: 12,
    });
    const noEvidenceItem = noEvidenceOver.inconsistencies.find(
      (entry) => entry.code === 'TRAINING_DAYS',
    );
    expect(noEvidenceItem).toBeDefined();
    expect(noEvidenceItem?.message).toContain('sugiro 4 dias');
    expect(
      (noEvidenceItem?.conservative as { daysPerWeek: number }).daysPerWeek,
    ).toBe(4);
  });

  it('conta só os dias escolhidos e não injeta o longão fora deles', () => {
    const p = profile({
      level: 'novice',
      recentForm: recentForm({ hasData: true, runs: 9, runsPerWeek: 2.4 }),
    });

    const notCounted = evaluateGoalAssessment({
      draft: draft({
        runDays: ['Seg', 'Ter', 'Qui'],
        longRunDay: 'Sáb',
      }),
      profile: p,
      weeksToGoal: 12,
    });
    expect(
      notCounted.inconsistencies.some((item) => item.code === 'TRAINING_DAYS'),
    ).toBe(false);

    const over = evaluateGoalAssessment({
      draft: draft({
        runDays: ['Seg', 'Ter', 'Qui', 'Sex'],
        longRunDay: 'Sáb',
      }),
      profile: p,
      weeksToGoal: 12,
    });
    const item = over.inconsistencies.find(
      (entry) => entry.code === 'TRAINING_DAYS',
    );
    expect(item?.conservative).toEqual({
      daysPerWeek: 3,
      runDays: ['Seg', 'Ter', 'Qui'],
    });
  });

  it('aplica conservador por padrão, respeita keep e rejeita escolha inválida', () => {
    const assessment = {
      evidence: {
        recentBestEfforts: [],
        recentForm: null,
        declaredBenchmark: null,
        verifiedBenchmark: null,
        declaredLongestRun: { distanceKm: 20, timeSeconds: null },
        demonstratedLongestRun: null,
        level: 'beginner' as const,
        weeksToGoal: 12,
      },
      context: '{}',
      inconsistencies: [
        {
          code: 'LONGEST_RUN_DECLARED' as const,
          message: 'longest run',
          declared: { longestRunDistance: 13000 },
          conservative: { longestRunDistance: 10000 },
        },
        {
          code: 'TRAINING_DAYS' as const,
          message: 'days',
          declared: { daysPerWeek: 5 },
          conservative: { daysPerWeek: 4 },
        },
      ],
    };
    const original = draft({ longestRunDistance: 13000, daysPerWeek: 5 });

    const conservative = applyAssessmentChoices(
      original,
      assessment.inconsistencies,
      [],
    );
    expect(conservative.longestRunDistance).toBe(10000);
    expect(conservative.daysPerWeek).toBe(4);

    const kept = applyAssessmentChoices(original, assessment.inconsistencies, [
      { code: 'LONGEST_RUN_DECLARED', choice: 'keep' },
    ]);
    expect(kept.longestRunDistance).toBe(13000);
    expect(kept.daysPerWeek).toBe(4);

    expect(() =>
      validateAssessmentChoices([{ code: 'UNKNOWN', choice: 'keep' }]),
    ).toThrow(BadRequestException);
    expect(() =>
      validateAssessmentChoices([
        { code: 'BENCHMARK_INCONSISTENT', choice: 'keep' },
      ]),
    ).toThrow(BadRequestException);
    expect(() =>
      validateAssessmentChoices([{ code: 'TRAINING_DAYS', choice: 'other' }]),
    ).toThrow(BadRequestException);
  });
});
