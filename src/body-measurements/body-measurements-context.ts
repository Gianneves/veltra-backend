export const BODY_MEASUREMENT_FIELDS = [
  'weightKg',
  'heightCm',
  'waistCm',
  'hipCm',
  'armCm',
  'thighCm',
] as const;

export const BODY_MEASUREMENTS_SNAPSHOT_LIMIT = 20;

export const BODY_MEASUREMENTS_RULES = `Medidas corporais: use somente as medidas informadas no contexto, sem inventar valores, estimar composição corporal ou completar campos ausentes. Não classifique o atleta por peso, IMC ou medidas e não infira nem diagnostique condição de saúde; não prescreva tratamento ou dieta. Diante de menção a saúde ou mudança corporal, seja cauteloso e recomende acompanhamento profissional quando fizer sentido. Você pode comentar as medidas em texto e usá-las como contexto para propostas, sempre pelos mecanismos existentes de proposta, validação no servidor e decisão do atleta; as medidas sozinhas não alteram o plano, a política de idade, os alertas de saúde, o analytics semanal nem a aderência, e nunca afirme que alterou o plano.`;

export type BodyMeasurementField = (typeof BODY_MEASUREMENT_FIELDS)[number];

export type BodyMeasurementValues = Record<BodyMeasurementField, number | null>;

export interface BodyMeasurementLatestEntry {
  value: number;
  date: string;
}

export type BodyMeasurementsLatest = Record<
  BodyMeasurementField,
  BodyMeasurementLatestEntry | null
>;

export interface BodyMeasurementRecord extends BodyMeasurementValues {
  id: string;
  date: string;
}

export interface BodyMeasurementsView {
  consent: boolean;
  latest: BodyMeasurementsLatest;
  measurements: BodyMeasurementRecord[];
}

export interface BodyMeasurementSnapshotRecord extends BodyMeasurementValues {
  date: string;
}

export interface BodyMeasurementsSnapshot {
  current: BodyMeasurementsLatest;
  history: BodyMeasurementSnapshotRecord[];
}

export type BodyMeasurementsSnapshotResult = BodyMeasurementsSnapshot | null;

interface BodyMeasurementSourceRow extends BodyMeasurementValues {
  date: string;
  id?: string;
}

function emptyLatest(): BodyMeasurementsLatest {
  return {
    weightKg: null,
    heightCm: null,
    waistCm: null,
    hipCm: null,
    armCm: null,
    thighCm: null,
  };
}

function sortByDateDesc<T extends { date: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => b.date.localeCompare(a.date));
}

function fieldValues(row: BodyMeasurementSourceRow): BodyMeasurementValues {
  return {
    weightKg: row.weightKg ?? null,
    heightCm: row.heightCm ?? null,
    waistCm: row.waistCm ?? null,
    hipCm: row.hipCm ?? null,
    armCm: row.armCm ?? null,
    thighCm: row.thighCm ?? null,
  };
}

function calculateLatest(
  rowsDescending: BodyMeasurementSourceRow[],
): BodyMeasurementsLatest {
  const latest = emptyLatest();
  for (const field of BODY_MEASUREMENT_FIELDS) {
    const match = rowsDescending.find((row) => row[field] != null);
    if (match) {
      latest[field] = { value: match[field] as number, date: match.date };
    }
  }
  return latest;
}

export function buildBodyMeasurementsView(
  rows: BodyMeasurementSourceRow[],
  consent: boolean,
): BodyMeasurementsView {
  if (!consent) {
    return { consent: false, latest: emptyLatest(), measurements: [] };
  }

  const sorted = sortByDateDesc(rows);
  return {
    consent: true,
    latest: calculateLatest(sorted),
    measurements: sorted.map((row) => ({
      id: row.id as string,
      date: row.date,
      ...fieldValues(row),
    })),
  };
}

export function buildBodyMeasurementsSnapshot(
  rows: BodyMeasurementSourceRow[],
  consent: boolean,
): BodyMeasurementsSnapshotResult {
  if (!consent || rows.length === 0) return null;

  const sorted = sortByDateDesc(rows);
  return {
    current: calculateLatest(sorted),
    history: sorted.slice(0, BODY_MEASUREMENTS_SNAPSHOT_LIMIT).map((row) => ({
      date: row.date,
      ...fieldValues(row),
    })),
  };
}
