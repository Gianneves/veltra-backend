import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { User } from 'src/users/entities/user.entity';
import type { CreateHealthConditionDto } from './dto/create-health-condition.dto';
import type { UpdateHealthConditionDto } from './dto/update-health-condition.dto';
import {
  buildHealthConditionsSnapshot,
  buildHealthConditionsView,
  type HealthConditionsMutationView,
  type HealthConditionsSnapshotResult,
  type HealthConditionsView,
} from './health-conditions-context';
import {
  isHealthConditionCategory,
  type HealthConditionCategory,
} from './health-condition-restriction';
import { HealthCondition } from './entities/health-condition.entity';

const DETAIL_MAX_LENGTH = 500;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class HealthConditionsService {
  constructor(
    @InjectRepository(HealthCondition)
    private readonly conditionRepository: Repository<HealthCondition>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
  ) {}

  async getView(userId: string): Promise<HealthConditionsView> {
    const rows = await this.loadOwnedRows(userId);
    return buildHealthConditionsView(rows ?? [], rows !== null);
  }

  async acceptConsent(
    userId: string,
    now: Date = new Date(),
  ): Promise<HealthConditionsView> {
    const user = await this.findUserConsent(userId);
    if (user && !user.healthConditionConsentAt) {
      await this.userRepository.update(
        { id: user.id, healthConditionConsentAt: IsNull() },
        { healthConditionConsentAt: now },
      );
    }
    return this.getView(userId);
  }

  async revokeConsent(userId: string): Promise<HealthConditionsView> {
    await this.userRepository.manager.transaction(async (manager) => {
      await manager.update(
        User,
        { id: userId },
        { healthConditionConsentAt: null },
      );
      await manager.delete(HealthCondition, { userId });
    });
    return buildHealthConditionsView([], false);
  }

  async createCondition(
    userId: string,
    dto: CreateHealthConditionDto,
  ): Promise<HealthConditionsMutationView> {
    await this.assertConsent(userId);

    const category = this.validateCategory(dto?.category);
    const detail = this.normalizeDetail(dto?.detail);

    const entity = this.conditionRepository.create({
      userId,
      category,
      detail,
    });
    await this.conditionRepository.save(entity);

    return this.buildMutationView(userId);
  }

  async updateCondition(
    userId: string,
    id: string,
    dto: UpdateHealthConditionDto,
  ): Promise<HealthConditionsMutationView> {
    await this.assertConsent(userId);
    const existing = await this.resolveOwnedCondition(userId, id);

    if (dto?.category !== undefined) {
      existing.category = this.validateCategory(dto.category);
    }
    if (dto?.detail !== undefined) {
      existing.detail = this.normalizeDetail(dto.detail);
    }

    await this.conditionRepository.save(existing);
    return this.buildMutationView(userId);
  }

  async deleteCondition(
    userId: string,
    id: string,
  ): Promise<HealthConditionsMutationView> {
    await this.assertConsent(userId);
    const existing = await this.resolveOwnedCondition(userId, id);

    const result = await this.conditionRepository.delete({
      id: existing.id,
      userId,
    });
    if (!result.affected) {
      throw this.notFoundException();
    }

    return this.buildMutationView(userId);
  }

  async getSnapshot(userId: string): Promise<HealthConditionsSnapshotResult> {
    const rows = await this.loadOwnedRows(userId);
    if (rows === null) return null;
    return buildHealthConditionsSnapshot(rows, true);
  }

  private async buildMutationView(
    userId: string,
  ): Promise<HealthConditionsMutationView> {
    const view = await this.getView(userId);
    return { ...view, planAdjustment: null };
  }

  private async loadOwnedRows(
    userId: string,
  ): Promise<HealthCondition[] | null> {
    const user = await this.findUserConsent(userId);
    if (!user?.healthConditionConsentAt) return null;
    return this.conditionRepository.find({
      where: { userId },
      order: { createdAt: 'ASC' },
    });
  }

  private findUserConsent(userId: string): Promise<User | null> {
    return this.userRepository.findOne({
      where: { id: userId },
      select: ['id', 'healthConditionConsentAt'],
    });
  }

  private async assertConsent(userId: string): Promise<void> {
    const user = await this.findUserConsent(userId);
    if (!user?.healthConditionConsentAt) {
      throw new BadRequestException({
        code: 'CONDITION_CONSENT_REQUIRED',
        message:
          'É necessário aceitar o Consentimento de condição de saúde para declarar, editar ou remover condições de saúde.',
      });
    }
  }

  private async resolveOwnedCondition(
    userId: string,
    id: string,
  ): Promise<HealthCondition> {
    if (typeof id !== 'string' || !UUID_PATTERN.test(id)) {
      throw this.notFoundException();
    }
    const existing = await this.conditionRepository.findOne({
      where: { id, userId },
    });
    if (!existing) {
      throw this.notFoundException();
    }
    return existing;
  }

  private validateCategory(value: unknown): HealthConditionCategory {
    if (!isHealthConditionCategory(value)) {
      throw new BadRequestException({
        code: 'INVALID_HEALTH_CONDITION',
        message:
          'Categoria de condição de saúde inválida: escolha uma opção da lista.',
      });
    }
    return value;
  }

  private normalizeDetail(value: unknown): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') {
      throw this.invalidDetailException();
    }
    const trimmed = value.trim();
    if (trimmed.length > DETAIL_MAX_LENGTH) {
      throw this.invalidDetailException();
    }
    return trimmed.length === 0 ? null : trimmed;
  }

  private invalidDetailException(): BadRequestException {
    return new BadRequestException({
      code: 'INVALID_HEALTH_CONDITION',
      message:
        'Detalhe da condição de saúde inválido: informe um texto de até 500 caracteres.',
    });
  }

  private notFoundException(): NotFoundException {
    return new NotFoundException({
      code: 'HEALTH_CONDITION_NOT_FOUND',
      message: 'Condição de saúde não encontrada.',
    });
  }
}
