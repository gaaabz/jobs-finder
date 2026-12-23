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

export const ashbyUrl = (slug: string): string =>
  `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`;

const WORK_MODE: Record<string, WorkMode> = {
  remote: 'REMOTE',
  hybrid: 'HYBRID',
  onsite: 'ONSITE',
};

/** The first salary component with a usable range; equity and bonus components are ignored. */
function salaryOf(compensation: unknown): { min: number; max: number; currency?: string } | null {
  const tiers = (compensation as { compensationTiers?: unknown } | null)?.compensationTiers;
  if (!Array.isArray(tiers)) return null;
  for (const tier of tiers) {
    const components = (tier as { components?: unknown } | null)?.components;
    if (!Array.isArray(components)) continue;
    for (const component of components as Record<string, unknown>[]) {
      if (component.compensationType !== 'Salary') continue;
      const period = payPeriod(str(component.interval));
      const min = toYearly(component.minValue, period);
      const max = toYearly(component.maxValue, period);
      if (min === undefined && max === undefined) continue;
      return {
        min: (min ?? max) as number,
        max: (max ?? min) as number,
        currency: str(component.currencyCode) || undefined,
      };
    }
  }
  return null;
}

export function parseAshby(body: string, board: AtsBoardRef): AtsPosting[] {
  return parseEntries(body, 'Ashby', 'jobs').flatMap((item) => {
    const id = str(item.id);
    const url = str(item.jobUrl);
    if (!id || !url || item.isListed === false) return [];

    const secondary = Array.isArray(item.secondaryLocations)
      ? item.secondaryLocations.map((entry) =>
          str((entry as { location?: unknown } | null)?.location),
        )
      : [];
    const locations = [str(item.location), ...secondary].filter(Boolean);
    const workMode = WORK_MODE[str(item.workplaceType).toLowerCase()];
    const remote = workMode
      ? workMode === 'REMOTE'
      : typeof item.isRemote === 'boolean'
        ? item.isRemote
        : undefined;
    const title = str(item.title) || id;
    const publishedAt = parseDate(item.publishedAt);

    const build = (): RawJob => {
      const rawJob: RawJob = {
        externalJobId: `ASHBY:${board.slug}:${id}`,
        sourceUrl: url,
        title,
        company: board.name,
        raw: { ...item },
      };
      const description = joinSections([
        contextLines([
          ['Team', str(item.team)],
          ['Department', str(item.department)],
        ]),
        str(item.descriptionPlain) || htmlToText(str(item.descriptionHtml)),
      ]);
      if (description) rawJob.description = description;
      if (locations.length > 0) rawJob.location = locations.join(' | ');
      if (workMode) rawJob.workMode = workMode;
      const employmentType = employmentTypeFrom(str(item.employmentType));
      if (employmentType) rawJob.employmentType = employmentType;
      const salary = salaryOf(item.compensation);
      if (salary) {
        rawJob.salaryMin = salary.min;
        rawJob.salaryMax = salary.max;
        if (salary.currency) rawJob.salaryCurrency = salary.currency;
      }
      if (publishedAt) rawJob.publishedAt = publishedAt;
      return rawJob;
    };

    return [{ title, locations, remote, publishedAt, build }];
  });
}
