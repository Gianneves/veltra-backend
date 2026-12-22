import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import { hasHealthSignal } from 'src/ai/model-router';
import { DiscomfortReport } from './entities/discomfort-report.entity';

@Injectable()
export class HealthGuidanceService {
  constructor(
    @InjectRepository(DiscomfortReport)
    private readonly reportRepository: Repository<DiscomfortReport>,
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
