import type { WorkMode } from '@jobs-finder/database';
import { htmlToText } from '../getonboard/parser';
import type { RawJob } from '../types';
import {
  contextLines,
  employmentTypeFrom,
  joinSections,
  parseDate,
  parseEntries,
  payPeriod,
  str,
  toYearly,
} from './shared';
import type { AtsBoardRef, AtsPosting } from './types';

export const leverUrl = (slug: string): string =>
  `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`;

const WORK_MODE: Record<string, WorkMode> = {
  remote: 'REMOTE',
  hybrid: 'HYBRID',
  onsite: 'ONSITE',
};

function salaryOf(range: unknown): { min: number; max: number; currency?: string } | null {
  if (typeof range !== 'object' || range === null) return null;
  const { min, max, currency, interval } = range as Record<string, unknown>;
  const period = payPeriod(str(interval));
  const low = toYearly(min, period);
  const high = toYearly(max, period);
  if (low === undefined && high === undefined) return null;
  return {
    min: (low ?? high) as number,
    max: (high ?? low) as number,
    currency: str(currency) || undefined,
  };
}

function listsText(lists: unknown): string[] {
  if (!Array.isArray(lists)) return [];
  return lists.map((entry) => {
    const { text, content } = (entry ?? {}) as Record<string, unknown>;
    const heading = str(text);
    const body = htmlToText(str(content));
    return heading && body ? `${heading}\n${body}` : body;
  });
}

export function parseLever(body: string, board: AtsBoardRef): AtsPosting[] {
  return parseEntries(body, 'Lever').flatMap((item) => {
    const id = str(item.id);
    const url = str(item.hostedUrl);
    if (!id || !url) return [];

    const categories = (item.categories ?? {}) as Record<string, unknown>;
    const all = Array.isArray(categories.allLocations)
      ? categories.allLocations.map(str).filter(Boolean)
      : [];
    const locations = all.length > 0 ? all : [str(categories.location)].filter(Boolean);
    const workMode = WORK_MODE[str(item.workplaceType)];
    const title = str(item.text) || id;
    const publishedAt = parseDate(item.createdAt);

    const build = (): RawJob => {
      const rawJob: RawJob = {
        externalJobId: `LEVER:${board.slug}:${id}`,
        sourceUrl: url,
        title,
        company: board.name,
        raw: { ...item },
      };
      const description = joinSections([
        contextLines([
          ['Team', str(categories.team)],
          ['Department', str(categories.department)],
        ]),
        str(item.descriptionPlain),
        ...listsText(item.lists),
        str(item.additionalPlain),
      ]);
      if (description) rawJob.description = description;
      if (locations.length > 0) rawJob.location = locations.join(' | ');
      if (workMode) rawJob.workMode = workMode;
      const employmentType = employmentTypeFrom(str(categories.commitment));
      if (employmentType) rawJob.employmentType = employmentType;
      const salary = salaryOf(item.salaryRange);
      if (salary) {
        rawJob.salaryMin = salary.min;
        rawJob.salaryMax = salary.max;
        if (salary.currency) rawJob.salaryCurrency = salary.currency;
      }
      if (publishedAt) rawJob.publishedAt = publishedAt;
      return rawJob;
    };

    return [
      {
        title,
        locations,
        remote: workMode ? workMode === 'REMOTE' : undefined,
        publishedAt,
        build,
      },
    ];
  });
}
