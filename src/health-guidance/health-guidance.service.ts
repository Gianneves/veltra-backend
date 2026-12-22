import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import { AiService } from 'src/ai/ai.service';
import { hasHealthSignal } from 'src/ai/model-router';
import { DiscomfortReport } from './entities/discomfort-report.entity';
import {
  buildHealthRiskContext,
  type HealthRiskHistoryMessage,
  type HealthRiskSessionReference,
} from './health-risk-context';
import { maxRisk, type HealthRisk } from './health-risk';

@Injectable()
export class HealthGuidanceService {
  constructor(
    @InjectRepository(DiscomfortReport)
    private readonly reportRepository: Repository<DiscomfortReport>,
    private readonly aiService: AiService,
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
}
