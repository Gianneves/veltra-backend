import type { Activity } from 'src/activities/entities/activity.entity';
import type { RecentBestEffort } from 'src/training-plans/recent-evidence';
import {
  RECENT_ACTIVITY_ABSENT,
  buildRecentActivitySummary,
} from './recent-activity-summary';

const NOW = new Date(2026, 11, 26, 12, 0, 0);

function run(overrides: Partial<Activity> = {}): Activity {
  return {
    id: `activity-${Math.random()}`,
    activityStravaId: Math.floor(Math.random() * 100000),
    elapsed_time: 3400,
    moving_time: 3300,
    name: 'Corrida',
    type: 'Run',
    sport_type: 'Run',
    distance: 10000,
    start_date_local: new Date(2026, 11, 20, 7, 0, 0),
    ...overrides,
  } as Activity;
}

function localIso(year: number, month: number, day: number): string {
  return new Date(year, month - 1, day, 12, 0, 0).toISOString();
}

describe('buildRecentActivitySummary', () => {
  it('monta o resumo rico com FC, elevação, cadência, esforço relativo, voltas e Melhores tempos recentes', () => {
    const activity = run({
      name: 'Longão de domingo',
      distance: 10000,
      moving_time: 3300,
      average_heartrate: 152,
      max_heartrate: 176,
      total_elevation_gain: 85,
      average_cadence: 178,
      suffer_score: 142,
      laps: [
        {
          distance: 2000,
          moving_time: 650,
          elapsed_time: 650,
        },
        {
          distance: 3000,
          moving_time: 990,
          elapsed_time: 990,
        },
      ],
    });
    const profile = {
      recentBestEfforts: [
        {
          distanceKm: 5,
          timeSeconds: 1700,
          paceSecondsPerKm: 340,
          source: 'laps' as const,
          achievedAt: localIso(2026, 11, 1),
        },
      ],
    };

    const summary = buildRecentActivitySummary({
      activities: [activity],
      profile,
      now: NOW,
    });

    expect(summary.corridas).toHaveLength(1);
    expect(summary.corridas[0]).toMatchObject({
      data: '2026-12-20',
      nome: 'Longão de domingo',
      distanciaKm: 10,
      tempoSegundos: 3300,
      paceSegKm: 330,
      fcMedia: 152,
      fcMaxima: 176,
      elevacaoM: 85,
      cadencia: 178,
      esforcoRelativo: 142,
    });
    expect(summary.corridas[0].voltas).toEqual({
      quantidade: 2,
      itens: [
        { distanciaKm: 2, tempoSegundos: 650, paceSegKm: 325 },
        { distanciaKm: 3, tempoSegundos: 990, paceSegKm: 330 },
      ],
    });
    expect(summary.melhoresTemposRecentes).toEqual([
      {
        origem: 'laps',
        distanciaKm: 5,
        tempoSegundos: 1700,
        paceSegKm: 340,
        data: '2026-11-01',
      },
    ]);
  });

  it('marca campos ausentes como ausente sem usar zero ou favorável', () => {
    const activity = run({
      distance: 8000,
      moving_time: 2800,
      laps: [{ distance: 0, moving_time: 100, elapsed_time: 100 }],
    });
    const empty = run({
      id: 'empty',
      activityStravaId: 2,
      name: ' ',
      distance: 0,
      moving_time: 0,
      start_date_local: new Date(2026, 11, 19, 7, 0, 0),
    });

    const summary = buildRecentActivitySummary({
      activities: [activity, empty],
      profile: {
        recentBestEfforts: [
          {
            distanceKm: 3,
            timeSeconds: 960,
            paceSecondsPerKm: 320,
            source: 'benchmark',
            achievedAt: null,
          },
        ],
      },
      now: NOW,
    });

    const item = summary.corridas[0];
    expect(item.fcMedia).toBe(RECENT_ACTIVITY_ABSENT);
    expect(item.fcMaxima).toBe(RECENT_ACTIVITY_ABSENT);
    expect(item.elevacaoM).toBe(RECENT_ACTIVITY_ABSENT);
    expect(item.cadencia).toBe(RECENT_ACTIVITY_ABSENT);
    expect(item.esforcoRelativo).toBe(RECENT_ACTIVITY_ABSENT);
    expect(item.voltas).toBe(RECENT_ACTIVITY_ABSENT);
    expect(RECENT_ACTIVITY_ABSENT).toBe('ausente');

    const withoutBasics = summary.corridas[1];
    expect(withoutBasics.nome).toBe(RECENT_ACTIVITY_ABSENT);
    expect(withoutBasics.distanciaKm).toBe(RECENT_ACTIVITY_ABSENT);
    expect(withoutBasics.tempoSegundos).toBe(RECENT_ACTIVITY_ABSENT);
    expect(withoutBasics.paceSegKm).toBe(RECENT_ACTIVITY_ABSENT);
    expect(summary.melhoresTemposRecentes[0].data).toBe(RECENT_ACTIVITY_ABSENT);

    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain('null');
    expect(serialized).not.toMatch(/leve|favorável/i);
  });

  it('filtra corridas de 90 dias, descarta outras modalidades e limita a 10 corridas', () => {
    const recent = Array.from({ length: 12 }, (_, index) => {
      const date = new Date(NOW);
      date.setDate(date.getDate() - index);
      date.setHours(7, 0, 0, 0);
      return run({
        id: `recent-${index}`,
        activityStravaId: index + 1,
        name: `Corrida ${index}`,
        start_date_local: date,
        start_date: date,
      });
    });
    const oldDate = new Date(NOW);
    oldDate.setDate(oldDate.getDate() - 91);
    const old = run({
      id: 'old',
      activityStravaId: 100,
      name: 'Antiga',
      start_date_local: oldDate,
      start_date: oldDate,
    });
    const ride = run({
      id: 'ride',
      activityStravaId: 101,
      name: 'Pedal',
      type: 'Ride',
      sport_type: 'Ride',
      start_date_local: new Date(2026, 11, 25, 8, 0, 0),
      start_date: new Date(2026, 11, 25, 8, 0, 0),
    });
    const mixed = run({
      id: 'mixed',
      activityStravaId: 102,
      name: 'Misto',
      type: 'Run',
      sport_type: 'Ride',
      start_date_local: new Date(2026, 11, 25, 9, 0, 0),
      start_date: new Date(2026, 11, 25, 9, 0, 0),
    });

    const summary = buildRecentActivitySummary({
      activities: [...recent, old, ride, mixed],
      profile: { recentBestEfforts: [] },
      now: NOW,
    });

    expect(summary.corridas).toHaveLength(10);
    expect(summary.corridas[0].nome).toBe('Corrida 0');
    expect(summary.corridas[9].nome).toBe('Corrida 9');
    expect(summary.corridas.map((item) => item.nome)).not.toContain('Antiga');
    expect(summary.corridas.map((item) => item.nome)).not.toContain('Pedal');
    expect(summary.corridas.map((item) => item.nome)).not.toContain('Misto');
  });

  it('mapeia origem laps, corrida_inteira e benchmark', () => {
    const efforts: RecentBestEffort[] = [
      {
        distanceKm: 5,
        timeSeconds: 1700,
        paceSecondsPerKm: 340,
        source: 'laps',
        achievedAt: localIso(2026, 11, 1),
      },
      {
        distanceKm: 10,
        timeSeconds: 3600,
        paceSecondsPerKm: 360,
        source: 'activity',
        achievedAt: localIso(2026, 10, 20),
      },
      {
        distanceKm: 3,
        timeSeconds: 960,
        paceSecondsPerKm: 320,
        source: 'benchmark',
        achievedAt: localIso(2026, 11, 15),
      },
    ];

    const summary = buildRecentActivitySummary({
      activities: [run()],
      profile: { recentBestEfforts: efforts },
      now: NOW,
    });

    expect(summary.melhoresTemposRecentes).toEqual([
      {
        origem: 'laps',
        distanciaKm: 5,
        tempoSegundos: 1700,
        paceSegKm: 340,
        data: '2026-11-01',
      },
      {
        origem: 'corrida_inteira',
        distanciaKm: 10,
        tempoSegundos: 3600,
        paceSegKm: 360,
        data: '2026-10-20',
      },
      {
        origem: 'benchmark',
        distanciaKm: 3,
        tempoSegundos: 960,
        paceSegKm: 320,
        data: '2026-11-15',
      },
    ]);

    const withoutProfile = buildRecentActivitySummary({
      activities: [
        run({
          id: 'with-laps',
          activityStravaId: 1,
          distance: 10000,
          moving_time: 3500,
          laps: [
            {
              distance: 5000,
              moving_time: 1700,
              elapsed_time: 1700,
            },
          ],
        }),
        run({
          id: 'without-laps',
          activityStravaId: 2,
          distance: 10000,
          moving_time: 3600,
          laps: [],
        }),
      ],
      now: NOW,
    });

    const origins = new Set(
      withoutProfile.melhoresTemposRecentes.map((effort) => effort.origem),
    );
    expect(origins.has('laps')).toBe(true);
    expect(origins.has('corrida_inteira')).toBe(true);
  });
});
