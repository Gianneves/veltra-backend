export const BODY_MEASUREMENT_FIELDS = [
  'weightKg',
  'heightCm',
  'waistCm',
  'hipCm',
  'armCm',
  'thighCm',
] as const;

export const BODY_MEASUREMENTS_SNAPSHOT_LIMIT = 20;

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
