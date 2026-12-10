export type HealthRisk = 'self_care' | 'professional' | 'emergency';

const HEALTH_RISK_ORDER: HealthRisk[] = [
  'self_care',
  'professional',
  'emergency',
];

export function isHealthRisk(value: unknown): value is HealthRisk {
  return (
    value === 'self_care' || value === 'professional' || value === 'emergency'
  );
}

export function riskSeverity(risk: HealthRisk): number {
  return HEALTH_RISK_ORDER.indexOf(risk);
}

/**
 * Guarda o maior risco já observado no relato: uma mensagem nunca reduz a
 * gravidade classificada antes.
 */
export function maxRisk(
  anterior: HealthRisk | null | undefined,
  novo: HealthRisk,
): HealthRisk {
  if (!anterior) return novo;
  return riskSeverity(novo) > riskSeverity(anterior) ? novo : anterior;
}
