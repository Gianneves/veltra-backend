import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ExerciseCatalogItem } from './entities/exercise-catalog-item.entity';

export interface ExerciseCatalogItemView {
  id: string;
  name: string;
  attribution: string;
  author: string;
  license: string;
  image_attribution: string;
  image_author: string;
  image_license: string;
}

export interface ExerciseCatalogImage {
  data: Buffer;
  contentType: string;
}

const CATALOG_VIEW_FIELDS: (keyof ExerciseCatalogItem)[] = [
  'id',
  'name',
  'attribution',
  'author',
  'license',
  'imageAttribution',
  'imageAuthor',
  'imageLicense',
];

@Injectable()
export class ExerciseCatalogService {
  constructor(
    @InjectRepository(ExerciseCatalogItem)
    private readonly repository: Repository<ExerciseCatalogItem>,
  ) {}

  async search(query: unknown): Promise<ExerciseCatalogItemView[]> {
    if (typeof query !== 'string' || query.trim().length === 0) {
      throw new BadRequestException({
        code: 'INVALID_CATALOG_QUERY',
        message: 'Informe um termo de busca não vazio para o catálogo.',
      });
    }

    const term = this.normalize(query.trim());

    // O catálogo é referência global sem dado pessoal: a consulta não filtra
    // por userId (exceção justificada à regra de escopo do backend).
    const items = await this.repository.find({
      select: CATALOG_VIEW_FIELDS,
    });

    return items
      .filter((item) => this.normalize(item.name).includes(term))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
      .map((item) => this.toView(item));
  }

  async getImage(id: string): Promise<ExerciseCatalogImage> {
    this.assertUuid(id);

    // O catálogo é referência global sem dado pessoal: a consulta não filtra
    // por userId (exceção justificada à regra de escopo do backend).
    const item = await this.repository.findOne({
      where: { id },
      select: ['id', 'imageData', 'imageContentType'],
    });

    if (!item || !item.imageData || !item.imageContentType) {
      throw this.imageNotFound();
    }

    return {
      data: item.imageData,
      contentType: item.imageContentType,
    };
  }

  private normalize(value: string): string {
    return value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  private toView(item: ExerciseCatalogItem): ExerciseCatalogItemView {
    return {
      id: item.id,
      name: item.name,
      attribution: item.attribution,
      author: item.author,
      license: item.license,
      image_attribution: item.imageAttribution,
      image_author: item.imageAuthor,
      image_license: item.imageLicense,
    };
  }

  private assertUuid(id: unknown): asserts id is string {
    const valid =
      typeof id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      );
    if (!valid) {
      throw this.imageNotFound();
    }
  }

  private imageNotFound(): NotFoundException {
    return new NotFoundException({
      code: 'EXERCISE_CATALOG_NOT_FOUND',
      message: 'Exercício do catálogo não encontrado.',
    });
  }
}
