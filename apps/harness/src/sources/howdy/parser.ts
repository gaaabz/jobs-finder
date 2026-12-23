import * as cheerio from 'cheerio';
import { employmentTypeFrom, parseDate, str } from '../ats/shared';
import { htmlToText } from '../getonboard/parser';
import type { RawJob } from '../types';

export const HOWDY_ORIGIN = 'https://www.howdylatam.com';

const PATH_PATTERN = /^\/careers\/.+-(a1z[a-z0-9]+)$/;

export interface HowdyListing {
  id: string;
  title: string;
  path: string;
}

/** Unique postings linked from the careers page; the title comes from the card heading. */
export function parseCareersList(html: string): HowdyListing[] {
  const $ = cheerio.load(html);
  const listings = new Map<string, HowdyListing>();
  $('a[href^="/careers/"]').each((_, element) => {
    const path = $(element).attr('href') ?? '';
    const id = PATH_PATTERN.exec(path)?.[1];
    if (!id) return;
    const title = $(element).find('h3').first().text().trim();
    const existing = listings.get(id);
    if (!existing || (!existing.title && title)) listings.set(id, { id, title, path });
  });
  return [...listings.values()];
}

function isJobPosting(node: unknown): node is Record<string, unknown> {
  if (!node || typeof node !== 'object') return false;
  const type = (node as { '@type'?: unknown })['@type'];
  return Array.isArray(type) ? type.includes('JobPosting') : type === 'JobPosting';
}

function findJobPosting(data: unknown): Record<string, unknown> | null {
  if (isJobPosting(data)) return data;
  const graph =
    data && typeof data === 'object' ? (data as { '@graph'?: unknown })['@graph'] : null;
  return Array.isArray(graph) ? (graph.find(isJobPosting) ?? null) : null;
}

/** The JobPosting block among the page's JSON-LD scripts, or null when absent. */
export function parseJobPosting(html: string): Record<string, unknown> | null {
  const $ = cheerio.load(html);
  for (const element of $('script[type="application/ld+json"]').toArray()) {
    let data: unknown;
    try {
      data = JSON.parse($(element).text());
    } catch {
      continue;
    }
    const posting = findJobPosting(data);
    if (posting) return posting;
  }
  return null;
}

export function toRawJob(listing: HowdyListing, posting: Record<string, unknown>): RawJob | null {
  const title = str(posting.title) || listing.title;
  if (!title) return null;

  const requirements = Array.isArray(posting.applicantLocationRequirements)
    ? (posting.applicantLocationRequirements as Array<Record<string, unknown>>)
    : [];
  const location = requirements
    .map((place) => str(place?.name))
    .filter(Boolean)
    .join(', ');
  // htmlToText only breaks on closing tags, and Howdy's text precedes the first opening <p>.
  const description = htmlToText(
    str(posting.description).replace(/<(p|ul|ol|h[1-6]|div)\b/gi, '\n<$1'),
  );
  const employmentType = employmentTypeFrom(str(posting.employmentType));

  const job: RawJob = {
    externalJobId: `HOWDY:${listing.id}`,
    sourceUrl: `${HOWDY_ORIGIN}${listing.path}`,
    title,
    company: 'Howdy',
    publishedAt: parseDate(posting.datePosted),
    raw: posting,
  };
  if (location) job.location = location;
  if (description) job.description = description;
  if (str(posting.jobLocationType) === 'TELECOMMUTE') job.workMode = 'REMOTE';
  if (employmentType) job.employmentType = employmentType;
  return job;
}
