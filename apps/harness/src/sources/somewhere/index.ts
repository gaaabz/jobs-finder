import type { SearchQuery, SourceName } from '@jobs-finder/database';
import { config } from '../../config';
import { get, sleep } from '../../lib/http';
import { logger } from '../../lib/logger';
import type {
  JobSource,
  LivenessVerdict,
  PushdownSupport,
  RawJob,
  SearchOptions,
  SearchOutcome,
} from '../types';
import { SourceError } from '../types';
import {
  applyUrl,
  parseJobsResponse,
  readApplyPageLiveness,
  type SomewherePage,
  toRawJob,
} from './parser';

const ENDPOINT = 'https://salarycalculator.somewheretypingtest.com/api/trpc/jobs.getJobs';

/**
 * Hard ceiling on requests per search, independent of `config.maxJobsPerQuery`.
 *
 * Mirrors `LinkedInSource`'s `MAX_START` (`linkedin/index.ts`): a fixed module constant,
 * not a `HARNESS_*` env var, because it is a safety net rather than a deployment knob — the
 * two real bounds (`config.maxJobsPerQuery` and the stuck-cursor guard below) are the ones
 * meant to be tuned. Set comfortably above the ~181-page unfiltered corpus observed in
 * `exploration.md`, so a legitimate full-corpus crawl is never cut short; it only stops a
 * pagination loop that would otherwise run away (e.g. `maxJobsPerQuery` configured very
 * high, or a provider bug that keeps claiming more pages exist).
 */
const MAX_PAGES = 300;

/**
 * Somewhere.com via its public tRPC `jobs.getJobs` endpoint.
 *
 * Plain `fetch` (through `lib/http.get`, which already retries 429/5xx), integer page-number
 * pagination, no browser. The endpoint returns the full posting — including the JD HTML — in
 * the listing itself, so there is no detail phase (see `parser.ts`).
 */
export class SomewhereSource implements JobSource {
  readonly name: SourceName = 'SOMEWHERE';

  readonly pushdown: PushdownSupport = {
    keywords: true,
    location: true,
    postedWithin: false,
    workModes: false,
    seniorities: false,
    employmentTypes: false,
  };

  async search(query: SearchQuery, options: SearchOptions = {}): Promise<SearchOutcome> {
    const { signal, observer } = options;
    const log = logger.child({ source: this.name, searchQuery: query.name });
    const warnings: string[] = [];
    const jobs: RawJob[] = [];

    // The provider's cursor is 1-based (page 1 -> nextCursor: 2; verified with real
    // requests, see exploration.md). Starting at 0 double-fetches page 1 under the guise
    // of paging, or empties the whole search if the provider treats 0 as out of range.
    let page = 1;
    let hasNextPage = true;
    // Set only when the cap actually cut off results the provider still had to give — never
    // just because a count happened to reach the cap on an exhaustive final page (S1: see the
    // per-page reasoning below for what distinguishes the two).
    let truncated = false;
    // Rows seen across all pages, kept alongside the collected count as an independent bound.
    let seen = 0;

    for (let requested = 0; requested < MAX_PAGES && hasNextPage; requested++) {
      if (signal?.aborted) throw new Error('aborted');

      const url = this.buildUrl(query, page);
      let response: Awaited<ReturnType<typeof get>>;
      try {
        response = await get(url, { signal });
      } catch (error) {
        throw new SourceError(`Somewhere search failed at page=${page}`, this.name, error);
      }

      if (response.status !== 200) {
        throw new SourceError(
          `Somewhere search returned HTTP ${response.status} at page=${page}`,
          this.name,
        );
      }

      let parsed: SomewherePage;
      try {
        parsed = parseJobsResponse(response.body);
      } catch (error) {
        throw new SourceError(`Somewhere response was malformed at page=${page}`, this.name, error);
      }

      // Whether the cap, if it fires below, cut off rows this exact page still had left to
      // offer — as opposed to firing on the page's last row with nothing left behind it
      // (S1's distinction: the latter can still be an exhaustive run, not a truncated one).
      const listed: RawJob[] = [];
      let cappedWithRowsRemaining = false;
      let cappedByCount = false;

      // A per-row mapping failure that slips past `toRawJob`'s own guards is still wrapped
      // in `SourceError`, exactly like the parse/transport failures above — a malformed row
      // degrades the run to a typed failure, never a bare TypeError escaping `search()`.
      try {
        for (const [index, entry] of parsed.jobs.entries()) {
          seen += 1;
          const job = toRawJob(entry);
          if (!job) continue;

          jobs.push(job);
          listed.push(job);
          // Bounded mid-page: the cap is on collected postings, not on pages requested, so a
          // page that would overshoot it is truncated rather than discarded whole.
          if (jobs.length >= config.maxJobsPerQuery) {
            cappedByCount = true;
            cappedWithRowsRemaining = index < parsed.jobs.length - 1;
            break;
          }
        }
      } catch (error) {
        throw new SourceError(
          `Somewhere response mapping failed at page=${page}`,
          this.name,
          error,
        );
      }
      if (listed.length > 0) await observer?.onJobs?.(listed, 'listing');

      // Reaching this bound means the whole page was already processed, so there is no
      // "rows remaining on this page" case to track, unlike the count-based cap.
      const cappedBySeen = !cappedByCount && seen >= config.maxJobsPerQuery;
      const capped = cappedByCount || cappedBySeen;

      // S1: a cap hit on this page only degrades the run when the provider still had more
      // to give — either more rows on the page just capped mid-way, or another page after
      // this one. A cap that lands exactly on the last row of the provider's own last page
      // is not a truncation; it is a coincidence, and the run was exhaustive either way.
      if (capped && (cappedWithRowsRemaining || parsed.hasNextPage)) {
        truncated = true;
      }

      hasNextPage = parsed.hasNextPage && !capped;
      log.info('page collected', { page, hasNextPage, total: jobs.length, seen });

      if (hasNextPage) {
        // Follow the provider's own `nextCursor` rather than incrementing a local counter:
        // a self-managed counter is exactly what produced the 0-based pagination defect
        // this source shipped with, and it is precisely the field `nextCursor` exists to
        // prevent. A `nextCursor` that is not a valid forward-moving integer means the
        // provider is not actually advancing — treat that as a stuck page rather than
        // guessing a next value.
        const nextCursor = parsed.nextCursor;
        if (!Number.isInteger(nextCursor) || (nextCursor as number) <= page) {
          hasNextPage = false;
          warnings.push(
            `pagination stuck at page=${page}; the provider did not return a forward nextCursor`,
          );
          log.warn('pagination stuck, stopping', { page, nextCursor });
          break;
        }
        page = nextCursor as number;
        await sleep(config.requestDelayMs, signal);
      }
    }

    if (hasNextPage) {
      // Loop exited only because `requested` reached MAX_PAGES while the provider still
      // claimed more pages — the stuck-cursor branch above always sets hasNextPage=false
      // before its own break, so this is unambiguously the hard ceiling firing.
      warnings.push(`stopped at the ${MAX_PAGES}-page ceiling; more results were available`);
      log.warn('pagination hit the hard page ceiling', { page, seen, collected: jobs.length });
    }

    if (truncated) {
      warnings.push(
        `stopped at the ${config.maxJobsPerQuery}-posting cap; more results were available`,
      );
    }

    return { strategy: 'PUBLIC_GUEST', jobs, warnings };
  }

  /**
   * The liveness sweep's per-posting check (pipeline/liveness.ts): re-fetches the apply page
   * for this slug — the only per-posting surface the provider exposes at all (there is no
   * `jobs.getJob`/detail endpoint; see `exploration.md`) — without persisting anything
   * itself.
   *
   * Unlike LinkedIn, HTTP status carries no signal here: `applyUrl(slug)` answers 200 for a
   * slug that never existed just as it does for a live one (verified 2026-09-22).
   * `readApplyPageLiveness` (`parser.ts`) is what actually decides: 'closed' only on the
   * rendered closed banner, 'open' only when a rendered `<h1>` proves the page is showing a
   * real posting, 'unknown' when neither renders — an interstitial or anti-bot page served
   * as 200 is not evidence of anything and must not default to 'open'. A single attempt
   * (`maxAttempts: 1`) mirrors `LinkedInSource.checkLiveness`: this runs under a run-scoped
   * sweep cap, and a transient failure here costs nothing — the posting simply stays
   * oldest-unchecked and is retried next sweep.
   */
  async checkLiveness(externalJobId: string, signal?: AbortSignal): Promise<LivenessVerdict> {
    try {
      const response = await get(applyUrl(externalJobId), { signal, maxAttempts: 1 });

      if (response.status !== 200) {
        logger.warn('liveness check returned a non-terminal status, treating as unknown', {
          externalJobId,
          status: response.status,
        });
        return 'unknown';
      }

      return readApplyPageLiveness(response.body);
    } catch (error) {
      if (signal?.aborted) throw new Error('aborted');
      logger.warn('liveness check failed, treating as unknown', { externalJobId, error });
      return 'unknown';
    }
  }

  /**
   * `query` is REQUIRED by the provider and always sent (empty string when there are no
   * keywords); `geoId` maps to `countries: [geoId]`; `extraParams` (`isSourcingUnit`,
   * `industries`) passes through unchanged. `URLSearchParams.set` URL-encodes the whole
   * `input` value.
   */
  private buildUrl(query: SearchQuery, page: number): string {
    const extraParams = isPlainObject(query.extraParams) ? query.extraParams : {};
    const input: Record<string, unknown> = {
      ...extraParams,
      query: query.keywords || '',
      cursor: page,
    };
    if (query.geoId) input.countries = [query.geoId];

    const url = new URL(ENDPOINT);
    url.searchParams.set('input', JSON.stringify({ json: input }));
    return url.toString();
  }
}

/** `extraParams` is a Prisma JSON value; only a plain object is safe to spread. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
