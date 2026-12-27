import { BadRequestException } from '@nestjs/common';

export const INVALID_BENCHMARK_DATE_MESSAGE =
  'Informe o dia da Sessão de benchmark: ele precisa ser hoje ou uma data futura, anterior à data alvo.';

export function invalidBenchmarkDate(): BadRequestException {
  return new BadRequestException({
    code: 'INVALID_BENCHMARK_DATE',
    message: INVALID_BENCHMARK_DATE_MESSAGE,
  });
}

export function parseLocalDateInput(
  value: string | null | undefined,
): Date | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

export function parseLocalTargetDate(value: string): Date | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;

  const dateOnly = parseLocalDateInput(value);
  if (dateOnly) return dateOnly;

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
}

export function formatLocalDateInput(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function assertValidBenchmarkDate(
  raw: string | undefined | null,
  targetDate: string,
  now: Date = new Date(),
): string {
  const date = parseLocalDateInput(raw);
  if (!date) {
    throw invalidBenchmarkDate();
  }

  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (date.getTime() < today.getTime()) {
    throw invalidBenchmarkDate();
  }

  const target = parseLocalTargetDate(targetDate);
  if (!target || date.getTime() >= target.getTime()) {
    throw invalidBenchmarkDate();
  }

  return (raw as string).trim();
}
