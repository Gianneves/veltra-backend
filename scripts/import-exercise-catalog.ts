import * as fs from 'node:fs';
import * as path from 'node:path';
import * as dotenv from 'dotenv';
import { DataSource } from 'typeorm';
import { ExerciseCatalogItem } from '../src/exercise-catalog/entities/exercise-catalog-item.entity';

dotenv.config();

const DEFAULT_MANIFEST_PATH = path.resolve(
  __dirname,
  '..',
  'data',
  'exercise-catalog',
  'manifest.json',
);

const MUSCLE_GROUPS = [
  'chest',
  'back',
  'legs',
  'shoulders',
  'biceps',
  'triceps',
  'core',
] as const;

const REQUIRED_FIELDS = [
  'sourceId',
  'name',
  'muscleGroup',
  'attribution',
  'author',
  'license',
  'imageFile',
  'imageAttribution',
  'imageAuthor',
  'imageLicense',
] as const;

const MIN_ITEMS = 21;
const MIN_PER_GROUP = 3;

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

interface ValidatedEntry {
  sourceId: string;
  name: string;
  attribution: string;
  author: string;
  license: string;
  imageAttribution: string;
  imageAuthor: string;
  imageLicense: string;
  imageData: Buffer;
  imageContentType: string;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isAnimatedPng(data: Buffer): boolean {
  let offset = 8;
  while (offset + 8 <= data.length) {
    const length = data.readUInt32BE(offset);
    const type = data.toString('ascii', offset + 4, offset + 8);
    if (type === 'acTL' || type === 'fcTL') return true;
    if (length > data.length) break;
    offset += 12 + length;
  }
  return false;
}

function isAnimatedWebp(data: Buffer): boolean {
  let offset = 12;
  while (offset + 8 <= data.length) {
    const fourcc = data.toString('ascii', offset, offset + 4);
    const size = data.readUInt32LE(offset + 4);
    const payloadStart = offset + 8;
    if (fourcc === 'ANIM') return true;
    if (fourcc === 'VP8X' && payloadStart < data.length) {
      const flags = data[payloadStart];
      if ((flags & 0x02) !== 0) return true;
    }
    if (size > data.length) break;
    offset = payloadStart + size + (size % 2);
  }
  return false;
}

function detectStaticImage(
  data: Buffer,
): { contentType: string } | { error: string } {
  if (
    data.length >= PNG_SIGNATURE.length &&
    data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
  ) {
    if (isAnimatedPng(data)) {
      return { error: 'imagem animada (APNG) não é permitida' };
    }
    return { contentType: 'image/png' };
  }

  if (
    data.length >= 3 &&
    data[0] === 0xff &&
    data[1] === 0xd8 &&
    data[2] === 0xff
  ) {
    return { contentType: 'image/jpeg' };
  }

  if (
    data.length >= 12 &&
    data.toString('ascii', 0, 4) === 'RIFF' &&
    data.toString('ascii', 8, 12) === 'WEBP'
  ) {
    if (isAnimatedWebp(data)) {
      return { error: 'imagem animada (WebP animado) não é permitida' };
    }
    return { contentType: 'image/webp' };
  }

  const header = data.toString('ascii', 0, 6);
  if (header === 'GIF87a' || header === 'GIF89a') {
    return { error: 'GIF não é permitido' };
  }

  return {
    error:
      'formato de imagem não suportado (use PNG, JPEG ou WebP estático, sem GIF, vídeo ou animação)',
  };
}

function loadImageBytes(
  manifestDir: string,
  imageFile: string,
  label: string,
): Buffer {
  const imagePath = path.resolve(manifestDir, imageFile);
  const relative = path.relative(manifestDir, imagePath);
  if (
    path.isAbsolute(imageFile) ||
    relative.startsWith('..') ||
    path.isAbsolute(relative)
  ) {
    throw new Error(
      `${label}: imageFile "${imageFile}" deve ser relativo ao diretório do manifesto.`,
    );
  }

  try {
    return fs.readFileSync(imagePath);
  } catch {
    throw new Error(`${label}: imagem "${imageFile}" não encontrada.`);
  }
}

function validateManifest(raw: unknown, manifestDir: string): ValidatedEntry[] {
  if (!Array.isArray(raw)) {
    throw new Error(
      'Manifesto inválido: a raiz deve ser uma lista de exercícios.',
    );
  }

  const seenSourceIds = new Set<string>();
  const seenNames = new Set<string>();
  const groupCounts = new Map<string, number>(
    MUSCLE_GROUPS.map((group) => [group, 0]),
  );
  const entries: ValidatedEntry[] = [];

  raw.forEach((item, index) => {
    const label = `Entrada ${index + 1}`;
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`${label}: deve ser um objeto.`);
    }
    const record = item as Record<string, unknown>;

    for (const field of REQUIRED_FIELDS) {
      if (!isNonEmptyString(record[field])) {
        throw new Error(
          `${label}: campo obrigatório "${field}" ausente ou vazio.`,
        );
      }
    }

    const sourceId = (record.sourceId as string).trim();
    const name = (record.name as string).trim();
    const muscleGroup = (record.muscleGroup as string).trim();
    const imageFile = (record.imageFile as string).trim();

    if (seenSourceIds.has(sourceId)) {
      throw new Error(`${label}: sourceId duplicado "${sourceId}".`);
    }
    seenSourceIds.add(sourceId);

    if (seenNames.has(name)) {
      throw new Error(`${label}: nome duplicado "${name}".`);
    }
    seenNames.add(name);

    if (
      !MUSCLE_GROUPS.includes(muscleGroup as (typeof MUSCLE_GROUPS)[number])
    ) {
      throw new Error(
        `${label}: muscleGroup inválido "${muscleGroup}" (use ${MUSCLE_GROUPS.join(', ')}).`,
      );
    }

    const imageData = loadImageBytes(manifestDir, imageFile, label);
    const detected = detectStaticImage(imageData);
    if ('error' in detected) {
      throw new Error(`${label}: ${detected.error} em "${imageFile}".`);
    }

    groupCounts.set(muscleGroup, (groupCounts.get(muscleGroup) ?? 0) + 1);

    entries.push({
      sourceId,
      name,
      attribution: (record.attribution as string).trim(),
      author: (record.author as string).trim(),
      license: (record.license as string).trim(),
      imageAttribution: (record.imageAttribution as string).trim(),
      imageAuthor: (record.imageAuthor as string).trim(),
      imageLicense: (record.imageLicense as string).trim(),
      imageData,
      imageContentType: detected.contentType,
    });
  });

  if (entries.length < MIN_ITEMS) {
    throw new Error(
      `Manifesto inválido: são necessárias pelo menos ${MIN_ITEMS} entradas (encontradas ${entries.length}).`,
    );
  }

  for (const group of MUSCLE_GROUPS) {
    const count = groupCounts.get(group) ?? 0;
    if (count < MIN_PER_GROUP) {
      throw new Error(
        `Manifesto inválido: o grupo "${group}" precisa de pelo menos ${MIN_PER_GROUP} exercícios (encontrados ${count}).`,
      );
    }
  }

  return entries;
}

function readManifest(manifestPath: string): unknown {
  let content: string;
  try {
    content = fs.readFileSync(manifestPath, 'utf8');
  } catch {
    throw new Error(`Manifesto não encontrado em ${manifestPath}.`);
  }

  try {
    return JSON.parse(content) as unknown;
  } catch {
    throw new Error(`Manifesto inválido: JSON inválido em ${manifestPath}.`);
  }
}

function createDataSource(): DataSource {
  const type = process.env.DB_TYPE ?? 'postgres';
  if (type !== 'postgres') {
    throw new Error('O script de importação exige DB_TYPE=postgres.');
  }

  const host = process.env.DB_HOST;
  const username = process.env.DB_USERNAME;
  const database = process.env.DB_DATABASE;
  if (!host || !username || !database) {
    throw new Error(
      'Variáveis DB_HOST, DB_USERNAME e DB_DATABASE precisam estar no .env.',
    );
  }

  return new DataSource({
    type,
    host,
    port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 5432,
    username,
    password: process.env.DB_PASSWORD,
    database,
    entities: [ExerciseCatalogItem],
    synchronize: false,
  });
}

async function syncCatalog(entries: ValidatedEntry[]): Promise<void> {
  const dataSource = createDataSource();
  await dataSource.initialize();

  try {
    await dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(ExerciseCatalogItem);
      const existing = await repository.find({
        select: ['id', 'sourceId'],
      });
      const existingBySourceId = new Map(
        existing.map((item) => [item.sourceId, item.id]),
      );
      const manifestSourceIds = new Set(entries.map((entry) => entry.sourceId));

      let inserted = 0;
      let updated = 0;

      for (const entry of entries) {
        const payload = {
          sourceId: entry.sourceId,
          name: entry.name,
          attribution: entry.attribution,
          author: entry.author,
          license: entry.license,
          imageAttribution: entry.imageAttribution,
          imageAuthor: entry.imageAuthor,
          imageLicense: entry.imageLicense,
          imageData: entry.imageData,
          imageContentType: entry.imageContentType,
        };
        const existingId = existingBySourceId.get(entry.sourceId);
        if (existingId) {
          await repository.update({ id: existingId }, payload);
          updated += 1;
        } else {
          await repository.save(repository.create(payload));
          inserted += 1;
        }
      }

      const toRemove = existing.filter(
        (item) => !manifestSourceIds.has(item.sourceId),
      );
      for (const item of toRemove) {
        await repository.delete({ id: item.id });
      }

      console.log(
        `Catálogo sincronizado: ${entries.length} entradas (${inserted} inseridas, ${updated} atualizadas, ${toRemove.length} removidas).`,
      );
    });
  } finally {
    await dataSource.destroy();
  }
}

async function main(): Promise<void> {
  const manifestPath = DEFAULT_MANIFEST_PATH;
  const manifestDir = path.dirname(manifestPath);
  const rawManifest = readManifest(manifestPath);
  const entries = validateManifest(rawManifest, manifestDir);
  await syncCatalog(entries);
}

main().catch((error: unknown) => {
  console.error(
    'Falha na importação do catálogo:',
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
});
