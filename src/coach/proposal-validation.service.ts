import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { CoachProposal } from 'src/ai/ai.service';
import { assessDistanceForAge, planAgeAdjustment } from 'src/health/age-policy';
import { HealthGuidanceService } from 'src/health-guidance/health-guidance.service';
import { AthleteProfileService } from 'src/training-plans/athlete-profile.service';
import {
  TRAINING_SESSION_DAYS,
  TRAINING_SESSION_TYPES,
} from 'src/training-plans/dto/update-training-session.dto';
import { TrainingSession } from 'src/training-plans/entities/training-session.entity';

export interface ProposalSessionBefore {
  day: string;
  type: string;
  plannedDistance: number;
  plannedPace: number;
}

export interface ProposalWeekVolume {
  weekStart: string;
  plannedKm: number;
}

export interface ProposalWeeksWindow {
  weeks: ProposalWeekVolume[];
}

export function isWeeksWindow(value: unknown): value is ProposalWeeksWindow {
  return (
    !!value &&
    typeof value === 'object' &&
    Array.isArray((value as { weeks?: unknown }).weeks)
  );
}

export interface ValidatedProposal {
  kind?: 'session_change' | 'return_session' | 'progression_freeze';
  session?: number;
  sessionId?: string;
  planId?: string;
  before: ProposalSessionBefore | ProposalWeeksWindow;
  changes: CoachProposal['changes'] | ProposalWeeksWindow;
  reason: string;
}

export type ProposalRejectionCode =
  | 'INVALID_SESSION'
  | 'PAST_OR_REST'
  | 'OUT_OF_RANGE'
  | 'AGE_CAP'
  | 'EMPTY_CHANGES'
  | 'MALFORMED'
  | 'DAY_COLLISION'
  | 'NO_REST_DAY'
  | 'NO_FUTURE_WEEK';

export interface ProposalRejection {
  session: number | null;
  code: ProposalRejectionCode;
  message: string;
}

const MAX_DISTANCE_CHANGE = 0.25;
const MAX_PACE_CHANGE = 0.1;
const MAX_NOTES_LENGTH = 300;

export const MALFORMED_PROPOSAL_MESSAGE =
  'Não entendi a mudança proposta (bloco inválido). Tente pedir de novo, ex.: "reduz o treino de Qua para 8 km". Nada foi alterado.';

const RETURN_SESSION_OUTSIDE_REPORT_MESSAGE =
  'A sessão de retorno só pode ser proposta no relato de orientação. Nada foi alterado.';

const DUPLICATE_RETURN_SESSION_MESSAGE =
  'Só posso propor uma sessão de retorno por resposta — considerei só a primeira. Nada foi alterado para a repetição.';

const PROGRESSION_FREEZE_OUTSIDE_REPORT_MESSAGE =
  'O congelamento da progressão só pode ser proposto no relato de orientação. Nada foi alterado.';

const DUPLICATE_PROGRESSION_FREEZE_MESSAGE =
  'Só posso propor um congelamento da progressão por resposta — considerei só o primeiro. Nada foi alterado para a repetição.';

export interface ProposalValidationContext {
  /**
   * Quando a validação vem do relato de orientação, sessão concluída — mesmo
   * de hoje — não pode ser alterada. O chat sem relato e o balanço semanal
   * continuam com o comportamento atual.
   */
  requireOpenSession?: boolean;
  /** Só o relato de orientação aceita a proposta de sessão de retorno. */
  allowReturnSession?: boolean;
  /** Só o relato de orientação aceita o congelamento da progressão. */
  allowProgressionFreeze?: boolean;
  /** Instante de criação do relato, para achar a semana-base do congelamento. */
  reportCreatedAt?: Date;
}

@Injectable()
export class ProposalValidationService {
  constructor(
    @InjectRepository(TrainingSession)
    private readonly sessionRepository: Repository<TrainingSession>,
    private readonly athleteProfileService: AthleteProfileService,
    private readonly healthGuidanceService: HealthGuidanceService,
  ) {}

  async validateProposals(
    userId: string,
    rawProposals: CoachProposal[],
    proposalSessions: Map<number, string>,
    context: ProposalValidationContext = {},
  ): Promise<{
    proposals: ValidatedProposal[];
    rejections: ProposalRejection[];
  }> {
    const proposals: ValidatedProposal[] = [];
    const rejections: ProposalRejection[] = [];
    const seenSessions = new Set<
      number | 'return_session' | 'progression_freeze'
    >();

    for (const item of rawProposals) {
      const isReturnSession = item.kind === 'return_session';
      const isProgressionFreeze = item.kind === 'progression_freeze';
      const sessionKey: number | 'return_session' | 'progression_freeze' =
        isReturnSession
          ? 'return_session'
          : isProgressionFreeze
            ? 'progression_freeze'
            : (item.session as number);

      if (seenSessions.has(sessionKey)) {
        rejections.push({
          session:
            isReturnSession || isProgressionFreeze
              ? null
              : (item.session ?? null),
          code: 'MALFORMED',
          message: isReturnSession
            ? DUPLICATE_RETURN_SESSION_MESSAGE
            : isProgressionFreeze
              ? DUPLICATE_PROGRESSION_FREEZE_MESSAGE
              : `Sessão [${item.session}] repetida no mesmo pedido — considerei só a primeira. Nada foi alterado para a repetição.`,
        });
        continue;
      }
      seenSessions.add(sessionKey);

      const validated = await this.validateSingleProposal(
        userId,
        item,
        proposalSessions,
        context,
      );
      if (validated.rejection) {
        rejections.push(validated.rejection);
        continue;
      }
      proposals.push(validated.proposal as ValidatedProposal);
    }

    // Simulação do estado final por plano: rejeita o que criaria dia duplicado
    // com sessões existentes no plano (não só dentro do lote). Swaps passam,
    // porque o estado final não tem duplicata.
    const accepted = await this.rejectDayCollisions(
      userId,
      proposals,
      rejections,
    );

    return { proposals: accepted, rejections };
  }

  private async rejectDayCollisions(
    userId: string,
    proposals: ValidatedProposal[],
    rejections: ProposalRejection[],
  ): Promise<ValidatedProposal[]> {
    if (proposals.length === 0) return proposals;

    const passThrough = proposals.filter(
      (proposal) => proposal.kind === 'progression_freeze',
    );
    const sessionProposals = proposals.filter(
      (proposal) => proposal.kind !== 'progression_freeze',
    );
    if (sessionProposals.length === 0) return proposals;

    const byPlan = new Map<string, ValidatedProposal[]>();
    for (const proposal of sessionProposals) {
      const planId = proposal.planId as string;
      const list = byPlan.get(planId) ?? [];
      list.push(proposal);
      byPlan.set(planId, list);
    }

    const accepted: ValidatedProposal[] = [];

    for (const [planId, items] of byPlan) {
      const beforeOf = (item: ValidatedProposal): ProposalSessionBefore =>
        item.before as ProposalSessionBefore;
      const changesOf = (item: ValidatedProposal): CoachProposal['changes'] =>
        item.changes as CoachProposal['changes'];

      let siblings: TrainingSession[] = [];
      try {
        siblings = await this.sessionRepository.find({
          where: { planId, plan: { userId } },
        });
      } catch {
        siblings = [];
      }
      if (siblings.length === 0) {
        // Sem dados do plano (ex.: mocks): simula só com os itens do lote
        // para ao menos detectar colisões dentro do próprio pedido.
        siblings = items.map(
          (item) =>
            ({
              id: item.sessionId,
              day: beforeOf(item).day,
              type: beforeOf(item).type,
            }) as TrainingSession,
        );
      }

      // Estado final simulado: dia -> sessionId. O dia é único no plano
      // (uma linha por dia, treino ou descanso), então qualquer duplicata
      // — inclusive com sessões fora do lote — rejeita o item.
      // Dias de sessões fora do lote são fixos; itens do lote que trocam
      // entre si (swap/rotação) passam, pois o dia de destino é liberado.
      const finalDay = new Map<string, string>();
      for (const sibling of siblings) {
        finalDay.set(sibling.id, sibling.day);
      }
      for (const item of items) {
        finalDay.set(
          item.sessionId as string,
          changesOf(item).day ?? beforeOf(item).day,
        );
      }

      const claimed = new Map<string, string>();
      for (const sibling of siblings) {
        if (!items.some((item) => item.sessionId === sibling.id)) {
          claimed.set(sibling.day, sibling.id);
        }
      }

      for (const item of items) {
        const sessionId = item.sessionId as string;
        const day = finalDay.get(sessionId) as string;
        if (claimed.has(day)) {
          const occupant = siblings.find(
            (s) =>
              s.id !== sessionId &&
              (finalDay.get(s.id) ?? s.day) === day &&
              !items.some((other) => other.sessionId === s.id),
          );
          rejections.push({
            session: item.session ?? null,
            code: 'DAY_COLLISION',
            message: occupant
              ? `Sessão [${item.session}]: não propus mover para ${day} porque esse dia já tem treino no plano. Para trocar, preciso mover a outra sessão junto (swap) ou transformar um dos dois em descanso. Nada foi alterado.`
              : `Sessão [${item.session}]: não propus mover para ${day} porque outra mudança do mesmo pedido já ocupa esse dia. Escolha outro dia. Nada foi alterado.`,
          });
          continue;
        }
        claimed.set(day, sessionId);
        accepted.push(item);
      }
    }

    return [...accepted, ...passThrough];
  }

  private async validateSingleProposal(
    userId: string,
    proposal: CoachProposal,
    proposalSessions: Map<number, string>,
    context: ProposalValidationContext,
  ): Promise<{ proposal?: ValidatedProposal; rejection?: ProposalRejection }> {
    const fail = (
      code: ProposalRejectionCode,
      message: string,
    ): { rejection: ProposalRejection } => ({
      rejection: { session: proposal.session ?? null, code, message },
    });

    if (proposal.kind === 'progression_freeze') {
      if (!context.allowProgressionFreeze) {
        return fail('MALFORMED', PROGRESSION_FREEZE_OUTSIDE_REPORT_MESSAGE);
      }

      const result =
        await this.healthGuidanceService.buildProgressionFreezeProposal(
          userId,
          proposal.reason,
          context.reportCreatedAt,
        );

      if (!result.proposal) {
        return {
          rejection: {
            session: null,
            code: result.rejection.code,
            message: result.rejection.message,
          },
        };
      }

      return { proposal: result.proposal };
    }

    if (proposal.kind === 'return_session') {
      if (!context.allowReturnSession) {
        return fail('MALFORMED', RETURN_SESSION_OUTSIDE_REPORT_MESSAGE);
      }

      const result =
        await this.healthGuidanceService.buildReturnSessionProposal(
          userId,
          proposal.reason,
        );

      if (!result.proposal) {
        return {
          rejection: {
            session: null,
            code: result.rejection.code,
            message: result.rejection.message,
          },
        };
      }

      return { proposal: result.proposal };
    }

    const sessionId = proposalSessions.get(proposal.session as number);
    if (!sessionId) {
      return fail(
        'INVALID_SESSION',
        `Sessão [${proposal.session}] não existe nos treinos futuros listados (pode ser passada ou número errado). Confira os números [N] da semana e peça de novo. Nada foi alterado.`,
      );
    }

    const session = await this.sessionRepository.findOne({
      where: { id: sessionId },
      relations: ['plan'],
    });

    if (!session || session.plan?.userId !== userId) {
      return fail(
        'INVALID_SESSION',
        `Sessão [${proposal.session}] não encontrada no seu plano. Nada foi alterado.`,
      );
    }

    const sessionDate = new Date(session.plan.weekStart);
    sessionDate.setDate(sessionDate.getDate() + session.dayOrder);
    sessionDate.setHours(0, 0, 0, 0);

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    if (sessionDate < today) {
      return fail(
        'PAST_OR_REST',
        `Sessão [${proposal.session}] já passou e não pode ser alterada. Posso ajustar só treinos futuros. Nada foi alterado.`,
      );
    }

    // O relato só ajusta sessão futura e não concluída; sessão concluída hoje
    // continua alterável pelo chat sem relato, que mantém o comportamento.
    if (context.requireOpenSession && session.completed) {
      return fail(
        'PAST_OR_REST',
        `Sessão [${proposal.session}] já foi concluída e não pode ser alterada. Posso ajustar só treinos futuros e não concluídos. Nada foi alterado.`,
      );
    }

    const isRest = session.type === 'rest';
    const targetType =
      proposal.changes.type &&
      TRAINING_SESSION_TYPES.includes(proposal.changes.type)
        ? proposal.changes.type
        : session.type;
    const deactivating = !isRest && targetType === 'rest';
    const activating = isRest && targetType !== 'rest';

    const changes: CoachProposal['changes'] = {};
    let outOfRange = false;
    let ageCapped = false;

    if (
      proposal.changes.type &&
      TRAINING_SESSION_TYPES.includes(proposal.changes.type)
    ) {
      changes.type = proposal.changes.type;
    }

    if (
      proposal.changes.day &&
      TRAINING_SESSION_DAYS.includes(proposal.changes.day)
    ) {
      changes.day = proposal.changes.day;
    }

    // Distância: o limite de ±25% só vale para ajuste de treino existente.
    // Ao ativar um descanso não há base anterior (volume mantido por treino),
    // então aceita distância absoluta e valida só o teto por idade.
    if (proposal.changes.plannedDistance !== undefined) {
      const plannedDistance = proposal.changes.plannedDistance;
      if (activating) {
        if (plannedDistance > 0 && plannedDistance <= 100000) {
          changes.plannedDistance = plannedDistance;
        } else {
          outOfRange = true;
        }
      } else if (deactivating) {
        // Desativar zera a distância no apply; valor enviado é ignorado.
      } else if (session.plannedDistance > 0) {
        if (
          plannedDistance >=
            session.plannedDistance * (1 - MAX_DISTANCE_CHANGE) &&
          plannedDistance <= session.plannedDistance * (1 + MAX_DISTANCE_CHANGE)
        ) {
          changes.plannedDistance = plannedDistance;
        } else {
          outOfRange = true;
        }
      } else {
        outOfRange = true;
      }
    }

    if (changes.plannedDistance !== undefined) {
      const age = await this.athleteProfileService.getAge(userId);
      if (age !== undefined) {
        const distanceKm = changes.plannedDistance / 1000;
        const assessment = assessDistanceForAge(distanceKm, age);
        const adjustment = planAgeAdjustment(age);
        const exceedsAgeCap =
          adjustment?.maxLongRunKm !== undefined &&
          distanceKm > adjustment.maxLongRunKm;

        if (!assessment.allowed || exceedsAgeCap) {
          changes.plannedDistance = undefined;
          ageCapped = true;
        }
      }
    }

    if (proposal.changes.plannedPace !== undefined) {
      const plannedPace = proposal.changes.plannedPace;
      if (activating) {
        if (plannedPace > 0 && plannedPace <= 900) {
          changes.plannedPace = plannedPace;
        } else {
          outOfRange = true;
        }
      } else if (deactivating) {
        // Ignorado: descanso tem pace zerado.
      } else if (session.plannedPace > 0) {
        if (
          plannedPace >= session.plannedPace * (1 - MAX_PACE_CHANGE) &&
          plannedPace <= session.plannedPace * (1 + MAX_PACE_CHANGE)
        ) {
          changes.plannedPace = plannedPace;
        } else {
          outOfRange = true;
        }
      } else {
        outOfRange = true;
      }
    }

    if (proposal.changes.notes) {
      changes.notes = proposal.changes.notes.slice(0, MAX_NOTES_LENGTH);
    }

    if (
      activating &&
      (changes.plannedDistance === undefined ||
        changes.plannedPace === undefined)
    ) {
      return fail(
        'EMPTY_CHANGES',
        `Sessão [${proposal.session}]: para ativar o descanso de ${session.day} como treino preciso de tipo, distância e pace (a distância/pace viajam com o treino de origem, sem recálculo). Nada foi alterado — pode detalhar?`,
      );
    }

    if (Object.keys(changes).length === 0) {
      if (ageCapped) {
        return fail(
          'AGE_CAP',
          `Sessão [${proposal.session}]: não propus a distância por segurança para a sua idade. Nada foi alterado — quer uma opção dentro do limite?`,
        );
      }
      if (outOfRange) {
        return fail(
          'OUT_OF_RANGE',
          `Sessão [${proposal.session}]: não propus porque passou do limite seguro (±25% distância, ±10% pace). Nada foi alterado — quer que eu proponha dentro do limite?`,
        );
      }
      return fail(
        'EMPTY_CHANGES',
        `Sessão [${proposal.session}]: não identifiquei mudança válida (tipo, distância, pace, dia ou observação). Nada foi alterado — pode detalhar o ajuste?`,
      );
    }

    return {
      proposal: {
        session: proposal.session,
        sessionId: session.id,
        planId: session.planId,
        before: {
          day: session.day,
          type: session.type,
          plannedDistance: session.plannedDistance,
          plannedPace: session.plannedPace,
        },
        changes,
        reason: proposal.reason,
      },
    };
  }
}
