import type { LivenessVerdict, RawJob } from '../types';

/**
 * Parser for Somewhere's public tRPC `jobs.getJobs` endpoint.
 *
 * The endpoint returns the full posting — including the JD HTML — in the listing response
 * itself, so there is no separate detail phase: everything this source can ever know about
 * a posting arrives here. Probed read-only on 2026-09-10: an undocumented endpoint on an
 * unrelated domain that can change without notice — which is why a malformed envelope
 * throws instead of degrading silently.
 */

/** One page of the `jobs.getJobs` response, after unwrapping the tRPC envelope. */
export interface SomewherePage {
  jobs: Record<string, unknown>[];
  nextCursor: number | null;
  hasNextPage: boolean;
}

/**
 * ATS form template; the slug lives in the URL PATH so it survives `normalizeUrl()`'s
 * query-stripping. Using the query-borne apply page instead would collapse every posting
 * to one identical `applicationUrl` and silently merge the whole source into one Job
 * (design decision, Judgment Day 2026-09-10). Used only as a fallback — see
 * `resolveApplicationUrl` — for when the provider's own `application_form_url` is absent
 * or unusable; while the provider's pattern holds this produces the same value as reading
 * the field directly.
 */
export const applyUrl = (slug: string): string => `https://recruitcrm.io/apply/${slug}`;

/** Human-facing canonical listing page. Stored as-is in `sourceUrl`, never normalized. */
const sourceUrl = (slug: string): string => `https://somewhere.com/jobs/apply?slug=${slug}`;

/**
 * The apply page's headline element. A live posting's `<h1>` is always its job title;
 * RecruitCRM's server-rendered "closed" banner (see below) is also an `<h1>`, and an
 * interstitial/anti-bot/error page served with HTTP 200 renders no `<h1>` at all — which is
 * exactly the three-way split `readApplyPageLiveness` needs.
 */
const H1_PATTERN = /<h1[^>]*>([\s\S]*?)<\/h1>/i;

/**
 * RecruitCRM's server-rendered banner text for a slug the apply page will not accept an
 * application for — the only positive-evidence *closed* signal this provider gives (see
 * `checkLiveness` in `index.ts`). Compared case-insensitively against the rendered `<h1>`'s
 * text content, never against the raw body.
 *
 * There is no per-job detail endpoint (`jobs.getJob`/`getJobBySlug` 404 — see
 * `exploration.md`), and the apply page (`applyUrl(slug)`) itself always answers HTTP 200,
 * even for a slug that never existed — confirmed 2026-09-22 against both a live listed slug
 * and a fabricated one, so HTTP status carries no signal here at all, unlike LinkedIn's
 * 404/410.
 *
 * This exact text also ships, unconditionally, on *every* apply page as a bundled i18n label
 * (`"applicationClosedLabel":"We are currently not accepting applications for this
 * position"`), inside a JSON blob passed to the client bundle. Matching the bare substring
 * against the whole body would treat every page as closed — comparing only against the
 * rendered `<h1>`'s extracted text is what makes this a positive signal instead of a false
 * positive. Verified against a live listed slug (renders `<h1>` with the job title) and a
 * fabricated slug (renders this exact `<h1>`) on 2026-09-22.
 */
const CLOSED_BANNER_TEXT = 'we are currently not accepting applications for this position';

/**
 * Reads the apply page's liveness verdict from its rendered `<h1>`.
 *
 * 'closed' only when the rendered `<h1>` text is the closed banner; 'open' only when a
 * rendered `<h1>` is present and is anything else (a live posting's `<h1>` is always its job
 * title — positive evidence the page rendered a real posting); 'unknown' when no `<h1>`
 * renders at all. Per `checkLiveness`'s contract ("'unknown' — never a guess"), a 200 with no
 * heading — an interstitial, anti-bot challenge, or error page the provider could serve
 * without ever returning a non-200 status — is not evidence of anything, so it must not
 * default to 'open' just because it was not the closed banner.
 */
export function readApplyPageLiveness(body: string): LivenessVerdict {
  const match = H1_PATTERN.exec(body);
  const text = match?.[1]
    ?.replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return 'unknown';

  return text.toLowerCase().includes(CLOSED_BANNER_TEXT) ? 'closed' : 'open';
}

/** True for a string that `new URL()` accepts as an absolute http(s) URL. */
function isUsableUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Resolves the ATS application URL for one posting.
 *
 * Reads the provider's own `application_form_url` when it is present and a usable
 * absolute URL, and falls back to the known RecruitCRM template only when the field is
 * absent or malformed — the template is a documented fallback, not the primary source.
 *
 * When `enable_job_application_form` is explicitly `0`, the provider is saying this
 * posting has no application form at all; returning the template anyway would fabricate
 * an apply link for a posting that cannot be applied to. `applicationUrl` is left
 * `undefined` in that case, so `RawJob`/`JobPosting` carries no applicationUrl and the
 * dashboard's `applicationUrl ?? sourceUrl` fallback (`apps/dashboard/lib/jobs/queries.ts`)
 * engages instead.
 */
function resolveApplicationUrl(job: Record<string, unknown>, slug: string): string | undefined {
  if (job.enable_job_application_form === 0) return undefined;

  const provided = job.application_form_url;
  if (typeof provided === 'string' && isUsableUrl(provided)) return provided;

  return applyUrl(slug);
}

/**
 * Unwraps `{ result: { data: { json: { jobs, nextCursor, hasNextPage } } } }`.
 *
 * Throws on any shape that is not that envelope, including invalid JSON and a missing or
 * non-array `jobs` field. A silently returned empty page would look like "no postings" and
 * hide an endpoint break; per spec this must fail loudly instead.
 */
export function parseJobsResponse(body: string): SomewherePage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    throw new Error(`Somewhere response is not valid JSON: ${(error as Error).message}`);
  }

  const envelope = parsed as { result?: { data?: { json?: unknown } } } | null;
  const json = envelope?.result?.data?.json;
  if (!json || typeof json !== 'object') {
    throw new Error('Somewhere response envelope is missing result.data.json');
  }

  const { jobs, nextCursor, hasNextPage } = json as Record<string, unknown>;
  if (!Array.isArray(jobs)) {
    throw new Error('Somewhere response envelope has no jobs array');
  }

  return {
    jobs: jobs as Record<string, unknown>[],
    nextCursor: typeof nextCursor === 'number' ? nextCursor : null,
    hasNextPage: hasNextPage === true,
  };
}

/**
 * `[city, ...countryBuckets]`, the only address fields the provider exposes; `undefined` if
 * none are present.
 *
 * `city` is part of the older schema and may no longer be sent at all (schema drift observed
 * 2026-09-22 — see the feature doc), but is still read when present in case it returns.
 * `country` is now a comma-separated bucket list with no space after the comma (e.g.
 * `"LATAM,South Africa"`, observed live 2026-09-22), where it used to be a single bucket
 * (`"LATAM"`). Splitting on `,` and rejoining with `", "` normalizes both shapes into one
 * readable label without guessing which buckets are more specific than others.
 */
function composeLocation(job: Record<string, unknown>): string | undefined {
  const city = typeof job.city === 'string' ? job.city.trim() : '';
  const countryBuckets =
    typeof job.country === 'string'
      ? job.country
          .split(',')
          .map((bucket) => bucket.trim())
          .filter((bucket) => bucket.length > 0)
      : [];
  const parts = [city, ...countryBuckets].filter((part) => part.length > 0);
  return parts.length > 0 ? parts.join(', ') : undefined;
}

function parsePublishedAt(value: unknown): Date | undefined {
  if (typeof value !== 'string') return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * Maps one provider job to a `RawJob`, or `null` when the row should be dropped entirely.
 *
 * Dropped when:
 *  - the row itself is not an object — `parseJobsResponse` only checks that `jobs` is an
 *    array, not that every element is a well-formed object, so a `null` or primitive entry
 *    from a malformed provider payload degrades here to a skipped row rather than throwing
 *    (per-row oddities degrade to null/skip; only a whole-search failure
 *    throws `SourceError`, which `SomewhereSource.search()` still guarantees by wrapping
 *    this mapping loop).
 *  - `job_status` is present and its `label` is not `"Open"` — the label is the listing's
 *    authoritative status when the provider sends it at all (per spec; `job_status_comment`
 *    is not consulted). An *absent* `job_status` (schema drift observed 2026-09-22 — see the
 *    feature doc; the live listing no longer always sends it) does NOT skip the row: this is
 *    a public listing endpoint that only ever returns currently-open postings in the first
 *    place, and a posting that later closes is now caught by `checkLiveness`'s sweep instead
 *    of by this filter. Only explicit non-Open evidence skips a row here.
 *  - `slug` is missing — no slug means no `externalJobId` and no application URL, so the
 *    row cannot be deduplicated or applied to.
 *
 * `custom_fields` (including `Hired Monthly Salary`, an internal hire record rather than a
 * posted range) is never read here: `salaryMin`/`salaryMax` are left absent and only ever
 * come from description parsing downstream, never guessed from this field.
 */
export function toRawJob(job: Record<string, unknown>): RawJob | null {
  if (typeof job !== 'object' || job === null) return null;

  const slug = typeof job.slug === 'string' ? job.slug : undefined;
  if (!slug) return null;

  const status = job.job_status as { label?: unknown } | undefined;
  if (status && status.label !== 'Open') return null;

  // `name` is the only title-like field the provider exposes; RawJob.title is required, so
  // an absent name falls back to the slug rather than leaving the field unset.
  const title = typeof job.name === 'string' && job.name.length > 0 ? job.name : slug;
  const description =
    typeof job.job_description_text === 'string' ? job.job_description_text : undefined;
  const location = composeLocation(job);
  const publishedAt = parsePublishedAt(job.created_on);

  const rawJob: RawJob = {
    externalJobId: slug,
    sourceUrl: sourceUrl(slug),
    title,
    company: 'Somewhere',
    raw: { ...job },
  };
  const applicationUrl = resolveApplicationUrl(job, slug);
  if (applicationUrl) rawJob.applicationUrl = applicationUrl;
  if (location) rawJob.location = location;
  if (description) rawJob.description = description;
  if (publishedAt) rawJob.publishedAt = publishedAt;

  return rawJob;
}
