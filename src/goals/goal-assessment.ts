import { BadRequestException } from '@nestjs/common';
import type { AthleteProfile } from 'src/training-plans/athlete-profile.service';
import { formatRaceTime } from 'src/training-plans/race-target';
import {
  assessBenchmarkConsistency,
  resolvePlanPaces,
  resolveThreeKmEquivalent,
  selectReferencePerformance,
  type RecentBestEffort,
} from 'src/training-plans/recent-evidence';

export const GOAL_ASSESSMENT_FALLBACK_SUMMARY =
  'Não consegui analisar sua Meta agora. Apliquei as verificações de segurança e vou gerar o plano com uma base conservadora. Você pode tentar novamente mais tarde.';

export const ASSESSMENT_CODES = [
  'BENCHMARK_INCONSISTENT',
  'RACE_TARGET_AGGRESSIVE',
  'RACE_TARGET_IMPROBABLE',
  'LONGEST_RUN_DECLARED',
  'TRAINING_DAYS',
] as const;

export type AssessmentCode = (typeof ASSESSMENT_CODES)[number];
export type AssessmentChoice = 'conservative' | 'keep';

export interface AssessmentChoiceInput {
  code: AssessmentCode;
  choice: AssessmentChoice;
}

export interface GoalAssessmentDraft {
  title?: string;
  targetDistance: number;
  targetDate: string;
  startDate?: string | null;
  discipline?: string;
  threeKmTime?: number;
  threeKmVerifiedAt?: Date | string | null;
  targetTime?: number | null;
  longestRunDistance?: number | null;
  longestRunTime?: number | null;
  runDays?: string[];
  longRunDay?: string;
  daysPerWeek?: number;
}

export interface GoalAssessmentEvidence {
  recentBestEfforts: RecentBestEffort[];
  recentForm: AthleteProfile['recentForm'] | null;
  declaredBenchmark: { timeSeconds: number } | null;
  verifiedBenchmark: { timeSeconds: number; verifiedAt: string } | null;
  declaredLongestRun: {
    distanceKm: number;
    timeSeconds: number | null;
  } | null;
  demonstratedLongestRun: {
    distanceKm: number;
    timeSeconds: number | null;
    achievedAt: string | null;
  } | null;
  level: AthleteProfile['level'];
  weeksToGoal: number | null;
}

export interface GoalInconsistency {
  code: AssessmentCode;
  message: string;
  declared: Record<string, unknown>;
  conservative: Record<string, unknown>;
}

export interface GoalAssessmentResult {
  evidence: GoalAssessmentEvidence;
  inconsistencies: GoalInconsistency[];
  context: string;
}

const DAY_ORDER: Record<string, number> = {
  Seg: 0,
  Ter: 1,
  Qua: 2,
  Qui: 3,
  Sex: 4,
  Sáb: 5,
  Dom: 6,
};

const FULL_TO_SHORT: Record<string, string> = {
  Domingo: 'Dom',
  Segunda: 'Seg',
  Terça: 'Ter',
  Quarta: 'Qua',
  Quinta: 'Qui',
  Sexta: 'Sex',
  Sábado: 'Sáb',
};

const KNOWN_CODES = new Set<string>(ASSESSMENT_CODES);

const LONGEST_RUN_RATIO = 1.25;
const MAX_DAYS_WITHOUT_RECENT_EVIDENCE = 4;
const MIN_SUGGESTED_DAYS = 3;
const RECENT_DAYS_MARGIN = 1;

function normalizeDay(day?: string): string | undefined {
  if (!day) return undefined;
  const short = FULL_TO_SHORT[day] ?? day;
  return short in DAY_ORDER ? short : undefined;
}

function formatKm(km: number): string {
  return (Math.round(km * 10) / 10).toFixed(1).replace('.', ',');
}

function formatNumber(value: number): string {
  return (Math.round(value * 10) / 10).toString().replace('.', ',');
}

function formatWeeks(weeks: number): string {
  return `${weeks} semana${weeks > 1 ? 's' : ''}`;
}

function normalizeChoices(raw: unknown): AssessmentChoiceInput[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw invalidChoice();

  return raw.map((item) => {
    if (!item || typeof item !== 'object') throw invalidChoice();
    const record = item as Record<string, unknown>;
    const code = record.code;
    const choice = record.choice;
    if (typeof code !== 'string' || !KNOWN_CODES.has(code)) {
      throw invalidChoice();
    }
    if (choice !== 'conservative' && choice !== 'keep') {
      throw invalidChoice();
    }
    return { code: code as AssessmentCode, choice };
  });
}

function invalidChoice(): BadRequestException {
  return new BadRequestException({
    code: 'INVALID_ASSESSMENT_CHOICE',
    message:
      'Escolha de avaliação inválida. Use "conservative" ou "keep" para um código conhecido.',
  });
}

export function validateAssessmentChoices(
  raw: unknown,
): AssessmentChoiceInput[] {
  return normalizeChoices(raw);
}

function reduceRunDays(
  runDays: string[],
  longRunDay: string | undefined,
  suggested: number,
): string[] {
  const normalized = new Set<string>();
  for (const day of runDays) {
    const short = normalizeDay(day);
    if (short) normalized.add(short);
  }
  const longDay = normalizeDay(longRunDay);

  const sorted = [...normalized].sort((a, b) => DAY_ORDER[a] - DAY_ORDER[b]);
  const keep: string[] = [];
  if (longDay && sorted.includes(longDay)) keep.push(longDay);

  for (const day of sorted) {
    if (keep.length >= suggested) break;
    if (day === longDay) continue;
    keep.push(day);
  }

  return keep.sort((a, b) => DAY_ORDER[a] - DAY_ORDER[b]);
}

export function evaluateGoalAssessment(input: {
  draft: GoalAssessmentDraft;
  profile: AthleteProfile;
  weeksToGoal: number | null;
}): GoalAssessmentResult {
  const { draft, profile, weeksToGoal } = input;

  const verifiedAtRaw = draft.threeKmVerifiedAt ?? null;
  const verifiedAt =
    verifiedAtRaw && draft.threeKmTime && draft.threeKmTime > 0
      ? new Date(verifiedAtRaw).toISOString()
      : null;
  const verifiedBenchmark =
    verifiedAt && draft.threeKmTime && draft.threeKmTime > 0
      ? { timeSeconds: draft.threeKmTime, verifiedAt }
      : null;

  const recentBestEfforts = profile.recentBestEfforts ?? [];
  const runEfforts = recentBestEfforts.filter(
    (effort) => effort.source !== 'benchmark',
  );
  const runReference = selectReferencePerformance(runEfforts);
  const equivalent3Km = runReference
    ? resolveThreeKmEquivalent(runReference.vdot)
    : undefined;

  const inconsistencies: GoalInconsistency[] = [];

  if (
    !verifiedBenchmark &&
    draft.threeKmTime &&
    draft.threeKmTime > 0 &&
    equivalent3Km !== undefined
  ) {
    const consistency = assessBenchmarkConsistency(
      draft.threeKmTime,
      equivalent3Km,
    );
    if (consistency.inconsistent) {
      const conservativeTime = Math.round(equivalent3Km);
      const benchmarkSessionSuffix =
        profile.level === 'beginner' || profile.level === 'novice'
          ? ' Se mantiver, a Sessão de benchmark da primeira semana vai confirmar sua capacidade real.'
          : ' Se mantiver, o plano segue com o desempenho demonstrado nos seus Melhores tempos recentes.';
      inconsistencies.push({
        code: 'BENCHMARK_INCONSISTENT',
        message: `Seu Benchmark de 3 km (${formatRaceTime(draft.threeKmTime)}) está mais rápido do que seus Melhores tempos recentes indicam (~${formatRaceTime(conservativeTime)}). Posso usar ${formatRaceTime(conservativeTime)} ou manter o seu tempo.${benchmarkSessionSuffix}`,
        declared: { threeKmTime: draft.threeKmTime },
        conservative: { threeKmTime: conservativeTime },
      });
    }
  }

  let resolvedPaces = null as ReturnType<typeof resolvePlanPaces> | null;
  if (draft.targetTime && draft.targetTime > 0) {
    resolvedPaces = resolvePlanPaces({
      level: profile.level,
      targetDistanceMeters: draft.targetDistance,
      targetTime: draft.targetTime,
      totalWeeks: weeksToGoal ?? 1,
      recentFormHasData: !!profile.recentForm?.hasData,
      runBestEfforts: runEfforts,
      verifiedBenchmark: verifiedBenchmark
        ? {
            timeSeconds: verifiedBenchmark.timeSeconds,
            verifiedAt: verifiedBenchmark.verifiedAt,
          }
        : null,
      benchmarkInconsistentMaintained: false,
      easyPaceDemonstrated: profile.pattern?.easyPace,
    });

    const assessment = resolvedPaces.assessment;
    if (
      assessment &&
      (assessment.verdict === 'agressiva' ||
        assessment.verdict === 'improvavel')
    ) {
      const raceKm = Math.max(draft.targetDistance / 1000, 1);
      const conservativeTime = Math.round(assessment.realisticPace * raceKm);
      const verdictLabel =
        assessment.verdict === 'agressiva' ? 'agressivo' : 'improvável';
      const weeks = weeksToGoal ?? 1;
      inconsistencies.push({
        code:
          assessment.verdict === 'agressiva'
            ? 'RACE_TARGET_AGGRESSIVE'
            : 'RACE_TARGET_IMPROBABLE',
        message: `Seu tempo-alvo (${formatRaceTime(draft.targetTime)}) é ${verdictLabel} para ${formatWeeks(weeks)}: exige cerca de ${Math.round(assessment.requiredImprovement * 100)}% de melhora, e o ganho realista para o seu histórico é de cerca de ${Math.round(assessment.maxImprovement * 100)}%. Posso usar o tempo conservador (${formatRaceTime(conservativeTime)}) ou manter o seu tempo.`,
        declared: { targetTime: draft.targetTime },
        conservative: { targetTime: conservativeTime },
      });
    }
  }

  const demonstratedRun = profile.recentLongest90dRun;
  const declaredLongestDistance =
    draft.longestRunDistance && draft.longestRunDistance > 0
      ? draft.longestRunDistance
      : undefined;

  if (
    declaredLongestDistance &&
    demonstratedRun &&
    demonstratedRun.distanceKm > 0
  ) {
    const declaredKm = declaredLongestDistance / 1000;
    const demonstratedKm = demonstratedRun.distanceKm;
    if (declaredKm > demonstratedKm * LONGEST_RUN_RATIO) {
      const conservativeDistance = Math.round(demonstratedKm * 1000);
      inconsistencies.push({
        code: 'LONGEST_RUN_DECLARED',
        message: `Você informou uma maior corrida de ${formatKm(declaredKm)} km, mas suas corridas recentes chegam a ${formatKm(demonstratedKm)} km. Posso usar ${formatKm(demonstratedKm)} km como base ou manter ${formatKm(declaredKm)} km.`,
        declared: {
          longestRunDistance: declaredLongestDistance,
          longestRunTime: draft.longestRunTime ?? null,
        },
        conservative: {
          longestRunDistance: conservativeDistance,
          longestRunTime: demonstratedRun.timeSeconds ?? null,
        },
      });
    }
  }

  const normalizedRunDays = (draft.runDays ?? [])
    .map((day) => normalizeDay(day))
    .filter((day): day is string => !!day);
  const chosenDays = new Set<string>(normalizedRunDays).size;
  const requestedDays = Math.max(
    draft.runDays !== undefined ? chosenDays : 0,
    draft.daysPerWeek && draft.daysPerWeek > 0 ? draft.daysPerWeek : 0,
  );
  const recentRunsPerWeek = profile.recentForm?.runsPerWeek ?? 0;

  let trainingDaysLimit: number | null = null;
  if (!profile.recentForm?.hasData) {
    trainingDaysLimit = MAX_DAYS_WITHOUT_RECENT_EVIDENCE;
  } else if (profile.level === 'beginner' || profile.level === 'novice') {
    trainingDaysLimit = Math.max(
      MIN_SUGGESTED_DAYS,
      recentRunsPerWeek + RECENT_DAYS_MARGIN,
    );
  }

  if (
    trainingDaysLimit !== null &&
    requestedDays > 0 &&
    requestedDays > trainingDaysLimit
  ) {
    const suggested = Math.max(
      MIN_SUGGESTED_DAYS,
      Math.floor(trainingDaysLimit),
    );
    const conservative: Record<string, unknown> = {
      daysPerWeek: suggested,
    };
    if (draft.runDays !== undefined) {
      conservative.runDays = reduceRunDays(
        normalizedRunDays,
        draft.longRunDay,
        suggested,
      );
      conservative.daysPerWeek = (conservative.runDays as string[]).length;
    }

    const recentDays =
      recentRunsPerWeek > 0 ? formatNumber(recentRunsPerWeek) : '0';
    inconsistencies.push({
      code: 'TRAINING_DAYS',
      message: `Você escolheu ${requestedDays} dias de treino por semana; nas últimas semanas você correu cerca de ${recentDays} vezes. Para começar com segurança, sugiro ${suggested} dias. Posso usar ${suggested} dias ou manter ${requestedDays} dias.`,
      declared: {
        daysPerWeek: requestedDays,
        ...(draft.runDays !== undefined ? { runDays: [...draft.runDays] } : {}),
      },
      conservative,
    });
  }

  const evidence: GoalAssessmentEvidence = {
    recentBestEfforts,
    recentForm: profile.recentForm ?? null,
    declaredBenchmark:
      !verifiedBenchmark && draft.threeKmTime && draft.threeKmTime > 0
        ? { timeSeconds: draft.threeKmTime }
        : null,
    verifiedBenchmark,
    declaredLongestRun: declaredLongestDistance
      ? {
          distanceKm: declaredLongestDistance / 1000,
          timeSeconds: draft.longestRunTime ?? null,
        }
      : null,
    demonstratedLongestRun: demonstratedRun
      ? {
          distanceKm: demonstratedRun.distanceKm,
          timeSeconds: demonstratedRun.timeSeconds ?? null,
          achievedAt: demonstratedRun.achievedAt ?? null,
        }
      : null,
    level: profile.level,
    weeksToGoal,
  };

  const context = buildGoalAssessmentContext({
    draft,
    evidence,
    weeksToGoal,
    raceAssessment: resolvedPaces?.assessment ?? null,
    inconsistencies,
  });

  return { evidence, inconsistencies, context };
}

export function applyAssessmentChoices(
  draft: GoalAssessmentDraft,
  inconsistencies: GoalInconsistency[],
  rawChoices: unknown,
): GoalAssessmentDraft {
  const choices = normalizeChoices(rawChoices);
  const byCode = new Map<AssessmentCode, AssessmentChoice>();
  for (const item of choices) byCode.set(item.code, item.choice);

  const result: GoalAssessmentDraft = {
    ...draft,
    ...(draft.runDays !== undefined ? { runDays: [...draft.runDays] } : {}),
  };

  for (const inconsistency of inconsistencies) {
    const choice = byCode.get(inconsistency.code) ?? 'conservative';
    if (choice === 'keep') continue;

    for (const [key, value] of Object.entries(inconsistency.conservative)) {
      if (value === undefined) continue;
      (result as unknown as Record<string, unknown>)[key] = value;
    }
  }

  return result;
}

export function buildGoalAssessmentContext(input: {
  draft: GoalAssessmentDraft;
  evidence: GoalAssessmentEvidence;
  weeksToGoal: number | null;
  raceAssessment: ReturnType<typeof resolvePlanPaces>['assessment'] | null;
  inconsistencies: GoalInconsistency[];
}): string {
  const { draft, evidence, weeksToGoal, raceAssessment, inconsistencies } =
    input;

  return JSON.stringify({
    meta: {
      titulo: draft.title ?? null,
      distanciaKm: draft.targetDistance / 1000,
      dataAlvo: draft.targetDate,
      inicioCiclo: draft.startDate ?? null,
      distanciaProva: draft.discipline ?? null,
      tempoAlvoSegundos: draft.targetTime ?? null,
      benchmark3KmSegundos: draft.threeKmTime ?? null,
      benchmarkVerificadoEm: draft.threeKmVerifiedAt
        ? new Date(draft.threeKmVerifiedAt).toISOString()
        : null,
      maiorCorridaDeclaradaM: draft.longestRunDistance ?? null,
      maiorCorridaDeclaradaSegundos: draft.longestRunTime ?? null,
      diasPorSemana: draft.daysPerWeek ?? null,
      diasDeTreino: draft.runDays ?? null,
      diaDoLongao: draft.longRunDay ?? null,
      semanasAteMeta: weeksToGoal,
    },
    evidencia: evidence,
    avaliacaoTempoAlvo: raceAssessment
      ? {
          veredito: raceAssessment.verdict,
          tempoAlvo: raceAssessment.targetTime,
          tempoPrevisto: raceAssessment.predictedTime,
          tempoRealista: Math.round(
            raceAssessment.realisticPace *
              Math.max(draft.targetDistance / 1000, 1),
          ),
          melhoraNecessariaPct: Math.round(
            raceAssessment.requiredImprovement * 100,
          ),
          ganhoRealistaPct: Math.round(raceAssessment.maxImprovement * 100),
        }
      : null,
    inconsistencias: inconsistencies.map((item) => ({
      codigo: item.code,
      mensagem: item.message,
      declarado: item.declared,
      conservador: item.conservative,
    })),
  });
}
