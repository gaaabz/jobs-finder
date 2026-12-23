import type { SourceName, TransactionClient } from '@jobs-finder/database';
import type { NormalizedJob } from './normalize';

/**
 * One real opportunity, one Job row, however many sources published it.
 *
 * Four strategies in descending order of certainty. The first three merge automatically.
 * The fourth never does.
 *
 * That last line is the whole design. A false positive fuses two genuinely different
 * openings at the same company, and the second one disappears with no log and no way to
 * notice. Flagging costs one click; merging wrongly costs an opportunity you never knew
 * you had. So fuzzy matching sets a flag and a human decides.
 */

export type MatchStrategy =
  | 'EXTERNAL_ID'
  | 'APPLICATION_URL'
  | 'COMPANY_TITLE_LOCATION'
  | 'FUZZY_FLAG'
  | 'NEW';

export interface MatchResult {
  strategy: MatchStrategy;
  /** The existing Job this posting belongs to, when one was found with certainty. */
  jobId: string | null;
  /** Set only for FUZZY_FLAG: a candidate for a human to confirm or dismiss. */
  potentialDuplicateOfId: string | null;
}

/** Strips tracking parameters and trailing slashes so two links to the same posting match. */
export function normalizeUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    parsed.search = '';
    parsed.hash = '';
    const normalized = parsed.toString().replace(/\/$/, '');
    return normalized.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Reduces a title to its comparable core.
 *
 * Strips accents, punctuation and the seniority words companies sprinkle inconsistently,
 * so "Sr. Frontend Engineer" and "Senior Frontend Engineer" collapse to the same key.
 *
 * PARENTHESES ARE KEPT ON PURPOSE. An earlier version dropped them as noise and merged
 * four distinct Applaudo openings — "Frontend Engineer (GIS & Data Visualization)" and
 * its siblings — into a single Job, because without the parenthetical they are the same
 * string. That is the failure this whole module is built to avoid: the extra openings
 * vanished with no flag and no log.
 *
 * A parenthetical usually carries the specialization, which is exactly what distinguishes
 * two roles with the same base title. Keeping it means more flags and fewer automatic
 * merges — the recoverable side of the mistake.
 */
export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\b(sr|senior|jr|junior|ssr|semi[- ]?senior|mid|pleno)\b\.?/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function normalizeCompany(company: string): string {
  return company
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\b(inc|llc|ltd|sa|srl|s\.a\.|s\.r\.l\.|gmbh|bv)\b\.?/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** First token of a location: "Buenos Aires, Argentina" and "Buenos Aires" should match. */
export function normalizeLocation(location: string | null): string | null {
  if (!location) return null;
  const primary = location.split(',')[0];
  if (!primary) return null;
  return primary
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * URL paths that are the same for every posting on a platform: signup walls, login
 * redirects, generic careers landings. Matching on one of these means matching on nothing.
 */
const GENERIC_URL_PATTERN =
  /\/(signup|login|register|sign-?in|auth|authwall|checkpoint|cold-join)(\/|$|\?)/i;

export function isSpecificUrl(url: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (GENERIC_URL_PATTERN.test(parsed.pathname)) return false;
    // A bare domain identifies a company, not an opening.
    return parsed.pathname.replace(/\/$/, '').length > 1;
  } catch {
    return false;
  }
}

export async function matchExisting(
  tx: TransactionClient,
  job: NormalizedJob,
  source: SourceName,
): Promise<MatchResult> {
  // 1. Same posting, same provider. Cheap, exact, and backed by a unique index.
  const byExternalId = await tx.jobPosting.findUnique({
    where: { source_externalJobId: { source, externalJobId: job.externalJobId } },
    select: { jobId: true },
  });
  if (byExternalId) {
    return {
      strategy: 'EXTERNAL_ID',
      jobId: byExternalId.jobId,
      potentialDuplicateOfId: null,
    };
  }

  // 2. Same application URL. Two sources pointing at the same employer link is the same
  //    opening, regardless of how each platform titled it.
  //
  //    Guarded against generic URLs. A provider that hands out one shared signup link for
  //    every posting turns this strategy into "merge everything" — which is exactly what
  //    happened with linkedin.com/signup/cold-join. The parser filters those out now, but
  //    this check stays: dedup must not depend on every present and future parser being
  //    perfect, because the damage here is silent and unrecoverable.
  const applicationUrl = isSpecificUrl(job.applicationUrl)
    ? normalizeUrl(job.applicationUrl)
    : null;
  if (applicationUrl) {
    // Case-insensitive: persist.ts now stores applicationUrl exactly as the provider gave
    // it (it is also the display href), so the comparison — not the stored value — is
    // where normalizeUrl's lowercasing matters. Postgres-only (`mode: 'insensitive'`).
    const byUrl = await tx.jobPosting.findFirst({
      where: { applicationUrl: { equals: applicationUrl, mode: 'insensitive' } },
      select: { jobId: true },
    });
    if (byUrl) {
      return { strategy: 'APPLICATION_URL', jobId: byUrl.jobId, potentialDuplicateOfId: null };
    }
  }

  // 3. Same company, same normalized title, same city. Strong enough to merge: three
  //    independent fields agreeing is not a coincidence.
  const company = normalizeCompany(job.company);
  const title = normalizeTitle(job.title);
  const location = normalizeLocation(job.location);

  // Nothing left to compare on once the legal suffixes are stripped.
  if (!company || !title) return { strategy: 'NEW', jobId: null, potentialDuplicateOfId: null };

  // SQL cannot apply normalizeCompany, so the query casts a wider net on the first token
  // and the exact comparison happens in memory. Without this, "Globant" and "Globant
  // S.A." would never be considered the same employer.
  const companyToken = company.split(' ')[0] ?? company;
  const candidates = await tx.job.findMany({
    where: { company: { contains: companyToken, mode: 'insensitive' } },
    select: { id: true, title: true, location: true, company: true },
    take: 200,
  });
  const sameCompany = candidates.filter(
    (candidate) => normalizeCompany(candidate.company) === company,
  );

  const sameTitle = sameCompany.filter((candidate) => normalizeTitle(candidate.title) === title);

  const exact = sameTitle.find((candidate) => normalizeLocation(candidate.location) === location);
  if (exact) {
    return {
      strategy: 'COMPANY_TITLE_LOCATION',
      jobId: exact.id,
      potentialDuplicateOfId: null,
    };
  }

  // 4. Same company and title but a different location. Could be one remote role listed
  //    per city, or two real openings in two offices. We cannot tell, so we do not decide.
  const fuzzy = sameTitle[0];
  if (fuzzy) {
    return { strategy: 'FUZZY_FLAG', jobId: null, potentialDuplicateOfId: fuzzy.id };
  }

  return { strategy: 'NEW', jobId: null, potentialDuplicateOfId: null };
}
