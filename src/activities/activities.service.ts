import { Injectable } from '@nestjs/common';
import { CreateActivityDto } from './dto/create-activity.dto';
import { Repository, Between, FindOptionsWhere } from 'typeorm';
import { Activity } from './entities/activity.entity';
import { InjectRepository } from '@nestjs/typeorm';
import { User } from 'src/users/entities/user.entity';
import { InsightsService } from 'src/insights/insights.service';
import { AiService } from 'src/ai/ai.service';
import type { StravaLap } from 'src/utils/types';

@Injectable()
export class ActivitiesService {
  constructor(
    @InjectRepository(Activity)
    private readonly activityRepository: Repository<Activity>,
    private readonly insightsService: InsightsService,
    private readonly aiService: AiService,
  ) {}

  async create(
    createActivityDto: CreateActivityDto,
    user?: User,
    generateAI = true,
  ) {
    const activityExist = await this.findOne(
      createActivityDto.activityStravaId,
    );

    if (activityExist) {
      throw new Error('Atividade já registrada.');
    }

    const activity = this.activityRepository.create({
      ...createActivityDto,
      start_date: createActivityDto.startDate,
      start_date_local: createActivityDto.startDateLocal,
      laps: createActivityDto.laps as StravaLap[] | undefined,
    });

    if (user) {
      activity.user = user;
    }

    const savedActivity = await this.activityRepository.save(activity);

    if (generateAI && user) {
      this.generateInsightAndEmbedding(savedActivity, user.id).catch(
        (err: Error) =>
          console.error('Erro ao gerar insight/embedding:', err.message),
      );
    }

    return savedActivity;
  }

  private async generateInsightAndEmbedding(
    activity: Activity,
    userId: string,
  ) {
    const prompt = this.buildActivityPrompt(activity);

    try {
      const vector = await this.aiService.createEmbedding(prompt);
      await this.activityRepository.update(activity.id, {
        embedding: JSON.stringify(vector),
      });
    } catch (error: unknown) {
      console.error('Falha ao gerar embedding:', (error as Error).message);
    }

    await this.insightsService.generateIfMissing(activity, userId);
  }

  private buildActivityPrompt(activity: Activity): string {
    const format = (val: number | undefined | null, suffix = '') =>
      val != null ? `${val}${suffix}` : 'N/A';

    return `
Activity Name: ${activity.name}
Type: ${activity.sport_type}
Distance: ${format(activity.distance, ' km')}
Elapsed Time: ${format(activity.elapsed_time, 's')}
Moving Time: ${format(activity.moving_time, 's')}
Average Speed: ${format(activity.average_speed, ' km/h')}
Max Speed: ${format(activity.max_speed, ' km/h')}
Average Heart Rate: ${format(activity.average_heartrate, ' bpm')}
Max Heart Rate: ${format(activity.max_heartrate, ' bpm')}
Average Cadence: ${format(activity.average_cadence, ' rpm')}
Elevation Gain: ${format(activity.total_elevation_gain, ' m')}
Max Watts: ${format(activity.max_watts, ' W')}
    `.trim();
  }

  async findAll(
    userId: string,
    page = 1,
    limit = 20,
    period?: string,
    year?: string,
  ) {
    const where: FindOptionsWhere<Activity> = { user: { id: userId } };

    if (period && period !== 'all') {
      const now = new Date();
      let from: Date;
      let to: Date = now;

      switch (period) {
        case 'week':
          from = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
          break;
        case 'month':
          from = new Date(now.getFullYear(), now.getMonth(), 1);
          break;
        case 'year': {
          const y =
            year && /^\d{4}$/.test(year)
              ? parseInt(year, 10)
              : now.getFullYear();
          from = new Date(y, 0, 1);
          to = new Date(y + 1, 0, 1);
          break;
        }
        default:
          from = new Date(0);
      }

      where.start_date = Between(from, to);
    }

    const [data, total] = await this.activityRepository.findAndCount({
      where,
      order: { start_date: 'DESC' },
      take: limit,
      skip: (page - 1) * limit,
    });

    return { data, total, page, limit };
  }

  async findYears(userId: string): Promise<number[]> {
    const rows = await this.activityRepository
      .createQueryBuilder('activity')
      .select('EXTRACT(YEAR FROM activity.start_date)', 'year')
      .innerJoin('activity.user', 'user')
      .where('user.id = :userId', { userId })
      .andWhere('activity.start_date IS NOT NULL')
      .distinct(true)
      .orderBy('year', 'DESC')
      .getRawMany<{ year: string }>();

    return rows.map((row) => Number(row.year));
  }

  async findOne(id: string | number) {
    const isUuid =
      typeof id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      );

    if (isUuid) {
      return this.activityRepository.findOneBy({ id: id });
    }

    return this.activityRepository.findOneBy({ activityStravaId: Number(id) });
  }

  async findOneForUser(id: string, userId: string) {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      );

    if (isUuid) {
      return this.activityRepository.findOne({
        where: { id, user: { id: userId } },
      });
    }

    return this.activityRepository.findOne({
      where: { activityStravaId: Number(id), user: { id: userId } },
    });
  }

  async upsert(
    createActivityDto: CreateActivityDto,
    user: User,
  ): Promise<Activity | null> {
    const existing = await this.activityRepository.findOne({
      where: {
        activityStravaId: createActivityDto.activityStravaId,
        user: { id: user.id },
      },
    });

    if (existing) {
      existing.elapsed_time = createActivityDto.elapsed_time;
      existing.moving_time = createActivityDto.moving_time;
      existing.name = createActivityDto.name;
      existing.type = createActivityDto.type;
      existing.sport_type = createActivityDto.sport_type;
      existing.distance = createActivityDto.distance;
      existing.max_speed = createActivityDto.max_speed;
      existing.total_elevation_gain = createActivityDto.total_elevation_gain;
      existing.average_cadence = createActivityDto.average_cadence;
      existing.average_speed = createActivityDto.average_speed;
      existing.start_date = createActivityDto.startDate;
      existing.start_date_local = createActivityDto.startDateLocal;
      existing.timezone = createActivityDto.timezone;
      // Campos vindos apenas do detalhe da atividade (ausentes no summary
      // do Strava): nunca apagar valores já gravados com undefined.
      if (createActivityDto.laps != null) {
        existing.laps = createActivityDto.laps as StravaLap[] | undefined;
      }
      if (createActivityDto.average_heartrate != null) {
        existing.average_heartrate = createActivityDto.average_heartrate;
      }
      if (createActivityDto.max_heartrate != null) {
        existing.max_heartrate = createActivityDto.max_heartrate;
      }
      if (createActivityDto.max_watts != null) {
        existing.max_watts = createActivityDto.max_watts;
      }
      if (createActivityDto.suffer_score != null) {
        existing.suffer_score = createActivityDto.suffer_score;
      }

      return this.activityRepository.save(existing);
    }

    // A coluna activityStravaId é única: se o ID já pertence a outro atleta,
    // não atualiza o registro alheio nem tenta criar outro (estouraria a
    // restrição). Quem chama interrompe o fluxo daquela atividade.
    const otherOwner = await this.activityRepository.findOneBy({
      activityStravaId: createActivityDto.activityStravaId,
    });
    if (otherOwner) return null;

    return this.create(createActivityDto, user, false);
  }

  async findByStravaId(activityStravaId: number, userId: string) {
    return this.activityRepository.findOne({
      where: { activityStravaId, user: { id: userId } },
    });
  }

  async remove(activity: Activity) {
    await this.activityRepository.remove(activity);
  }
}
