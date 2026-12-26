import {
  benchmarkCompositionForAge,
  buildVolumePlanModel,
  capSessionDistanceMeters,
  fitSessionsToWeeklyCap,
  isDeloadWeek,
  longRunCapFor,
  peakWeeklyVolumeFor,
  resolvePhase,
  singleSessionGuardCapKm,
  singleSessionReferenceLongestKm,
} from './plan-methodology';

describe('plan-methodology', () => {
  it('resolve fases com taper nas duas últimas semanas e encurta base para experientes', () => {
    expect(resolvePhase(0, 12, false)).toBe('base');
    expect(resolvePhase(1, 12, true)).toBe('build');
    expect(resolvePhase(9, 12, true)).toBe('peak');
    expect(resolvePhase(10, 12, true)).toBe('taper');
    expect(resolvePhase(11, 12, true)).toBe('taper');
  });

  it('aplica teto efetivo, crescimento de 10%, 5% após deload e 0% na primeira semana', () => {
    const model = buildVolumePlanModel({
      raceKm: 42.195,
      level: 'intermediate',
      totalWeeks: 12,
      hasRecentForm: true,
      recentWeeklyKm: 30,
      demonstratedPeakWeeklyKm: 50,
      patternLongKm: 14,
      recentLongest90dKm: 16,
    });

    expect(model.tablePeakKm).toBe(65);
    expect(model.longRunCapKm).toBe(32);
    expect(model.longStartKm).toBe(14);
    // Teto efetivo: pico demonstrado + 10% = 55, abaixo da tabela (65).
    expect(model.weeklyCeilingKm).toBeCloseTo(55, 5);
    expect(model.weeklyKm[0]).toBeCloseTo(30, 5);
    expect(model.longKm[0]).toBeCloseTo(14, 5);
    expect(model.weeklyKm[1]).toBeCloseTo(33, 5);
    expect(model.longKm[1]).toBeCloseTo(15.4, 5);
    expect(model.weeklyKm[2]).toBeCloseTo(36.3, 5);

    // Deload a 72%.
    expect(isDeloadWeek(3, 12)).toBe(true);
    expect(model.weeklyKm[3]).toBeCloseTo(36.3 * 0.72, 5);
    // Reentrada após deload cresce 5% sobre o pico anterior.
    expect(model.weeklyKm[4]).toBeCloseTo(36.3 * 1.05, 5);
  });

  it('aplica taper de 2 semanas cortando 41–60% do pico sem zerar o longão', () => {
    const model = buildVolumePlanModel({
      raceKm: 42.195,
      level: 'intermediate',
      totalWeeks: 12,
      hasRecentForm: true,
      recentWeeklyKm: 40,
      demonstratedPeakWeeklyKm: 45,
      patternLongKm: 20,
      recentLongest90dKm: 20,
    });

    const peak = model.weeklyKm[9];
    const penultimate = model.weeklyKm[10];
    const last = model.weeklyKm[11];
    expect(penultimate).toBeCloseTo(peak * 0.75, 5);
    expect(last).toBeCloseTo(peak * 0.55, 5);

    const lastCut = 1 - last / peak;
    expect(lastCut).toBeGreaterThanOrEqual(0.41);
    expect(lastCut).toBeLessThanOrEqual(0.6);
    expect(model.longKm[10]).toBeGreaterThan(0);
    expect(model.longKm[11]).toBeGreaterThan(0);
    expect(model.longKm[11]).toBeLessThanOrEqual(model.longRunCapKm);
  });

  it('sem forma recente usa fallback conservador e respeita tetos de idade e nível', () => {
    const beginner = buildVolumePlanModel({
      raceKm: 10,
      level: 'beginner',
      totalWeeks: 6,
      hasRecentForm: false,
      recentWeeklyKm: 0,
      demonstratedPeakWeeklyKm: 0,
      patternLongKm: 0,
      recentLongest90dKm: 0,
    });
    expect(beginner.tablePeakKm).toBe(25);
    expect(beginner.fallbackWeeklyKm).toBe(12.5);
    expect(beginner.longStartKm).toBe(5);
    expect(beginner.weeklyKm[0]).toBeCloseTo(12.5 * 0.7, 5);
    for (let index = 1; index < beginner.weeklyKm.length; index++) {
      expect(beginner.weeklyKm[index]).toBeLessThanOrEqual(
        beginner.weeklyKm[index - 1] * 1.1 + 1e-9,
      );
    }

    expect(peakWeeklyVolumeFor(10, 'advanced', 12)).toBe(20);
    expect(longRunCapFor(10, 'advanced', 12)).toBe(6);
    expect(peakWeeklyVolumeFor(10, 'advanced', 60)).toBe(36);
    expect(longRunCapFor(10, 'advanced', 60)).toBe(16.2);
  });

  it('limita sessão única pela guarda de salto e pelo teto de idade', () => {
    expect(
      singleSessionReferenceLongestKm({
        longest30dKm: 12,
        longest90dKm: 18,
        longStartKm: 8,
      }),
    ).toBe(12);
    expect(
      singleSessionReferenceLongestKm({
        longest30dKm: 0,
        longest90dKm: 18,
        longStartKm: 8,
      }),
    ).toBe(18);
    expect(
      singleSessionReferenceLongestKm({
        longest30dKm: 0,
        longest90dKm: 0,
        longStartKm: 8,
      }),
    ).toBe(8);

    expect(singleSessionGuardCapKm(12)).toBeCloseTo(13.2, 5);
    expect(singleSessionGuardCapKm(12, 10)).toBe(10);

    expect(
      capSessionDistanceMeters(15000, {
        type: 'long_run',
        referenceLongestKm: 12,
      }),
    ).toBe(13200);
    expect(
      capSessionDistanceMeters(15000, {
        type: 'long_run',
        referenceLongestKm: 12,
        ageMaxLongRunKm: 10,
      }),
    ).toBe(10000);
    expect(
      capSessionDistanceMeters(42195, {
        type: 'race',
        referenceLongestKm: 12,
      }),
    ).toBe(42195);
    expect(
      capSessionDistanceMeters(6500, {
        type: 'benchmark',
        referenceLongestKm: 5,
      }),
    ).toBe(6500);
  });

  it('encaixa o volume semanal nos pisos e preserva a Sessão de benchmark', () => {
    const sessions = [
      { type: 'easy', plannedDistance: 5000 },
      { type: 'recovery', plannedDistance: 4000 },
      { type: 'long_run', plannedDistance: 8000 },
      { type: 'interval', plannedDistance: 5000 },
      { type: 'benchmark', plannedDistance: 6500 },
    ];

    fitSessionsToWeeklyCap(sessions, 20);

    expect(
      sessions.reduce((sum, session) => sum + session.plannedDistance, 0),
    ).toBe(20000);
    expect(sessions[0].plannedDistance).toBe(2000);
    expect(sessions[1].plannedDistance).toBe(2000);
    expect(sessions[2].plannedDistance).toBeGreaterThanOrEqual(4800);
    expect(sessions[3].plannedDistance).toBeGreaterThanOrEqual(4500);
    expect(sessions[4].plannedDistance).toBe(6500);
  });

  it('compõe a Sessão de benchmark por idade', () => {
    expect(benchmarkCompositionForAge()).toEqual({
      warmupKm: 2,
      strongKm: 3,
      cooldownKm: 1.5,
      totalKm: 6.5,
    });
    expect(benchmarkCompositionForAge(14)).toMatchObject({ totalKm: 6.5 });
    expect(benchmarkCompositionForAge(12)).toEqual({
      warmupKm: 1,
      strongKm: 3,
      cooldownKm: 0.5,
      totalKm: 4.5,
    });
    expect(benchmarkCompositionForAge(13)?.totalKm).toBe(4.5);
    expect(benchmarkCompositionForAge(11)).toBeNull();
  });
});
