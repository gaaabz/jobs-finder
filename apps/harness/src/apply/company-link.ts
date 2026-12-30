import type { AtsProvider } from '@jobs-finder/database';
import { get } from '../lib/http';
import { ATS_BOARDS } from '../sources/ats';
import { type ApplyJob, plain } from './questions';

const LINKEDIN = /(?:^|\.)linkedin\.com$/;
const SIGN_IN = /(?:^|\.)(?:google\.com|apple\.com|microsoftonline\.com|live\.com|gstatic\.com)$/;

function hostname(url: string): string | null {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) ? parsed.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

export const isLinkedIn = (url: string): boolean => LINKEDIN.test(hostname(url) ?? '');

export const isEasyApply = (url: string | null): boolean =>
  url?.startsWith('https://www.linkedin.com/jobs/') ?? false;

export function easyApplyUrl(posting: string): string {
  const { pathname } = new URL(posting);
  const id = /(\d+)\/?$/.exec(pathname)?.[1];
  return `https://www.linkedin.com${id ? `/jobs/view/${id}/` : pathname}`;
}

export function isCompanyPage(url: string): boolean {
  const host = hostname(url);
  return host !== null && !LINKEDIN.test(host) && !SIGN_IN.test(host) && !/lnkd\.in$/.test(host);
}

export function linkedInTarget(href: string | null): string | null {
  if (!href || !isLinkedIn(href)) return null;
  const target = new URL(href).searchParams.get('url');
  return target && isCompanyPage(target) ? target : null;
}

export function directLink(
  postings: readonly { sourceUrl: string; applicationUrl: string | null }[],
): string | null {
  for (const posting of postings) {
    const url = posting.applicationUrl ?? posting.sourceUrl;
    if (isCompanyPage(url)) return url;
  }
  return null;
}

export function boardSlugs(company: string): string[] {
  const words = plain(company)
    .replace(/[.@]/g, ' ')
    .replace(/\b(?:inc|llc|ltd|limited|corp|corporation|co|gmbh|sa|sl|sas|pty|plc)\b/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return [];
  return [...new Set([words.join(''), words.join('-')])];
}

function shared(left: string, right: string): number {
  const words = (value: string) =>
    new Set(
      plain(value)
        .split(' ')
        .filter((word) => word.length > 4),
    );
  const [a, b] = [words(left), words(right)];
  if (a.size < 20 || b.size < 20) return 0;
  let both = 0;
  for (const word of a) if (b.has(word)) both += 1;
  return both / Math.min(a.size, b.size);
}

export async function findOnBoards(
  job: ApplyJob,
  signal?: AbortSignal,
  request: typeof get = get,
): Promise<string | null> {
  if (!job.description) return null;
  const lookups = boardSlugs(job.company).flatMap((slug) =>
    (Object.keys(ATS_BOARDS) as AtsProvider[]).map(async (provider) => {
      const board = ATS_BOARDS[provider];
      const response = await request(board.url(slug), {
        signal,
        maxAttempts: 1,
        headers: { Accept: 'application/json' },
      });
      if (response.status !== 200) return [];
      return board
        .parse(response.body, { provider, slug, name: job.company })
        .filter((posting) => plain(posting.title) === plain(job.title))
        .map((posting) => posting.build())
        .filter((posting) => shared(job.description ?? '', posting.description ?? '') >= 0.7)
        .map((posting) => posting.sourceUrl);
    }),
  );
  const found = (await Promise.allSettled(lookups)).flatMap((result) =>
    result.status === 'fulfilled' ? result.value : [],
  );
  const unique = [...new Set(found)];
  return unique.length === 1 ? (unique[0] ?? null) : null;
}
