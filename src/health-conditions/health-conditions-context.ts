import {
  HEALTH_CONDITION_CATEGORIES,
  combineHealthConditionRestrictions,
  getFixedHealthConditionRestriction,
  getHealthConditionLabel,
  type HealthConditionCategory,
  type HealthConditionFixedRestriction,
  type HealthConditionRestriction,
} from './health-condition-restriction';

export interface HealthConditionSourceRow {
  id: string;
  category: HealthConditionCategory;
  detail?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface HealthConditionView {
  id: string;
  category: HealthConditionCategory;
  detail: string | null;
  restriction: HealthConditionFixedRestriction;
  createdAt: Date;
  updatedAt: Date;
}

export interface HealthConditionsView {
  consent: boolean;
  categories: { value: HealthConditionCategory; label: string }[];
  conditions: HealthConditionView[];
  restriction: HealthConditionRestriction;
}

export interface HealthConditionsMutationView extends HealthConditionsView {
  planAdjustment: null;
}

export interface HealthConditionSnapshotRecord {
  category: HealthConditionCategory;
  label: string;
  detail: string | null;
}

export interface HealthConditionsSnapshot {
  conditions: HealthConditionSnapshotRecord[];
  restriction: HealthConditionRestriction;
}

export type HealthConditionsSnapshotResult = HealthConditionsSnapshot | null;

function sortedRows(
  rows: readonly HealthConditionSourceRow[],
): HealthConditionSourceRow[] {
  return [...rows].sort((a, b) => {
    const left = a.createdAt?.getTime() ?? 0;
    const right = b.createdAt?.getTime() ?? 0;
    return left - right;
  });
}

function categoriesView(): {
  value: HealthConditionCategory;
  label: string;
}[] {
  return HEALTH_CONDITION_CATEGORIES.map(({ value, label }) => ({
    value,
    label,
  }));
}

export function buildHealthConditionsView(
  rows: readonly HealthConditionSourceRow[],
  consent: boolean,
): HealthConditionsView {
  if (!consent) {
    return {
      consent: false,
      categories: categoriesView(),
      conditions: [],
      restriction: combineHealthConditionRestrictions([]),
    };
  }

  const ordered = sortedRows(rows);
  const conditions = ordered.map((row) => ({
    id: row.id,
    category: row.category,
    detail: row.detail ?? null,
    restriction: getFixedHealthConditionRestriction(row.category),
    createdAt: row.createdAt as Date,
    updatedAt: row.updatedAt as Date,
  }));

  return {
    consent: true,
    categories: categoriesView(),
    conditions,
    restriction: combineHealthConditionRestrictions(
      conditions.map((item) => item.category),
    ),
  };
}

export function buildHealthConditionsSnapshot(
  rows: readonly HealthConditionSourceRow[],
  consent: boolean,
): HealthConditionsSnapshotResult {
  if (!consent || rows.length === 0) return null;

  const ordered = sortedRows(rows);
  const conditions = ordered.map((row) => ({
    category: row.category,
    label: getHealthConditionLabel(row.category),
    detail: row.detail ?? null,
  }));

  return {
    conditions,
    restriction: combineHealthConditionRestrictions(
      conditions.map((item) => item.category),
    ),
  };
}
