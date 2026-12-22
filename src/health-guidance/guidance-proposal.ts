import { createHash } from 'node:crypto';
import type {
  ProposalWeekVolume,
  ValidatedProposal,
} from 'src/coach/proposal-validation.service';

function weeksOf(
  changes: ValidatedProposal['changes'],
): ProposalWeekVolume[] | undefined {
  if (!changes || typeof changes !== 'object') return undefined;
  const weeks = (changes as { weeks?: unknown }).weeks;
  return Array.isArray(weeks) ? (weeks as ProposalWeekVolume[]) : undefined;
}

/**
 * Tipo de proposta do relato de orientação.
 */
export type GuidanceProposalKind =
  | 'session_change'
  | 'return_session'
  | 'progression_freeze';

export interface GuidanceProposal extends ValidatedProposal {
  kind: GuidanceProposalKind;
  key: string;
  reportId: string;
}

const PROPOSAL_KEY_LENGTH = 12;

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    return Object.keys(value)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = canonicalize((value as Record<string, unknown>)[key]);
        return acc;
      }, {});
  }
  return value;
}

/**
 * Chave estável da proposta: 12 hex do SHA-256 canônico de
 * `{ reportId, kind, sessionId, changes, generatedAt }`, com as chaves do
 * objeto ordenadas antes de serializar. `generatedAt` é o instante da geração
 * e não é exposto na proposta.
 */
export function buildGuidanceProposalKey(
  reportId: string,
  kind: GuidanceProposalKind,
  sessionId: string | undefined,
  changes: ValidatedProposal['changes'],
  generatedAt: Date,
  weeks?: ProposalWeekVolume[],
): string {
  const payload = canonicalize({
    reportId,
    kind,
    ...(weeks ? { weeks } : { sessionId }),
    changes,
    generatedAt: generatedAt.toISOString(),
  });

  return createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex')
    .slice(0, PROPOSAL_KEY_LENGTH);
}

/**
 * Decora as propostas validadas do relato com `kind`, `key` e `reportId`.
 * Fora do relato, o chat devolve `ValidatedProposal` sem esses campos.
 */
export function decorateGuidanceProposals(
  reportId: string,
  proposals: ValidatedProposal[],
  generatedAt: Date,
): GuidanceProposal[] {
  return proposals.map((proposal) => {
    const kind: GuidanceProposalKind = proposal.kind ?? 'session_change';
    const weeks =
      kind === 'progression_freeze' ? weeksOf(proposal.changes) : undefined;

    return {
      ...proposal,
      kind,
      reportId,
      key: buildGuidanceProposalKey(
        reportId,
        kind,
        proposal.sessionId,
        proposal.changes,
        generatedAt,
        weeks,
      ),
    };
  });
}
