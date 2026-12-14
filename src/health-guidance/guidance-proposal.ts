import { createHash } from 'node:crypto';
import type { ValidatedProposal } from 'src/coach/proposal-validation.service';

/**
 * Tipo de proposta do relato de orientação. `progression_freeze` (T06) entra
 * depois, na mesma forma.
 */
export type GuidanceProposalKind = 'session_change' | 'return_session';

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
  sessionId: string,
  changes: ValidatedProposal['changes'],
  generatedAt: Date,
): string {
  const payload = canonicalize({
    reportId,
    kind,
    sessionId,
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
      ),
    };
  });
}
