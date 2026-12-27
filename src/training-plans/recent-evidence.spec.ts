import type { Activity } from 'src/activities/entities/activity.entity';
import {
  BENCHMARK_RETRY_NOTE,
  assessBenchmarkConsistency,
  buildRecentBestEfforts,
  buildRecentEvidence,
  calculateVdot,
  derivePacesFromEvidence,
  extractBenchmarkThreeKm,
  fallbackPacesForLevel,
  paceAtVdotFraction,
  resolvePlanPaces,
  resolveThreeKmEquivalent,
  solveTimeForVdot,
} from './recent-evidence';

const NOW = new Date('2026-09-19T12:00:00.000Z');

function makeActivity(overrides: Partial<Activity> = {}): Activity {
  return {
    id: `activity-${Math.random().toString(36).slice(2, 8)}`,
    activityStravaId: 1,
    elapsed_time: 1800,
    moving_time: 1800,
    name: 'Corrida',
    type: 'Run',
    sport_type: 'Run',
    distance: 6000,
    start_date: new Date('2026-09-10T12:00:00.000Z'),
    start_date_local: new Date('2026-09-10T12:00:00.000Z'),
    ...overrides,
  } as Activity;
}

describe('recent-evidence', () => {
  it('extrai o melhor trecho contíguo de voltas com a última volta proporcional e cai na corrida inteira sem voltas válidas', () => {
    const withLaps = makeActivity({
      distance: 4000,
      moving_time: 1320,
      laps: [
        { distance: 2000, moving_time: 600, elapsed_time: 600 },
        { distance: 2000, moving_time: 720, elapsed_time: 720 },
      ],
    });
    const withoutLaps = makeActivity({
      distance: 5000,
      moving_time: 1750,
      laps: [
        { distance: 0, moving_time: 0, elapsed_time: 0 },
        { distance: 3000, moving_time: 0, elapsed_time: 0 },
      ],
    });

    const efforts = buildRecentBestEfforts([withLaps, withoutLaps], NOW);
    const threeKm = efforts.find((effort) => effort.distanceKm === 3);
    const fiveKm = efforts.find((effort) => effort.distanceKm === 5);

    // 2 km em 600 s + 1 km proporcional no pace de 360 s/km = 960 s.
    expect(threeKm).toMatchObject({
      distanceKm: 3,
      timeSeconds: 960,
      source: 'laps',
    });
    expect(threeKm?.achievedAt).toBe('2026-09-10T12:00:00.000Z');

    // Corrida de 5 km sem voltas válidas usa a corrida inteira (pace 350).
    expect(fiveKm).toMatchObject({
      distanceKm: 5,
      timeSeconds: 1750,
      source: 'activity',
    });
  });

  it('descarta corridas e trechos com pace fora de 150–600 s/km e mantém o melhor tempo por distância', () => {
    const tooFast = makeActivity({
      distance: 10000,
      moving_time: 1000, // 100 s/km
    });
    const tooSlow = makeActivity({
      distance: 10000,
      moving_time: 6200, // 620 s/km
    });
    const slower = makeActivity({
      distance: 5000,
      moving_time: 2000, // 400 s/km
    });
    const faster = makeActivity({
      distance: 5000,
      moving_time: 1750, // 350 s/km
    });
    const oldRun = makeActivity({
      distance: 5000,
      moving_time: 1500,
      start_date: new Date('2026-05-01T12:00:00.000Z'),
      start_date_local: new Date('2026-05-01T12:00:00.000Z'),
    });

    const efforts = buildRecentBestEfforts(
      [tooFast, tooSlow, slower, faster, oldRun],
      NOW,
    );

    expect(efforts.map((effort) => effort.distanceKm)).toEqual([3, 5]);
    const fiveKm = efforts.find((effort) => effort.distanceKm === 5);
    expect(fiveKm?.timeSeconds).toBe(1750);
    expect(efforts.every((effort) => effort.timeSeconds > 0)).toBe(true);
  });

  it('deriva paces E/M/T/I/R/G do maior VDOT com os clamps e pisos de distância', () => {
    const vdot = calculateVdot(5, 1200);
    expect(vdot).toBeGreaterThan(45);
    expect(vdot).toBeLessThan(60);

    const paces = derivePacesFromEvidence({
      efforts: [
        {
          distanceKm: 5,
          timeSeconds: 1200,
          paceSecondsPerKm: 240,
          source: 'laps',
          achievedAt: null,
        },
      ],
      level: 'intermediate',
      targetDistanceMeters: 10000,
      totalWeeks: 10,
    });

    expect(paces).not.toBeNull();
    const p = paces!.paces;
    expect(p.easy).toBeGreaterThan(p.threshold);
    expect(p.threshold).toBeGreaterThan(p.interval);
    expect(p.interval).toBeGreaterThan(p.rep);
    expect(p.recovery).toBeGreaterThan(p.easy);
    expect(p.easy).toBeGreaterThanOrEqual(300);
    expect(p.easy).toBeLessThanOrEqual(520);
    expect(p.recovery).toBeGreaterThanOrEqual(320);
    expect(p.recovery).toBeLessThanOrEqual(540);
    expect(p.threshold).toBeGreaterThanOrEqual(160);
    expect(p.threshold).toBeLessThanOrEqual(470);
    expect(p.interval).toBeGreaterThanOrEqual(150);
    expect(p.interval).toBeLessThanOrEqual(430);
    expect(p.rep).toBeGreaterThanOrEqual(150);
    expect(p.rep).toBeLessThanOrEqual(400);
    expect(p.goal).toBeGreaterThanOrEqual(p.interval + 5);
    expect(p.goal).toBeLessThanOrEqual(p.threshold + 120);

    // O pace leve demonstrado mais lento prevalece, respeitando o clamp.
    const slowerEasy = derivePacesFromEvidence({
      efforts: [
        {
          distanceKm: 5,
          timeSeconds: 1200,
          paceSecondsPerKm: 240,
          source: 'laps',
          achievedAt: null,
        },
      ],
      level: 'intermediate',
      targetDistanceMeters: 10000,
      totalWeeks: 10,
      easyPaceDemonstrated: 560,
    });
    expect(slowerEasy?.paces.easy).toBe(520);

    // Muito rápido satura os clamps mínimos.
    expect(paceAtVdotFraction(90, 0.98)).toBeLessThan(150);
  });

  it('resolve o tempo equivalente de 3 km e detecta Benchmark mais de 5% mais rápido', () => {
    const vdot = calculateVdot(10, 3000);
    const equivalent = resolveThreeKmEquivalent(vdot)!;
    expect(calculateVdot(3, equivalent)).toBeCloseTo(vdot, 3);
    expect(solveTimeForVdot(10, vdot)).toBeCloseTo(3000, 1);

    expect(
      assessBenchmarkConsistency(equivalent * 0.95, equivalent).inconsistent,
    ).toBe(false);
    expect(
      assessBenchmarkConsistency(equivalent * 0.949, equivalent).inconsistent,
    ).toBe(true);
    expect(
      assessBenchmarkConsistency(equivalent, equivalent).inconsistent,
    ).toBe(false);
  });

  it('avalia tempo-alvo com o pace previsto do VDOT e mantém o veredito por nível', () => {
    const effort = {
      distanceKm: 10,
      timeSeconds: 3000, // 300 s/km
      paceSecondsPerKm: 300,
      source: 'laps' as const,
      achievedAt: null,
    };
    const base = derivePacesFromEvidence({
      efforts: [effort],
      level: 'intermediate',
      targetDistanceMeters: 10000,
      totalWeeks: 12,
    })!;
    const predictedTime = solveTimeForVdot(10, calculateVdot(10, 3000))!;

    const realistic = derivePacesFromEvidence({
      efforts: [effort],
      level: 'intermediate',
      targetDistanceMeters: 10000,
      targetTime: Math.round(predictedTime * 0.98),
      totalWeeks: 12,
    })!;
    expect(realistic.assessment?.verdict).toBe('realista');
    expect(realistic.paces.goal).toBeGreaterThanOrEqual(
      base.paces.interval + 5,
    );

    const aggressive = derivePacesFromEvidence({
      efforts: [effort],
      level: 'intermediate',
      targetDistanceMeters: 10000,
      targetTime: Math.round(predictedTime * 0.95),
      totalWeeks: 12,
    })!;
    expect(aggressive.assessment?.verdict).toBe('agressiva');
    expect(aggressive.paces.goal).toBeGreaterThan(
      aggressive.assessment!.targetPace,
    );
  });

  it('inclui o Benchmark verificado como evidência e respeita o fallback conservador por nível', () => {
    const evidence = buildRecentEvidence([], NOW, {
      timeSeconds: 900,
      verifiedAt: '2026-09-15T10:00:00.000Z',
    });
    expect(evidence.bestEfforts).toEqual([
      {
        distanceKm: 3,
        timeSeconds: 900,
        paceSecondsPerKm: 300,
        source: 'benchmark',
        achievedAt: '2026-09-15T10:00:00.000Z',
      },
    ]);

    const resolved = resolvePlanPaces({
      level: 'intermediate',
      targetDistanceMeters: 10000,
      totalWeeks: 8,
      recentFormHasData: false,
      runBestEfforts: [],
      verifiedBenchmark: { timeSeconds: 900 },
    });
    expect(resolved.source).toBe('evidence');

    const fallback = fallbackPacesForLevel('novice', {
      targetDistanceMeters: 10000,
      totalWeeks: 8,
    });
    expect(fallback.paces.interval).toBe(320);
    expect(fallback.paces.threshold).toBe(339);
    expect(fallback.paces.easy).toBe(404);
    expect(fallback.paces.recovery).toBe(424);
    expect(fallback.paces.rep).toBe(305);
    expect(fallback.paces.goal).toBeGreaterThan(fallback.paces.interval);
  });

  it('extrai o trecho de 3 km da Sessão de benchmark entre 2,85 e 3,15 km', () => {
    const withLaps = makeActivity({
      distance: 6500,
      moving_time: 2400,
      laps: [
        { distance: 2000, moving_time: 700, elapsed_time: 700 },
        { distance: 2000, moving_time: 600, elapsed_time: 600 },
        { distance: 1100, moving_time: 330, elapsed_time: 330 },
        { distance: 1400, moving_time: 770, elapsed_time: 770 },
      ],
    });
    expect(extractBenchmarkThreeKm(withLaps)).toEqual({
      timeSeconds: 900,
      source: 'laps',
    });

    const wholeActivity = makeActivity({
      distance: 2900,
      moving_time: 870,
      laps: [],
    });
    expect(extractBenchmarkThreeKm(wholeActivity)).toEqual({
      timeSeconds: 900,
      source: 'activity',
    });

    const tooFar = makeActivity({
      distance: 3500,
      moving_time: 1050,
      laps: [],
    });
    expect(extractBenchmarkThreeKm(tooFar)).toBeNull();

    const invalidPace = makeActivity({
      distance: 3000,
      moving_time: 300,
      laps: [],
    });
    expect(extractBenchmarkThreeKm(invalidPace)).toBeNull();
  });

  it('orienta repetir o teste de 3 km com a redação de referência na nota de repetição', () => {
    expect(BENCHMARK_RETRY_NOTE).toBe(
      'Não encontrei o trecho de 3 km na sua corrida. Registre a volta de 3 km e repita o teste de 3 km para eu gerar seu Plano.',
    );
  });
});
