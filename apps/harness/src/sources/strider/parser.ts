import * as cheerio from 'cheerio';
import { employmentTypeFrom, parseDate, str } from '../ats/shared';
import { htmlToText } from '../getonboard/parser';
import { parseJobPosting } from '../howdy/parser';
import type { RawJob } from '../types';
import { STRIDER_ID_PREFIX, STRIDER_ORIGIN, STRIDER_SEGMENT_PATTERN } from './constants';

export { parseJobPosting };

const LISTING_PATH = /^\/jobs\/([^/]+)$/;

export interface StriderListing {
  id: string;
  title: string;
  path: string;
}

export function segmentFromPath(pathname: string): string | null {
  const segment = LISTING_PATH.exec(pathname)?.[1];
  return segment && STRIDER_SEGMENT_PATTERN.test(segment) ? segment : null;
}

function listingSegment(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href, STRIDER_ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== STRIDER_ORIGIN || url.username !== '' || url.password !== '') return null;
  return segmentFromPath(url.pathname);
}

export function parseJobsList(html: string): StriderListing[] {
  const $ = cheerio.load(html);
  const listings = new Map<string, StriderListing>();
  $('a[href]').each((_, element) => {
    const id = listingSegment($(element).attr('href') ?? '');
    if (!id) return;
    const title = $(element).closest('li').find('h2, h3').first().text().trim();
    const existing = listings.get(id);
    if (!existing || (!existing.title && title)) {
      listings.set(id, { id, title, path: `/jobs/${id}` });
    }
  });
  return [...listings.values()];
}

function identifierValue(posting: Record<string, unknown>): string {
  const identifier = posting.identifier;
  if (typeof identifier === 'string') return identifier.trim();
  if (identifier && typeof identifier === 'object') {
    return str((identifier as { value?: unknown }).value);
  }
  return '';
}

export function postingMatchesSegment(posting: Record<string, unknown>, segment: string): boolean {
  const hash = STRIDER_SEGMENT_PATTERN.exec(segment)?.[1];
  if (!hash) return false;
  const identifier = identifierValue(posting);
  return identifier === '' || identifier.toLowerCase().startsWith(hash);
}

function employmentTypeOf(value: unknown): ReturnType<typeof employmentTypeFrom> {
  const entries = Array.isArray(value) ? value : [value];
  for (const entry of entries) {
    const type = employmentTypeFrom(str(entry));
    if (type) return type;
  }
  return undefined;
}

export function toRawJob(listing: StriderListing, posting: Record<string, unknown>): RawJob | null {
  const title = str(posting.title) || listing.title;
  if (!title) return null;
  if (!postingMatchesSegment(posting, listing.id)) return null;

  const requirements = Array.isArray(posting.applicantLocationRequirements)
    ? (posting.applicantLocationRequirements as Array<Record<string, unknown>>)
    : [];
  const location = requirements
    .map((place) => str(place?.name))
    .filter(Boolean)
    .join(', ');
  const description = htmlToText(
    str(posting.description).replace(/<(p|ul|ol|h[1-6]|div)\b/gi, '\n<$1'),
  );
  const organization = posting.hiringOrganization;
  const company =
    (organization && typeof organization === 'object'
      ? str((organization as { name?: unknown }).name)
      : '') || 'Strider';
  const employmentType = employmentTypeOf(posting.employmentType);

  const job: RawJob = {
    externalJobId: `${STRIDER_ID_PREFIX}${listing.id}`,
    sourceUrl: `${STRIDER_ORIGIN}${listing.path}`,
    title,
    company,
    publishedAt: parseDate(posting.datePosted),
    raw: posting,
  };
  if (location) job.location = location;
  if (description) job.description = description;
  if (str(posting.jobLocationType) === 'TELECOMMUTE') job.workMode = 'REMOTE';
  if (employmentType) job.employmentType = employmentType;
  return job;
}
