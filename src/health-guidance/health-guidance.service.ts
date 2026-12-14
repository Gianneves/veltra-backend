import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import { AiService } from 'src/ai/ai.service';
import { hasHealthSignal } from 'src/ai/model-router';
import { CoachMessage } from 'src/coach/entities/coach-message.entity';
import type { ValidatedProposal } from 'src/coach/proposal-validation.service';
import { assessDistanceForAge, planAgeAdjustment } from 'src/health/age-policy';
import { AthleteProfileService } from 'src/training-plans/athlete-profile.service';
import { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import { TrainingPlansService } from 'src/training-plans/training-plans.service';
import { DiscomfortReport } from './entities/discomfort-report.entity';
import {
  buildHealthRiskContext,
  type HealthRiskHistoryMessage,
  type HealthRiskSessionReference,
} from './health-risk-context';
import { maxRisk, type HealthRisk } from './health-risk';
import {
  decorateGuidanceProposals,
  type GuidanceProposal,
  type GuidanceProposalKind,
} from './guidance-proposal';

export interface GuidanceDecision {
  proposalKey: string;
  kind: GuidanceProposalKind;
  decision: 'applied' | 'rejected';
  changes: ValidatedProposal['changes'];
  reason: { proposal: string; athlete?: string };
  decidedAt: string;
}

export interface GuidanceReportView {
  id: string;
  conversationId: string;
  status: DiscomfortReport['status'];
  risk: HealthRisk | null;
  returnSessionId: string | null;
  guidanceMessageId: string | null;
  followUpMessageId: string | null;
  question: string | null;
  decisions: GuidanceDecision[];
  followUpAskedAt: string | null;
  followUpAnsweredAt: string | null;
  createdAt: string | null;
}

const INVALID_CONVERSATION_MESSAGE =
  'conversationId deve ser o identificador da conversa do relato.';
const REPORT_NOT_FOUND_MESSAGE = 'Relato não encontrado.';

const RETURN_SESSION_DISTANCE_METERS = 3000;
const RETURN_SESSION_MIN_METERS = 2000;
const RETURN_SESSION_MAX_METERS = 5000;
const RETURN_SESSION_MIN_PACE = 320;
const RETURN_SESSION_MAX_PACE = 540;
const RETURN_SESSION_FALLBACK_PACE = 420;
const RETURN_SESSION_NOTE =
  'Sessão de retorno: corra leve para sentir como o corpo responde antes de retomar o plano.';
const NO_REST_DAY_MESSAGE =
  'Não encontrei um dia de descanso futuro nesta semana nem na próxima para a sessão de retorno. Nada foi alterado.';
const RETURN_SESSION_AGE_CAP_MESSAGE =
  'Sessão de retorno: não propus 3 km por segurança para a sua idade. Nada foi alterado — quer uma opção dentro do limite?';

export interface ReturnSessionRejection {
  code: 'NO_REST_DAY' | 'AGE_CAP';
  message: string;
}

export interface ReturnSessionProposalResult {
  proposal?: ValidatedProposal;
  rejection?: ReturnSessionRejection;
}

@Injectable()
export class HealthGuidanceService {
  constructor(
    @InjectRepository(DiscomfortReport)
    private readonly reportRepository: Repository<DiscomfortReport>,
    @InjectRepository(CoachMessage)
    private readonly messageRepository: Repository<CoachMessage>,
    @InjectRepository(TrainingSession)
    private readonly sessionRepository: Repository<TrainingSession>,
    private readonly athleteProfileService: AthleteProfileService,
    private readonly aiService: AiService,
    private readonly trainingPlansService: TrainingPlansService,
  ) {}

  /**
   * Devolve o relato não fechado da conversa e o mantém como ciclo atual.
   * Só abre um relato novo quando não há relato aberto e o texto tem sinal
   * de saúde. O texto livre continua em `coach_messages`.
   */
  async attachReport(
    userId: string,
    conversationId: string,
    text: string,
  ): Promise<DiscomfortReport | null> {
    const open = await this.reportRepository.findOne({
      where: {
        userId,
        conversationId,
        status: Not('closed'),
      },
      order: { createdAt: 'DESC' },
    });
    if (open) return open;
    if (!hasHealthSignal(text)) return null;

    const report = this.reportRepository.create({
      userId,
      conversationId,
      status: 'guidance',
      risk: null,
    });
    return this.reportRepository.save(report);
  }

  /**
   * Classifica a mensagem do relato e grava o maior risco observado. Falha,
   * timeout, saída inválida ou ausência de fornecedor chegam como `null` e
   * viram `professional`; a dúvida nunca vira `self_care`. Fora de
   * `self_care`, o relato fecha.
   */
  async classifyReport(
    userId: string,
    report: DiscomfortReport,
    message: string,
    history: HealthRiskHistoryMessage[],
    session?: HealthRiskSessionReference | null,
  ): Promise<DiscomfortReport> {
    if (report.userId !== userId) {
      throw new ForbiddenException('Relato não pertence ao usuário.');
    }

    const context = buildHealthRiskContext({ message, history, session });
    const assessed = await this.aiService.assessHealthRisk(context);
    const risk = maxRisk(report.risk ?? null, assessed ?? 'professional');

    report.risk = risk;
    // Fechar em T02 vale só para o relato em `guidance`; os estados da sessão
    // de retorno e do acompanhamento são tratados nas T04–T05.
    if (risk !== 'self_care' && report.status === 'guidance') {
      report.status = 'closed';
    }

    return this.reportRepository.save(report);
  }

  /**
   * Propostas de plano só existem para relato ausente ou `self_care`. Relato
   * presente com risco nulo continua bloqueando, preservando a regra da T01
   * até a primeira classificação.
   */
  allowsPlanProposals(report: DiscomfortReport | null | undefined): boolean {
    if (!report) return true;
    const risk: HealthRisk | null | undefined = report.risk;
    return risk === 'self_care';
  }

  /**
   * Decora as propostas validadas do relato com `kind`, `key` e `reportId`.
   * Chat sem relato (ou fora de `self_care`) devolve a proposta do chat, sem
   * esses campos.
   */
  decorateProposals(
    report: DiscomfortReport | null | undefined,
    proposals: ValidatedProposal[],
    generatedAt: Date,
  ): ValidatedProposal[] {
    if (!report || proposals.length === 0) return proposals;
    if (!this.allowsPlanProposals(report)) return proposals;
    return decorateGuidanceProposals(report.id, proposals, generatedAt);
  }

  /**
   * Monta a proposta de sessão de retorno a partir do próximo descanso depois
   * de hoje (semana atual ou seguinte). O servidor escolhe o dia, a distância
   * fixa e o pace de recuperação do plano; o modelo só declara kind e motivo.
   */
  async buildReturnSessionProposal(
    userId: string,
    reason: string,
  ): Promise<ReturnSessionProposalResult> {
    const weekStart = currentWeekStart(new Date());
    const nextWeekStart = new Date(weekStart);
    nextWeekStart.setDate(nextWeekStart.getDate() + 7);
    const endWeek = new Date(weekStart);
    endWeek.setDate(endWeek.getDate() + 14);

    const sessions = await this.sessionRepository.find({
      where: {
        plan: {
          userId,
          weekStart: In([weekStart.toISOString(), nextWeekStart.toISOString()]),
        },
      },
      relations: ['plan'],
      order: { dayOrder: 'ASC' },
    });

    const inRange = sessions.filter((session) => {
      const plan = session.plan;
      if (!plan || plan.userId !== userId) return false;
      const planWeekStart = new Date(plan.weekStart);
      return planWeekStart >= weekStart && planWeekStart < endWeek;
    });

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    let chosen: { session: TrainingSession; date: Date } | null = null;
    for (const session of inRange) {
      if (session.type !== 'rest' || !session.plan) continue;
      const date = sessionDate(session.plan.weekStart, session.dayOrder ?? 0);
      if (date.getTime() <= today.getTime()) continue;
      const dayOrder = session.dayOrder ?? 0;
      const chosenDayOrder = chosen?.session.dayOrder ?? 0;
      if (
        !chosen ||
        date.getTime() < chosen.date.getTime() ||
        (date.getTime() === chosen.date.getTime() && dayOrder < chosenDayOrder)
      ) {
        chosen = { session, date };
      }
    }

    if (!chosen) {
      return {
        rejection: { code: 'NO_REST_DAY', message: NO_REST_DAY_MESSAGE },
      };
    }

    const age = await this.athleteProfileService.getAge(userId);
    if (age !== undefined) {
      const distanceKm = RETURN_SESSION_DISTANCE_METERS / 1000;
      const assessment = assessDistanceForAge(distanceKm, age);
      const adjustment = planAgeAdjustment(age);
      const exceedsAgeCap =
        adjustment?.maxLongRunKm !== undefined &&
        distanceKm > adjustment.maxLongRunKm;
      if (!assessment.allowed || exceedsAgeCap) {
        return {
          rejection: {
            code: 'AGE_CAP',
            message: RETURN_SESSION_AGE_CAP_MESSAGE,
          },
        };
      }
    }

    const rest = chosen.session;
    const plannedDistance = clampMeters(
      RETURN_SESSION_DISTANCE_METERS,
      RETURN_SESSION_MIN_METERS,
      RETURN_SESSION_MAX_METERS,
    );
    const plannedPace = this.resolveReturnSessionPace(inRange, rest.planId);

    return {
      proposal: {
        kind: 'return_session',
        sessionId: rest.id,
        planId: rest.planId,
        before: {
          day: rest.day,
          type: 'rest',
          plannedDistance: 0,
          plannedPace: 0,
        },
        changes: {
          type: 'recovery',
          plannedDistance,
          plannedPace,
          notes: RETURN_SESSION_NOTE,
        },
        reason,
      },
    };
  }

  /**
   * Guarda a última mensagem do coach com as propostas vigentes do relato.
   * As decisões já registradas continuam na linha; a gravação só troca o
   * vínculo da mensagem.
   */
  recordGuidanceMessage(
    report: DiscomfortReport,
    messageId: string,
  ): Promise<DiscomfortReport> {
    report.guidanceMessageId = messageId;
    return this.reportRepository.save(report);
  }

  /**
   * Lista os relatos da conversa, escopados pelo usuário. Conversa
   * inexistente ou de outro atleta devolve lista vazia, sem revelar nada.
   */
  async listReports(
    userId: string,
    conversationId: string | undefined,
  ): Promise<GuidanceReportView[]> {
    if (!conversationId || !isUuid(conversationId)) {
      throw new BadRequestException({
        code: 'INVALID_CONVERSATION',
        message: INVALID_CONVERSATION_MESSAGE,
      });
    }

    const reports = await this.reportRepository.find({
      where: { userId, conversationId },
      order: { createdAt: 'ASC' },
    });

    for (const report of reports) {
      if (report.status !== 'awaiting_return') continue;

      let shouldClose = !report.returnSessionId;
      if (!shouldClose && report.returnSessionId) {
        const session = await this.sessionRepository.findOne({
          where: { id: report.returnSessionId, plan: { userId } },
          relations: ['plan'],
        });
        if (
          !session ||
          session.type === 'rest' ||
          (session.plan && session.plan.userId !== userId)
        ) {
          shouldClose = true;
        }
      }

      if (shouldClose) {
        report.status = 'closed';
        await this.reportRepository.save(report);
      }
    }

    return reports.map((report) => this.toView(report));
  }

  /**
   * Aplica ou rejeita a proposta do relato. As decisões são append-only e a
   * linha do relato é travada durante a escrita; aplicar chama a edição de
   * sessão antes de anexar `applied`, e uma recusa de regra não grava nada.
   */
  async decideProposal(
    userId: string,
    reportId: string,
    proposalKey: string,
    decision: 'applied' | 'rejected',
    reason?: string,
  ): Promise<GuidanceReportView> {
    if (!isUuid(reportId)) {
      throw new NotFoundException(REPORT_NOT_FOUND_MESSAGE);
    }

    const athleteReason = reason?.trim();
    const now = new Date();

    const report = await this.reportRepository.manager.transaction(
      async (manager) => {
        const repository = manager.getRepository(DiscomfortReport);
        const locked = await repository.findOne({
          where: { id: reportId, userId },
          lock: { mode: 'pessimistic_write' },
        });

        if (!locked) {
          throw new NotFoundException(REPORT_NOT_FOUND_MESSAGE);
        }

        // Depois que uma mensagem escala o risco, o relato fecha e nenhuma
        // proposta volta a valer: a mensagem antiga continua no histórico,
        // mas a decisão não pode aplicá-la (§2.2 e §6.1 da spec).
        if (!this.allowsPlanProposals(locked)) {
          throw new BadRequestException({
            code: 'PROPOSAL_NOT_FOUND',
            message:
              'O relato não permite mais ajustes no plano. Nada foi alterado.',
          });
        }

        const decisions = (locked.decisions ?? []) as GuidanceDecision[];

        if (decisions.some((item) => item.proposalKey === proposalKey)) {
          throw new BadRequestException({
            code: 'PROPOSAL_DECIDED',
            message: 'Esta proposta já foi decidida. Recarregue a conversa.',
          });
        }

        const proposal = await this.findProposal(locked, proposalKey);

        if (!proposal) {
          throw new BadRequestException({
            code: 'PROPOSAL_NOT_FOUND',
            message:
              'Esta proposta não está mais disponível. Peça a orientação de novo.',
          });
        }

        if (decision === 'applied') {
          if (
            proposal.kind === 'return_session' &&
            locked.status !== 'guidance'
          ) {
            throw new BadRequestException({
              code: 'PROPOSAL_NOT_FOUND',
              message:
                'A sessão de retorno desta proposta não está mais disponível. Peça a orientação de novo.',
            });
          }

          const updated = await this.trainingPlansService.updateSession(
            proposal.planId,
            proposal.sessionId,
            userId,
            proposal.changes,
          );
          if (!updated) {
            throw new BadRequestException({
              code: 'PROPOSAL_NOT_FOUND',
              message:
                'A sessão desta proposta não está mais no plano. Peça a orientação de novo.',
            });
          }

          if (proposal.kind === 'return_session') {
            locked.returnSessionId = proposal.sessionId;
            locked.status = 'awaiting_return';
          }
        }

        const entry: GuidanceDecision = {
          proposalKey: proposal.key,
          kind: proposal.kind ?? 'session_change',
          decision,
          changes: proposal.changes,
          reason: {
            proposal: proposal.reason,
            ...(athleteReason ? { athlete: athleteReason } : {}),
          },
          decidedAt: now.toISOString(),
        };

        locked.decisions = [...decisions, entry];
        return repository.save(locked);
      },
    );

    return this.toView(report);
  }

  async deleteReportsForConversations(
    userId: string,
    conversationIds: string[],
  ): Promise<void> {
    if (conversationIds.length === 0) return;
    await this.reportRepository.delete({
      userId,
      conversationId: In(conversationIds),
    });
  }

  /**
   * A proposta vigente mora na última mensagem do coach apontada por
   * `guidanceMessageId`, que precisa pertencer à conversa do relato. Proposta
   * de mensagem antiga devolve `null` (e a rota responde `PROPOSAL_NOT_FOUND`).
   */
  private async findProposal(
    report: DiscomfortReport,
    proposalKey: string,
  ): Promise<GuidanceProposal | null> {
    if (!report.guidanceMessageId) return null;

    const message = await this.messageRepository.findOne({
      where: {
        id: report.guidanceMessageId,
        conversationId: report.conversationId,
      },
    });
    const proposals = (message?.proposals ?? []) as GuidanceProposal[];

    return (
      proposals.find(
        (item) => item.key === proposalKey && item.reportId === report.id,
      ) ?? null
    );
  }

  private resolveReturnSessionPace(
    sessions: TrainingSession[],
    planId: string,
  ): number {
    const planSessions = sessions
      .filter((session) => session.planId === planId)
      .sort((a, b) => (a.dayOrder ?? 0) - (b.dayOrder ?? 0));

    const recovery = planSessions.find(
      (session) => session.type === 'recovery' && session.plannedPace > 0,
    );
    if (recovery) return recovery.plannedPace;

    const easy = planSessions.find(
      (session) => session.type === 'easy' && session.plannedPace > 0,
    );
    if (easy) {
      return Math.round(
        clampNumber(
          easy.plannedPace + 20,
          RETURN_SESSION_MIN_PACE,
          RETURN_SESSION_MAX_PACE,
        ),
      );
    }

    return RETURN_SESSION_FALLBACK_PACE;
  }

  private toView(report: DiscomfortReport): GuidanceReportView {
    return {
      id: report.id,
      conversationId: report.conversationId,
      status: report.status,
      risk: report.risk ?? null,
      returnSessionId: report.returnSessionId ?? null,
      guidanceMessageId: report.guidanceMessageId ?? null,
      followUpMessageId: report.followUpMessageId ?? null,
      question: null,
      decisions: (report.decisions ?? []) as GuidanceDecision[],
      followUpAskedAt: report.followUpAskedAt?.toISOString() ?? null,
      followUpAnsweredAt: report.followUpAnsweredAt?.toISOString() ?? null,
      createdAt: report.createdAt?.toISOString() ?? null,
    };
  }
}

function currentWeekStart(now: Date): Date {
  const weekStart = new Date(now);
  weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
  weekStart.setHours(0, 0, 0, 0);
  return weekStart;
}

function sessionDate(weekStart: string, dayOrder: number): Date {
  const date = new Date(weekStart);
  date.setDate(date.getDate() + dayOrder);
  date.setHours(0, 0, 0, 0);
  return date;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clampMeters(value: number, min: number, max: number): number {
  return clampNumber(value, min, max);
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}
