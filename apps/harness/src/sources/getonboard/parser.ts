import type { EmploymentType, Seniority, WorkMode } from '@jobs-finder/database';
import * as cheerio from 'cheerio';
import type { RawJob } from '../types';

/** One page of `/api/v0/search/jobs`, after unwrapping the JSON:API envelope. */
export interface GetOnBoardPage {
  jobs: Record<string, unknown>[];
  page: number;
  totalPages: number;
}

const MONTHS_PER_YEAR = 12;

const WORK_MODE_BY_MODALITY: Record<string, WorkMode> = {
  fully_remote: 'REMOTE',
  remote_local: 'REMOTE',
  hybrid: 'HYBRID',
  no_remote: 'ONSITE',
};

const SENIORITY_BY_ID: Record<number, Seniority> = {
  1: 'ENTRY_LEVEL',
  2: 'ENTRY_LEVEL',
  3: 'ASSOCIATE',
  4: 'MID_SENIOR',
  5: 'MID_SENIOR',
};

const EMPLOYMENT_BY_ID: Record<number, EmploymentType> = {
  1: 'FULL_TIME',
  2: 'PART_TIME',
  3: 'CONTRACT',
  4: 'INTERNSHIP',
};

// Each pair is a section's headline field and its HTML body field, in posting order.
const SECTIONS: ReadonlyArray<readonly [headline: string | null, body: string]> = [
  ['description_headline', 'description'],
  ['functions_headline', 'functions'],
  ['desirable_headline', 'desirable'],
  ['benefits_headline', 'benefits'],
  [null, 'projects'],
];

export function parseSearchResponse(body: string): GetOnBoardPage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    throw new Error(`Get on Board response is not valid JSON: ${(error as Error).message}`);
  }

  const envelope = parsed as { data?: unknown; meta?: Record<string, unknown> } | null;
  if (!envelope || !Array.isArray(envelope.data)) {
    throw new Error('Get on Board response has no data array');
  }

  const page = envelope.meta?.page;
  const totalPages = envelope.meta?.total_pages;
  return {
    jobs: envelope.data as Record<string, unknown>[],
    page: typeof page === 'number' ? page : 1,
    totalPages: typeof totalPages === 'number' ? totalPages : 1,
  };
}

/** Block-level tags become line breaks so the scorer sees paragraphs and list items. */
export function htmlToText(html: string): string {
  const spaced = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/(p|div|h[1-6]|ul|ol)>/gi, '\n');
  return cheerio
    .load(`<body>${spaced}</body>`)('body')
    .text()
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function buildDescription(attributes: Record<string, unknown>): string | undefined {
  const parts: string[] = [];
  for (const [headlineKey, bodyKey] of SECTIONS) {
    const body = htmlToText(str(attributes[bodyKey]));
    if (!body) continue;
    const headline = headlineKey ? htmlToText(str(attributes[headlineKey])) : '';
    parts.push(headline ? `${headline}\n${body}` : body);
  }
  return parts.length > 0 ? parts.join('\n\n') : undefined;
}

function relationId(value: unknown): number | undefined {
  const id = (value as { data?: { id?: unknown } } | null | undefined)?.data?.id;
  if (typeof id === 'number') return id;
  return typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : undefined;
}

function composeLocation(attributes: Record<string, unknown>): string | undefined {
  const countries = Array.isArray(attributes.countries)
    ? attributes.countries.filter(
        (c): c is string => typeof c === 'string' && c.length > 0 && c.toLowerCase() !== 'remote',
      )
    : [];
  const zone = str(attributes.remote_zone);
  const place = countries.length > 0 ? countries.join(', ') : zone;

  if (attributes.remote_modality === 'fully_remote') {
    return place ? `Remote (${place})` : 'Remote (no country restriction)';
  }
  if (attributes.remote_modality === 'remote_local') {
    return place ? `Remote (${place} only)` : 'Remote';
  }
  return place || undefined;
}

/** Salary is gross USD per month at the provider; the pipeline stores yearly figures. */
function yearly(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.round(value * MONTHS_PER_YEAR)
    : undefined;
}

/** Maps one posting, or `null` when the row has no id or a non-object shape. */
export function toRawJob(item: Record<string, unknown>): RawJob | null {
  if (typeof item !== 'object' || item === null) return null;

  const id = typeof item.id === 'string' ? item.id : undefined;
  const attributes = item.attributes as Record<string, unknown> | undefined;
  if (!id || !attributes || typeof attributes !== 'object') return null;

  const links = item.links as { public_url?: unknown } | undefined;
  const sourceUrl =
    typeof links?.public_url === 'string'
      ? links.public_url
      : `https://www.getonbrd.com/jobs/${id}`;

  const company = str(
    (attributes.company as { data?: { attributes?: { name?: unknown } } } | undefined)?.data
      ?.attributes?.name,
  );

  const rawJob: RawJob = {
    externalJobId: id,
    sourceUrl,
    title: str(attributes.title) || id,
    company: company || 'Unknown company',
    raw: { ...item },
  };

  const description = buildDescription(attributes);
  if (description) rawJob.description = description;

  const location = composeLocation(attributes);
  if (location) rawJob.location = location;

  const workMode = WORK_MODE_BY_MODALITY[str(attributes.remote_modality)];
  if (workMode) rawJob.workMode = workMode;

  const seniority = SENIORITY_BY_ID[relationId(attributes.seniority) ?? -1];
  if (seniority) rawJob.seniority = seniority;

  const employmentType = EMPLOYMENT_BY_ID[relationId(attributes.modality) ?? -1];
  if (employmentType) rawJob.employmentType = employmentType;

  const salaryMin = yearly(attributes.min_salary);
  const salaryMax = yearly(attributes.max_salary);
  if (salaryMin !== undefined || salaryMax !== undefined) {
    rawJob.salaryMin = salaryMin ?? salaryMax;
    rawJob.salaryMax = salaryMax ?? salaryMin;
    rawJob.salaryCurrency = 'USD';
  }

  if (typeof attributes.published_at === 'number') {
    const publishedAt = new Date(attributes.published_at * 1000);
    if (!Number.isNaN(publishedAt.getTime())) rawJob.publishedAt = publishedAt;
  }

  return rawJob;
}
