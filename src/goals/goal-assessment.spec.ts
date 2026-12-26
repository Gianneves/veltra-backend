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
  it('detecta Benchmark inconsistente só acima de 5%', () => {
    const equivalent = resolveThreeKmEquivalent(calculateVdot(5, 1500))!;
    const effort = {
      distanceKm: 5,
      timeSeconds: 1500,
      paceSecondsPerKm: 300,
      source: 'laps' as const,
      achievedAt: '2026-09-10T12:00:00.000Z',
    };
    const p = profile({
      level: 'novice',
      recentForm: recentForm({ hasData: true, runs: 9, runsPerWeek: 3 }),
      recentBestEfforts: [effort],
    });

    const borderline = evaluateGoalAssessment({
      draft: draft({ threeKmTime: Math.ceil(equivalent * 0.95) }),
      profile: p,
      weeksToGoal: 12,
    });
    expect(
      borderline.inconsistencies.some(
        (item) => item.code === 'BENCHMARK_INCONSISTENT',
      ),
    ).toBe(false);

    const fast = evaluateGoalAssessment({
      draft: draft({ threeKmTime: Math.ceil(equivalent * 0.95) - 1 }),
      profile: p,
      weeksToGoal: 12,
    });
    const benchmark = fast.inconsistencies.find(
      (item) => item.code === 'BENCHMARK_INCONSISTENT',
    );
    expect(benchmark).toBeDefined();
    expect(benchmark?.conservative).toEqual({
      threeKmTime: Math.round(equivalent),
    });
    expect(benchmark?.message).toContain('Seu Benchmark de 3 km');
    expect(benchmark?.message).toContain('Sessão de benchmark');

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

  it('não promete Sessão de benchmark ao avançado que mantém o Benchmark', () => {
    const equivalent = resolveThreeKmEquivalent(calculateVdot(5, 1500))!;
    const p = profile({
      level: 'advanced',
      recentForm: recentForm({
        hasData: true,
        runs: 12,
        runsPerWeek: 4,
      }),
      recentBestEfforts: [
        {
          distanceKm: 5,
          timeSeconds: 1500,
          paceSecondsPerKm: 300,
          source: 'laps',
          achievedAt: '2026-09-10T12:00:00.000Z',
        },
      ],
    });

    const result = evaluateGoalAssessment({
      draft: draft({ threeKmTime: Math.ceil(equivalent * 0.95) - 1 }),
      profile: p,
      weeksToGoal: 12,
    });
    const item = result.inconsistencies.find(
      (entry) => entry.code === 'BENCHMARK_INCONSISTENT',
    );

    expect(item).toBeDefined();
    expect(item?.message).not.toContain('Sessão de benchmark');
  });

  it('aplica conservador por padrão, respeita keep e rejeita escolha inválida', () => {
    const assessment = {
      evidence: {
        recentBestEfforts: [],
        recentForm: null,
        declaredBenchmark: { timeSeconds: 900 },
        verifiedBenchmark: null,
        declaredLongestRun: { distanceKm: 20, timeSeconds: null },
        demonstratedLongestRun: null,
        level: 'beginner' as const,
        weeksToGoal: 12,
      },
      context: '{}',
      inconsistencies: [
        {
          code: 'BENCHMARK_INCONSISTENT' as const,
          message: 'benchmark',
          declared: { threeKmTime: 900 },
          conservative: { threeKmTime: 1200 },
        },
        {
          code: 'TRAINING_DAYS' as const,
          message: 'days',
          declared: { daysPerWeek: 5 },
          conservative: { daysPerWeek: 4 },
        },
      ],
    };
    const original = draft({ threeKmTime: 900, daysPerWeek: 5 });

    const conservative = applyAssessmentChoices(
      original,
      assessment.inconsistencies,
      [],
    );
    expect(conservative.threeKmTime).toBe(1200);
    expect(conservative.daysPerWeek).toBe(4);

    const kept = applyAssessmentChoices(original, assessment.inconsistencies, [
      { code: 'BENCHMARK_INCONSISTENT', choice: 'keep' },
    ]);
    expect(kept.threeKmTime).toBe(900);
    expect(kept.daysPerWeek).toBe(4);

    expect(() =>
      validateAssessmentChoices([{ code: 'UNKNOWN', choice: 'keep' }]),
    ).toThrow(BadRequestException);
    expect(() =>
      validateAssessmentChoices([{ code: 'TRAINING_DAYS', choice: 'other' }]),
    ).toThrow(BadRequestException);
  });
});
