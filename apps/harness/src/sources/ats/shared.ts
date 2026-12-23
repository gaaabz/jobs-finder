import type { EmploymentType } from '@jobs-finder/database';

export function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** The board's entries: the top-level array, or the array under `key`. */
export function parseEntries(
  body: string,
  provider: string,
  key?: string,
): Record<string, unknown>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    throw new Error(`${provider} board is not valid JSON: ${(error as Error).message}`);
  }
  const list = key ? (parsed as Record<string, unknown> | null)?.[key] : parsed;
  if (!Array.isArray(list)) throw new Error(`${provider} board has no ${key ?? 'array'} list`);
  return list.filter(
    (item): item is Record<string, unknown> => typeof item === 'object' && item !== null,
  );
}

export function parseDate(value: unknown): Date | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function employmentTypeFrom(value: string): EmploymentType | undefined {
  if (/intern/i.test(value)) return 'INTERNSHIP';
  if (/part/i.test(value)) return 'PART_TIME';
  if (/contract|freelance/i.test(value)) return 'CONTRACT';
  if (/temp/i.test(value)) return 'TEMPORARY';
  if (/full|permanent/i.test(value)) return 'FULL_TIME';
  return undefined;
}

export type PayPeriod = 'year' | 'month' | '';

export function payPeriod(interval: string): PayPeriod {
  if (/year/i.test(interval)) return 'year';
  if (/month/i.test(interval)) return 'month';
  return '';
}

/** Yearly figure for a yearly or monthly amount; other intervals cannot be converted safely. */
export function toYearly(value: unknown, period: PayPeriod): number | undefined {
  if (!period || typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.round(period === 'month' ? value * 12 : value);
}

export function contextLines(entries: Array<[label: string, value: string | string[]]>): string {
  return entries
    .map(([label, value]) => [label, Array.isArray(value) ? value.join(', ') : value] as const)
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}: ${value}`)
    .join('\n');
}

export function joinSections(sections: string[]): string | undefined {
  const parts = sections.filter(Boolean);
  return parts.length > 0 ? parts.join('\n\n') : undefined;
}
