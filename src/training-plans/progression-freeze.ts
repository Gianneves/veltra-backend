import { sessionDistanceFloorMeters } from './volume-adjustment.service';

export interface ProgressionFreezeWeekSession {
  type: string;
  plannedDistance?: number | null;
}

export interface ProgressionFreezeWeekComputation {
  beforeMeters: number;
  afterMeters: number;
  finalDistances: number[];
}

const EPSILON = 1e-6;

function isVolumeSession(session: ProgressionFreezeWeekSession): boolean {
  return session.type !== 'rest';
}

function isEligibleForCut(session: ProgressionFreezeWeekSession): boolean {
  return session.type !== 'rest' && session.type !== 'race';
}

/**
 * Calcula o congelamento de uma semana: limita o volume das sessões
 * não-descanso à base, reduzindo proporcionalmente as sessões elegíveis
 * (exceto `race`) até os pisos compartilhados com o ajuste de volume.
 * Função pura: não altera as sessões recebidas.
 */
export function computeProgressionFreezeWeek(
  sessions: ProgressionFreezeWeekSession[],
  baselineMeters: number,
): ProgressionFreezeWeekComputation {
  const current = sessions.map((session) =>
    Number.isFinite(session.plannedDistance)
      ? (session.plannedDistance ?? 0)
      : 0,
  );
  const beforeMeters = sessions.reduce(
    (sum, session, index) =>
      isVolumeSession(session) ? sum + current[index] : sum,
    0,
  );

  if (
    !Number.isFinite(baselineMeters) ||
    baselineMeters <= 0 ||
    beforeMeters <= baselineMeters
  ) {
    return { beforeMeters, afterMeters: beforeMeters, finalDistances: current };
  }

  const indexedFloors = sessions.map((session, index) =>
    isEligibleForCut(session)
      ? Math.min(
          current[index],
          sessionDistanceFloorMeters(session.type, current[index]),
        )
      : current[index],
  );

  const eligible = sessions
    .map((session, index) => ({
      index,
      distance: current[index],
      floor: indexedFloors[index],
      maxCut: Math.max(0, current[index] - indexedFloors[index]),
    }))
    .filter((entry) => isEligibleForCut(sessions[entry.index]));

  const sumMaxCut = eligible.reduce((sum, entry) => sum + entry.maxCut, 0);
  const desiredCut = Math.min(beforeMeters - baselineMeters, sumMaxCut);
  if (desiredCut <= 0 || eligible.length === 0) {
    return { beforeMeters, afterMeters: beforeMeters, finalDistances: current };
  }

  const cuts = new Map<number, number>();
  let left = desiredCut;
  let remaining = eligible.filter((entry) => entry.maxCut > 0);

  while (left > EPSILON && remaining.length > 0) {
    const totalDistance = remaining.reduce(
      (sum, entry) => sum + entry.distance,
      0,
    );
    if (totalDistance <= 0) break;

    const tentative = remaining.map((entry) => ({
      entry,
      cut: (left * entry.distance) / totalDistance,
    }));
    const overflowing = tentative.filter(
      (item) => item.cut > item.entry.maxCut + EPSILON,
    );

    if (overflowing.length === 0) {
      for (const item of tentative) {
        cuts.set(item.entry.index, item.cut);
      }
      left = 0;
      break;
    }

    for (const item of tentative) {
      if (item.cut >= item.entry.maxCut - EPSILON) {
        cuts.set(item.entry.index, item.entry.maxCut);
        left -= item.entry.maxCut;
      }
    }
    const before = remaining.length;
    remaining = remaining.filter((entry) => !cuts.has(entry.index));
    if (remaining.length === before) {
      // Proteção numérica: fixa o primeiro item acima do piso.
      const fallback = remaining[0];
      cuts.set(fallback.index, fallback.maxCut);
      left -= fallback.maxCut;
      remaining = remaining.slice(1);
    }
    if (left <= EPSILON) left = 0;
  }

  const rawFinal = current.map((distance, index) => {
    const cut = cuts.get(index) ?? 0;
    return distance - cut;
  });
  const targetTotal = Math.round(beforeMeters - desiredCut);
  const finalDistances = rawFinal.map((value, index) => {
    const min = indexedFloors[index];
    const max = current[index];
    return Math.min(max, Math.max(min, Math.round(value)));
  });

  let diff =
    targetTotal -
    finalDistances.reduce(
      (sum, value, index) =>
        isVolumeSession(sessions[index]) ? sum + value : sum,
      0,
    );

  let guard = 0;
  while (diff !== 0 && guard < sessions.length * 10) {
    guard += 1;
    const adjustable = sessions
      .map((session, index) => index)
      .filter((index) => {
        if (!isVolumeSession(sessions[index])) return false;
        if (diff > 0) return finalDistances[index] < current[index];
        return finalDistances[index] > indexedFloors[index];
      });
    if (adjustable.length === 0) break;

    const ordered = [...adjustable].sort((a, b) => {
      const fractionA = rawFinal[a] - Math.floor(rawFinal[a]);
      const fractionB = rawFinal[b] - Math.floor(rawFinal[b]);
      return diff > 0 ? fractionB - fractionA : fractionA - fractionB;
    });
    const target = ordered[0];
    finalDistances[target] += diff > 0 ? 1 : -1;
    diff += diff > 0 ? -1 : 1;
  }

  const afterMeters = sessions.reduce(
    (sum, session, index) =>
      isVolumeSession(session) ? sum + finalDistances[index] : sum,
    0,
  );

  return { beforeMeters, afterMeters, finalDistances };
}
