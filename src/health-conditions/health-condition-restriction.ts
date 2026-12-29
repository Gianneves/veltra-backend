export const HEALTH_CONDITION_CATEGORIES = [
  {
    value: 'musculoskeletal_injury',
    label: 'Lesão ou dor musculoesquelética em recuperação',
  },
  { value: 'cardiac', label: 'Condição cardíaca' },
  { value: 'respiratory', label: 'Condição respiratória' },
  { value: 'pregnancy_postpartum', label: 'Gestação ou pós-parto' },
  { value: 'metabolic', label: 'Condição metabólica' },
  { value: 'other', label: 'Outra' },
] as const;

export type HealthConditionCategory =
  (typeof HEALTH_CONDITION_CATEGORIES)[number]['value'];

export interface HealthConditionFixedRestriction {
  volumeFactor: number;
  longRunFactor: number;
  maxQualitySessions: number | null;
}

export interface HealthConditionRestriction extends HealthConditionFixedRestriction {
  benchmarkDispensed: boolean;
  automatic: boolean;
}

export const DEFAULT_HEALTH_CONDITION_RESTRICTION: HealthConditionRestriction =
  {
    volumeFactor: 1,
    longRunFactor: 1,
    maxQualitySessions: null,
    benchmarkDispensed: false,
    automatic: false,
  };

const FIXED_RESTRICTIONS: Record<
  HealthConditionCategory,
  HealthConditionFixedRestriction
> = {
  musculoskeletal_injury: {
    volumeFactor: 0.7,
    longRunFactor: 0.7,
    maxQualitySessions: 0,
  },
  cardiac: { volumeFactor: 0.6, longRunFactor: 0.6, maxQualitySessions: 0 },
  respiratory: {
    volumeFactor: 0.75,
    longRunFactor: 0.75,
    maxQualitySessions: 0,
  },
  pregnancy_postpartum: {
    volumeFactor: 0.75,
    longRunFactor: 0.75,
    maxQualitySessions: 0,
  },
  metabolic: { volumeFactor: 0.8, longRunFactor: 0.8, maxQualitySessions: 1 },
  other: { volumeFactor: 1, longRunFactor: 1, maxQualitySessions: null },
};

export function isHealthConditionCategory(
  value: unknown,
): value is HealthConditionCategory {
  return (
    typeof value === 'string' &&
    HEALTH_CONDITION_CATEGORIES.some((item) => item.value === value)
  );
}

export function getHealthConditionLabel(
  category: HealthConditionCategory,
): string {
  const entry = HEALTH_CONDITION_CATEGORIES.find(
    (item) => item.value === category,
  );
  return entry ? entry.label : category;
}

export function getFixedHealthConditionRestriction(
  category: HealthConditionCategory,
): HealthConditionFixedRestriction {
  return { ...FIXED_RESTRICTIONS[category] };
}

export function combineHealthConditionRestrictions(
  categories: readonly HealthConditionCategory[],
): HealthConditionRestriction {
  if (categories.length === 0) {
    return { ...DEFAULT_HEALTH_CONDITION_RESTRICTION };
  }

  let volumeFactor = 1;
  let longRunFactor = 1;
  let maxQualitySessions: number | null = null;

  for (const category of categories) {
    const fixed = FIXED_RESTRICTIONS[category];
    volumeFactor = Math.min(volumeFactor, fixed.volumeFactor);
    longRunFactor = Math.min(longRunFactor, fixed.longRunFactor);
    if (fixed.maxQualitySessions !== null) {
      maxQualitySessions =
        maxQualitySessions === null
          ? fixed.maxQualitySessions
          : Math.min(maxQualitySessions, fixed.maxQualitySessions);
    }
  }

  return {
    volumeFactor,
    longRunFactor,
    maxQualitySessions,
    benchmarkDispensed: maxQualitySessions === 0,
    automatic: categories.some((category) => category !== 'other'),
  };
}
