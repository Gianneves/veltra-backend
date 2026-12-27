import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from 'src/users/entities/user.entity';
import {
  BODY_MEASUREMENT_FIELDS,
  buildBodyMeasurementsSnapshot,
  buildBodyMeasurementsView,
  type BodyMeasurementValues,
  type BodyMeasurementsSnapshotResult,
  type BodyMeasurementsView,
} from './body-measurements-context';
import type { PutBodyMeasurementDto } from './dto/put-body-measurement.dto';
import { BodyMeasurement } from './entities/body-measurement.entity';

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

@Injectable()
export class BodyMeasurementsService {
  constructor(
    @InjectRepository(BodyMeasurement)
    private readonly measurementRepository: Repository<BodyMeasurement>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
  ) {}

  async getView(userId: string): Promise<BodyMeasurementsView> {
    const rows = await this.loadOwnedRows(userId);
    if (!rows) return buildBodyMeasurementsView([], false);
    return buildBodyMeasurementsView(rows, true);
  }

  async saveMeasurement(
    userId: string,
    date: string,
    dto: PutBodyMeasurementDto,
    now: Date = new Date(),
  ): Promise<BodyMeasurementsView> {
    await this.assertConsent(userId);

    const validDate = this.validateDate(date, now);
    const values = this.normalizeValues(dto);
    if (BODY_MEASUREMENT_FIELDS.every((field) => values[field] === null)) {
      throw new BadRequestException({
        code: 'EMPTY_BODY_MEASUREMENTS',
        message:
          'Informe ao menos uma medida corporal com valor finito e positivo.',
      });
    }

    const existing = await this.measurementRepository.findOne({
      where: { userId, date: validDate },
    });

    if (existing) {
      for (const field of BODY_MEASUREMENT_FIELDS) {
        existing[field] = values[field];
      }
      await this.measurementRepository.save(existing);
    } else {
      const created = this.measurementRepository.create({
        userId,
        date: validDate,
        ...values,
      });
      await this.measurementRepository.save(created);
    }

    return this.getView(userId);
  }

  async deleteMeasurement(
    userId: string,
    date: string,
  ): Promise<BodyMeasurementsView> {
    await this.assertConsent(userId);

    const validDate = this.validateDate(date, new Date());
    const result = await this.measurementRepository.delete({
      userId,
      date: validDate,
    });
    if (!result.affected) {
      throw new NotFoundException({
        code: 'BODY_MEASUREMENT_NOT_FOUND',
        message: 'Não há medidas corporais registradas para esta data.',
      });
    }

    return this.getView(userId);
  }

  async acceptConsent(
    userId: string,
    now: Date = new Date(),
  ): Promise<BodyMeasurementsView> {
    const user = await this.userRepository.findOne({
      where: { id: userId },
      select: ['id', 'bodyMeasurementsConsentAt'],
    });
    if (user && !user.bodyMeasurementsConsentAt) {
      await this.userRepository.update(user.id, {
        bodyMeasurementsConsentAt: now,
      });
    }
    return this.getView(userId);
  }

  async revokeConsent(userId: string): Promise<BodyMeasurementsView> {
    await this.userRepository.manager.transaction(async (manager) => {
      await manager.update(
        User,
        { id: userId },
        { bodyMeasurementsConsentAt: null },
      );
      await manager.delete(BodyMeasurement, { userId });
    });
    return buildBodyMeasurementsView([], false);
  }

  async getSnapshot(userId: string): Promise<BodyMeasurementsSnapshotResult> {
    const rows = await this.loadOwnedRows(userId);
    if (!rows) return null;
    return buildBodyMeasurementsSnapshot(rows, true);
  }

  private async loadOwnedRows(
    userId: string,
  ): Promise<BodyMeasurement[] | null> {
    if (!(await this.hasConsent(userId))) return null;
    return this.measurementRepository.find({
      where: { userId },
      order: { date: 'DESC' },
    });
  }

  private async hasConsent(userId: string): Promise<boolean> {
    const user = await this.userRepository.findOne({
      where: { id: userId },
      select: ['id', 'bodyMeasurementsConsentAt'],
    });
    return Boolean(user?.bodyMeasurementsConsentAt);
  }

  private async assertConsent(userId: string): Promise<void> {
    if (!(await this.hasConsent(userId))) {
      throw new BadRequestException({
        code: 'CONSENT_REQUIRED',
        message:
          'É necessário aceitar o Consentimento de medidas corporais para registrar ou excluir medidas.',
      });
    }
  }

  private validateDate(date: string, now: Date): string {
    const match = typeof date === 'string' ? DATE_PATTERN.exec(date) : null;
    if (!match) {
      throw this.invalidDateException();
    }

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const candidate = new Date(0);
    candidate.setUTCHours(0, 0, 0, 0);
    candidate.setUTCFullYear(year, month - 1, day);
    if (
      candidate.getUTCFullYear() !== year ||
      candidate.getUTCMonth() !== month - 1 ||
      candidate.getUTCDate() !== day
    ) {
      throw this.invalidDateException();
    }

    const localToday = `${now.getFullYear()}-${String(
      now.getMonth() + 1,
    ).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (date > localToday) {
      throw this.invalidDateException();
    }

    return date;
  }

  private invalidDateException(): BadRequestException {
    return new BadRequestException({
      code: 'INVALID_MEASUREMENT_DATE',
      message:
        'Data de medida inválida: informe uma data real em YYYY-MM-DD que não esteja no futuro.',
    });
  }

  private normalizeValues(dto: PutBodyMeasurementDto): BodyMeasurementValues {
    const values = {} as BodyMeasurementValues;
    for (const field of BODY_MEASUREMENT_FIELDS) {
      const raw = dto?.[field];
      if (raw === undefined || raw === null) {
        values[field] = null;
        continue;
      }
      if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
        throw new BadRequestException({
          message:
            'Valor de medida corporal inválido: informe um número finito e positivo.',
        });
      }
      values[field] = raw;
    }
    return values;
  }
}
