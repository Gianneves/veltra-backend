import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ExerciseCatalogItem } from './entities/exercise-catalog-item.entity';
import {
  ExerciseCatalogService,
  type ExerciseCatalogItemView,
} from './exercise-catalog.service';

const ID_SUPINO_RETO = '0190a000-0000-7000-8000-000000000001';
const ID_TRICEPS_TESTA = '0190a000-0000-7000-8000-000000000002';
const ID_SUPINO_INCLINADO = '0190a000-0000-7000-8000-000000000003';
const ID_REMADA = '0190a000-0000-7000-8000-000000000004';
const ID_SEM_IMAGEM = '0190a000-0000-7000-8000-000000000005';
const ID_JPEG = '0190a000-0000-7000-8000-000000000006';
const ID_WEBP = '0190a000-0000-7000-8000-000000000007';

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const WEBP_BYTES = Buffer.from('RIFF....WEBP');

interface CatalogRow {
  id: string;
  sourceId: string;
  name: string;
  attribution: string;
  author: string;
  license: string;
  imageAttribution: string;
  imageAuthor: string;
  imageLicense: string;
  imageData: Buffer | null;
  imageContentType: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const FIXED_DATE = new Date('2026-12-28T10:00:00.000Z');

function makeRow(overrides: Partial<CatalogRow>): CatalogRow {
  return {
    id: ID_SUPINO_RETO,
    sourceId: 'source-1',
    name: 'Supino reto',
    attribution: 'wger',
    author: 'Autor do exercício',
    license: 'CC-BY-SA 3.0',
    imageAttribution: 'wger',
    imageAuthor: 'Autor da imagem',
    imageLicense: 'CC-BY-SA 3.0',
    imageData: PNG_BYTES,
    imageContentType: 'image/png',
    createdAt: FIXED_DATE,
    updatedAt: FIXED_DATE,
    ...overrides,
  };
}

const ROWS: CatalogRow[] = [
  makeRow({ id: ID_SUPINO_RETO, sourceId: '1', name: 'Supino reto' }),
  makeRow({
    id: ID_TRICEPS_TESTA,
    sourceId: '2',
    name: 'Tríceps testa',
    imageData: JPEG_BYTES,
    imageContentType: 'image/jpeg',
  }),
  makeRow({
    id: ID_SUPINO_INCLINADO,
    sourceId: '3',
    name: 'Supino inclinado',
    imageData: WEBP_BYTES,
    imageContentType: 'image/webp',
  }),
  makeRow({
    id: ID_REMADA,
    sourceId: '4',
    name: 'Remada curvada',
    imageData: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    imageContentType: 'image/png',
  }),
  makeRow({
    id: ID_SEM_IMAGEM,
    sourceId: '5',
    name: 'Prancha isométrica',
    imageData: null,
    imageContentType: null,
  }),
  makeRow({
    id: ID_JPEG,
    sourceId: '6',
    name: 'Agachamento livre',
    imageData: JPEG_BYTES,
    imageContentType: 'image/jpeg',
  }),
  makeRow({
    id: ID_WEBP,
    sourceId: '7',
    name: 'Flexão de braço',
    imageData: WEBP_BYTES,
    imageContentType: 'image/webp',
  }),
];

type SelectOption = Record<string, boolean> | string[] | undefined;

function pickFields(
  row: CatalogRow,
  select: SelectOption,
): Record<string, unknown> {
  if (select === undefined) {
    // Espelha `imageData` com `select: false` na entidade.
    const { imageData: _omitted, ...rest } = row;
    void _omitted;
    return { ...rest };
  }
  const keys = Array.isArray(select)
    ? select
    : Object.entries(select)
        .filter(([, enabled]) => enabled)
        .map(([key]) => key);
  return Object.fromEntries(
    keys
      .filter((key) => key in row)
      .map((key) => [key, row[key as keyof CatalogRow]]),
  );
}

function createRepository() {
  const repository = {
    find: jest.fn((options?: { select?: SelectOption }) =>
      Promise.resolve(ROWS.map((row) => pickFields(row, options?.select))),
    ),
    findOne: jest.fn(
      (options: { where?: { id?: string }; select?: SelectOption }) => {
        const found = ROWS.find((row) => row.id === options.where?.id);
        return Promise.resolve(
          found ? pickFields(found, options.select) : null,
        );
      },
    ),
  };
  return repository;
}

function expectApiError(error: unknown, status: number, code: string): void {
  expect(error).toBeInstanceOf(
    status === 400 ? BadRequestException : NotFoundException,
  );
  const exception = error as BadRequestException | NotFoundException;
  expect(exception.getStatus()).toBe(status);
  const response = exception.getResponse() as {
    code?: unknown;
    message?: unknown;
  };
  expect(response.code).toBe(code);
  expect(typeof response.message).toBe('string');
  expect(String(response.message)).not.toHaveLength(0);
}

const VIEW_FIELDS = [
  'attribution',
  'author',
  'id',
  'image_attribution',
  'image_author',
  'image_license',
  'license',
  'name',
];

describe('ExerciseCatalogService', () => {
  let service: ExerciseCatalogService;
  let repository: ReturnType<typeof createRepository>;

  beforeEach(async () => {
    repository = createRepository();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ExerciseCatalogService,
        {
          provide: getRepositoryToken(ExerciseCatalogItem),
          useValue: repository,
        },
      ],
    }).compile();

    service = module.get(ExerciseCatalogService);
  });

  it('busca por trecho sem diferenciar caixa e acentos, com trim, todos os correspondentes e ordem pt-BR', async () => {
    const supinos = await service.search('  SUPINO  ');
    expect(supinos.map((item) => item.name)).toEqual([
      'Supino inclinado',
      'Supino reto',
    ]);

    const triceps = await service.search('triceps');
    expect(triceps.map((item) => item.name)).toEqual(['Tríceps testa']);

    const acentuado = await service.search('Tríceps');
    expect(acentuado.map((item) => item.name)).toEqual(['Tríceps testa']);

    const trechoNoMeio = await service.search('curvada');
    expect(trechoNoMeio.map((item) => item.name)).toEqual(['Remada curvada']);

    const comAcentoNaQuery = await service.search('flexao');
    expect(comAcentoNaQuery.map((item) => item.name)).toEqual([
      'Flexão de braço',
    ]);
  });

  it('recusa q ausente, vazio ou só espaços com INVALID_CATALOG_QUERY', async () => {
    const invalidQueries: unknown[] = [undefined, null, '', '   ', '\t\n'];

    for (const query of invalidQueries) {
      let error: unknown;
      try {
        await service.search(query);
      } catch (caught) {
        error = caught;
      }
      expectApiError(error, 400, 'INVALID_CATALOG_QUERY');
    }

    expect(repository.find).not.toHaveBeenCalled();
  });

  it('devolve [] sem correspondência e campos de atribuição/licença sem binário', async () => {
    const empty = await service.search('inexistente');
    expect(empty).toEqual([]);

    const results = await service.search('supino');
    expect(results).toHaveLength(2);

    for (const item of results) {
      expect(Object.keys(item).sort()).toEqual(VIEW_FIELDS);
      expect(item).not.toHaveProperty('imageData');
      expect(item).not.toHaveProperty('imageContentType');
      expect(item.attribution).toBeTruthy();
      expect(item.author).toBeTruthy();
      expect(item.license).toBeTruthy();
      expect(item.image_attribution).toBeTruthy();
      expect(item.image_author).toBeTruthy();
      expect(item.image_license).toBeTruthy();
    }

    const findOptions = repository.find.mock.calls[0]?.[0] as {
      select?: SelectOption;
    };
    const selected = Array.isArray(findOptions?.select)
      ? findOptions.select
      : Object.entries(findOptions?.select ?? {})
          .filter(([, enabled]) => enabled)
          .map(([key]) => key);
    expect(selected).not.toContain('imageData');
    expect(selected).not.toContain('imageContentType');
    expect(selected).toEqual(
      expect.arrayContaining([
        'id',
        'name',
        'attribution',
        'author',
        'license',
        'imageAttribution',
        'imageAuthor',
        'imageLicense',
      ]),
    );
  });

  it('devolve imagem e content type por id e 404 para id malformado, inexistente ou sem imagem', async () => {
    await expect(service.getImage(ID_SUPINO_RETO)).resolves.toEqual({
      data: PNG_BYTES,
      contentType: 'image/png',
    });
    await expect(service.getImage(ID_JPEG)).resolves.toEqual({
      data: JPEG_BYTES,
      contentType: 'image/jpeg',
    });
    await expect(service.getImage(ID_WEBP)).resolves.toEqual({
      data: WEBP_BYTES,
      contentType: 'image/webp',
    });

    repository.findOne.mockClear();

    for (const invalidId of ['nao-e-uuid', '123', '']) {
      let error: unknown;
      try {
        await service.getImage(invalidId);
      } catch (caught) {
        error = caught;
      }
      expectApiError(error, 404, 'EXERCISE_CATALOG_NOT_FOUND');
    }
    expect(repository.findOne).not.toHaveBeenCalled();

    const missingCases = [
      '0190a000-0000-7000-8000-999999999999',
      ID_SEM_IMAGEM,
    ];
    for (const id of missingCases) {
      let error: unknown;
      try {
        await service.getImage(id);
      } catch (caught) {
        error = caught;
      }
      expectApiError(error, 404, 'EXERCISE_CATALOG_NOT_FOUND');
    }
  });

  it('não recebe nem filtra por usuário', async () => {
    const results: ExerciseCatalogItemView[] = await service.search('supino');
    expect(results.length).toBeGreaterThan(0);

    const findOptions = repository.find.mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    expect(findOptions).not.toHaveProperty('where');
    expect(JSON.stringify(findOptions)).not.toContain('userId');
    expect(JSON.stringify(findOptions)).not.toContain('user_id');

    await service.getImage(ID_SUPINO_RETO);
    const findOneOptions = repository.findOne.mock.calls.at(-1)?.[0] as Record<
      string,
      unknown
    >;
    expect(findOneOptions).toEqual(
      expect.objectContaining({ where: { id: ID_SUPINO_RETO } }),
    );
    expect(JSON.stringify(findOneOptions)).not.toContain('userId');
    expect(JSON.stringify(findOneOptions)).not.toContain('user_id');

    expect(service.search.length).toBe(1);
    expect(service.getImage.length).toBe(1);
  });
});
