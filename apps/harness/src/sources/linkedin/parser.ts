import type { EmploymentType, Seniority, WorkMode } from '@jobs-finder/database';
import * as cheerio from 'cheerio';
import { htmlToText } from '../getonboard/parser';

/**
 * Parsers for the LinkedIn guest surface.
 *
 * Selectors verified against the live site, at 100% coverage on all
 * eight card fields. They are still LinkedIn's markup, which can change without notice,
 * so every parse degrades to undefined rather than throwing — a markup change should
 * cost fields, not the whole run.
 */

export interface GuestCard {
  externalJobId: string;
  title: string;
  company: string;
  companyUrl?: string;
  location?: string;
  publishedAt?: Date;
  sourceUrl: string;
}

const text = (value: string | undefined): string | undefined => {
  const trimmed = value?.replace(/\s+/g, ' ').trim();
  return trimmed ? trimmed : undefined;
};

/** `urn:li:jobPosting:4012345678` -> `4012345678` */
function jobIdFromUrn(urn: string | undefined): string | undefined {
  return urn ? /urn:li:jobPosting:(\d+)/.exec(urn)?.[1] : undefined;
}

/** `.../jobs/view/some-title-4012345678?...` -> `4012345678` */
function jobIdFromUrl(href: string | undefined): string | undefined {
  return href ? /\/jobs\/view\/(?:[^/?#]*?-)?(\d{6,})/.exec(href)?.[1] : undefined;
}

function parseDate(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** Parses one page of the guest search endpoint. Cards without an id or title are dropped. */
export function parseSearchPage(html: string): GuestCard[] {
  const $ = cheerio.load(html);
  const cards: GuestCard[] = [];

  $('li').each((_, element) => {
    const li = $(element);
    const link = li.find('a[href*="/jobs/view/"]').first();
    const href = link.attr('href');
    const externalJobId =
      jobIdFromUrn(li.find('[data-entity-urn]').first().attr('data-entity-urn')) ??
      jobIdFromUrl(href);

    const title = text(li.find('.base-search-card__title, h3').first().text());
    const company = text(li.find('.base-search-card__subtitle, h4').first().text());

    // An entry without an id cannot be deduplicated and an entry without a title cannot
    // be scored. Either one makes the row useless, so it is dropped rather than stored.
    if (!externalJobId || !title || !company || !href) return;

    cards.push({
      externalJobId,
      title,
      company,
      companyUrl: li.find('a[href*="/company/"]').first().attr('href')?.split('?')[0],
      location: text(li.find('.job-search-card__location').first().text()),
      publishedAt: parseDate(li.find('time').first().attr('datetime')),
      sourceUrl: href.split('?')[0] ?? href,
    });
  });

  return cards;
}

export interface GuestDetail {
  description?: string;
  seniority?: Seniority;
  employmentType?: EmploymentType;
  workMode?: WorkMode;
  applicationUrl?: string;
  /** See detectClosedBanner below. Always computed, never left undefined. */
  closed: boolean;
}

const SENIORITY_BY_LABEL: Record<string, Seniority> = {
  internship: 'INTERNSHIP',
  'entry level': 'ENTRY_LEVEL',
  associate: 'ASSOCIATE',
  'mid-senior level': 'MID_SENIOR',
  director: 'DIRECTOR',
  executive: 'EXECUTIVE',
};

const EMPLOYMENT_BY_LABEL: Record<string, EmploymentType> = {
  'full-time': 'FULL_TIME',
  'part-time': 'PART_TIME',
  contract: 'CONTRACT',
  temporary: 'TEMPORARY',
  volunteer: 'VOLUNTEER',
  internship: 'INTERNSHIP',
  other: 'OTHER',
};

/**
 * The description markup's own class names. Detection scoping (detectClosedBanner) cuts
 * the HTML here so the rest of the page never gets searched for the closed banner.
 */
const DESCRIPTION_MARKUP_PATTERN = /class="(?:show-more-less-html__markup|description__text)/i;

/** The closed-job banner, as it actually renders — see detectClosedBanner's doc comment. */
const CLOSED_BANNER_PATTERN = /closed-job__flavor|no longer accepting applications/i;

/**
 * Detects the closed-job banner, scoped to the top card only — never the description.
 *
 * Verified against live guest pages: a closed posting renders
 * `<figure class="closed-job closed-job__flavor topcard__flavor-row">
 *    <figcaption>No longer accepting applications</figcaption></figure>`
 * in the top card, above the description markup. Recruiter boilerplate inside a job
 * description can also quote "no longer accepting applications" (e.g. "apply before this
 * role is no longer accepting applications"), and a false "closed" talks the user out of a
 * job that is still live — worse than a missed detection, which the liveness sweep
 * (pipeline/liveness.ts) gets another chance at.
 *
 * So this slices the HTML at the first sign of the description markup and only tests the
 * part before it. The banner missing from that slice is NOT proof the posting is open — it
 * is simply no evidence either way, exactly like every other absent field this parser
 * returns as undefined instead of guessing.
 */
export function detectClosedBanner(html: string): boolean {
  const boundary = DESCRIPTION_MARKUP_PATTERN.exec(html);
  const topCardHtml = boundary ? html.slice(0, boundary.index) : html;
  return CLOSED_BANNER_PATTERN.test(topCardHtml);
}

/**
 * Parses the public job detail page.
 *
 * This is where seniority and employment type come from. The search endpoint ignores
 * both as filters, so they are only reachable per posting — which is exactly
 * why the pipeline filters on them after normalization instead of via the URL.
 */
export function parseJobDetail(html: string): GuestDetail {
  const $ = cheerio.load(html);
  const detail: GuestDetail = { closed: detectClosedBanner(html) };

  const markup = $('.show-more-less-html__markup').first();
  const body = markup.length > 0 ? markup : $('.description__text').first();
  const description = htmlToText(body.html() ?? '');
  if (description) detail.description = description;

  // The criteria list is label/value pairs: "Seniority level" -> "Mid-Senior level".
  $('.description__job-criteria-item').each((_, element) => {
    const item = $(element);
    const label = text(item.find('.description__job-criteria-subheader').text())?.toLowerCase();
    const value = text(item.find('.description__job-criteria-text').text())?.toLowerCase();
    if (!label || !value) return;

    if (label.includes('seniority')) {
      const seniority = SENIORITY_BY_LABEL[value];
      if (seniority) detail.seniority = seniority;
    } else if (label.includes('employment type')) {
      const employmentType = EMPLOYMENT_BY_LABEL[value];
      if (employmentType) detail.employmentType = employmentType;
    }
  });

  const applicationUrl = $('a[data-tracking-control-name*="apply"], .apply-button')
    .first()
    .attr('href');
  if (applicationUrl && isRealApplicationUrl(applicationUrl)) {
    detail.applicationUrl = applicationUrl;
  }

  return detail;
}

/**
 * Rejects LinkedIn's own signup and login links.
 *
 * The guest surface never exposes the employer's apply URL — applying requires an
 * account — so the "apply" button points at `linkedin.com/signup/cold-join`, THE SAME
 * URL for every posting. Storing it produced four postings from four different companies
 * sharing one applicationUrl, and deduplication merged them into a single Job.
 *
 * Coverage measurement did not catch it: the field was populated 83% of the time. It was
 * 83% identical noise. Presence is not usefulness.
 */
function isRealApplicationUrl(url: string): boolean {
  const lower = url.toLowerCase();
  if (!lower.startsWith('http')) return false;
  return !/linkedin\.com\/(signup|login|uas\/login|checkpoint|authwall)/.test(lower);
}

/**
 * Best-effort work mode from the title and location text.
 *
 * LinkedIn does not expose work mode on the guest surface at all — the f_WT filter is
 * ignored and no field carries it. This is a heuristic and it is allowed to return
 * undefined, which is the honest answer most of the time. It must never guess ONSITE
 * from absence: "no mention of remote" is not evidence of on-site.
 */
export function inferWorkMode(title: string, location: string | undefined): WorkMode | undefined {
  const haystack = `${title} ${location ?? ''}`.toLowerCase();
  if (/\bhybrid\b|\bhíbrido\b|\bhibrido\b/.test(haystack)) return 'HYBRID';
  if (/\bremote\b|\bremoto\b|\bteletrabajo\b/.test(haystack)) return 'REMOTE';
  if (/\bon-?site\b|\bpresencial\b/.test(haystack)) return 'ONSITE';
  return undefined;
}
