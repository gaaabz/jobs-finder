import * as cheerio from 'cheerio';
import { htmlToText } from '../getonboard/parser';
import type { RawJob } from '../types';
import { contextLines, joinSections, parseDate, parseEntries, str } from './shared';
import type { AtsBoardRef, AtsPosting } from './types';

export const greenhouseUrl = (slug: string): string =>
  `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`;

/** `content` arrives as HTML that was entity-escaped once more. */
function unescapeHtml(value: string): string {
  return cheerio.load(`<body>${value}</body>`)('body').text();
}

function names(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((entry) => str((entry as { name?: unknown } | null)?.name)).filter(Boolean)
    : [];
}

export function parseGreenhouse(body: string, board: AtsBoardRef): AtsPosting[] {
  return parseEntries(body, 'Greenhouse', 'jobs').flatMap((item) => {
    const id = item.id === undefined || item.id === null ? '' : String(item.id);
    const url = str(item.absolute_url);
    if (!id || !url) return [];

    const location = str((item.location as { name?: unknown } | null)?.name);
    const title = str(item.title) || id;
    const publishedAt = parseDate(item.first_published) ?? parseDate(item.updated_at);

    const build = (): RawJob => {
      const rawJob: RawJob = {
        externalJobId: `GREENHOUSE:${board.slug}:${id}`,
        sourceUrl: url,
        title,
        company: board.name,
        raw: { ...item },
      };
      const description = joinSections([
        contextLines([
          ['Departments', names(item.departments)],
          ['Offices', names(item.offices)],
        ]),
        htmlToText(unescapeHtml(str(item.content))),
      ]);
      if (description) rawJob.description = description;
      if (location) rawJob.location = location;
      if (publishedAt) rawJob.publishedAt = publishedAt;
      return rawJob;
    };

    return [{ title, locations: location ? [location] : [], publishedAt, build }];
  });
}
