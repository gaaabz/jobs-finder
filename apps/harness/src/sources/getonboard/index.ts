import type { SearchQuery, SourceName } from '@jobs-finder/database';
import { config } from '../../config';
import { get, sleep } from '../../lib/http';
import { logger } from '../../lib/logger';
import type { JobSource, PushdownSupport, RawJob, SearchOptions, SearchOutcome } from '../types';
import { SourceError } from '../types';
import { type GetOnBoardPage, parseSearchResponse, toRawJob } from './parser';

const ENDPOINT = 'https://www.getonbrd.com/api/v0/search/jobs';
const PER_PAGE = 100;

/** Safety net against a provider that keeps claiming more pages exist. */
const MAX_PAGES = 50;

/**
 * Get on Board through its public JSON API. The listing carries the full posting, so there
 * is no detail phase. Results are not date-ordered, so recency is enforced here.
 */
export class GetOnBoardSource implements JobSource {
  readonly name: SourceName = 'GETONBOARD';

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
    const cutoff =
      query.postedWithinSeconds && query.postedWithinSeconds > 0
        ? Date.now() - query.postedWithinSeconds * 1000
        : null;

    let page = 1;
    let hasNextPage = true;
    let truncated = false;

    for (let requested = 0; requested < MAX_PAGES && hasNextPage; requested++) {
      if (signal?.aborted) throw new Error('aborted');

      let response: Awaited<ReturnType<typeof get>>;
      try {
        response = await get(this.buildUrl(query, page), { signal });
      } catch (error) {
        throw new SourceError(`Get on Board search failed at page=${page}`, this.name, error);
      }
      if (response.status !== 200) {
        throw new SourceError(
          `Get on Board search returned HTTP ${response.status} at page=${page}`,
          this.name,
        );
      }

      let parsed: GetOnBoardPage;
      try {
        parsed = parseSearchResponse(response.body);
      } catch (error) {
        throw new SourceError(
          `Get on Board response was malformed at page=${page}`,
          this.name,
          error,
        );
      }

      const listed: RawJob[] = [];
      let capped = false;
      let rowsRemaining = false;
      try {
        for (const [index, entry] of parsed.jobs.entries()) {
          const job = toRawJob(entry);
          if (!job) continue;
          if (cutoff !== null && job.publishedAt && job.publishedAt.getTime() < cutoff) continue;

          jobs.push(job);
          listed.push(job);
          if (jobs.length >= config.maxJobsPerQuery) {
            capped = true;
            rowsRemaining = index < parsed.jobs.length - 1;
            break;
          }
        }
      } catch (error) {
        throw new SourceError(
          `Get on Board response mapping failed at page=${page}`,
          this.name,
          error,
        );
      }
      if (listed.length > 0) await observer?.onJobs?.(listed, 'listing');

      const moreOnProvider = parsed.page < parsed.totalPages;
      if (capped && (rowsRemaining || moreOnProvider)) truncated = true;

      hasNextPage = moreOnProvider && !capped && parsed.jobs.length > 0;
      log.info('page collected', { page, hasNextPage, total: jobs.length });

      if (hasNextPage) {
        page = parsed.page + 1;
        await sleep(config.requestDelayMs, signal);
      }
    }

    if (hasNextPage) {
      warnings.push(`stopped at the ${MAX_PAGES}-page ceiling; more results were available`);
    }
    if (truncated) {
      warnings.push(
        `stopped at the ${config.maxJobsPerQuery}-posting cap; more results were available`,
      );
    }

    return { strategy: 'PUBLIC_GUEST', jobs, warnings };
  }

  /** `geoId` is `remote` (fully remote only) or an ISO country code. */
  private buildUrl(query: SearchQuery, page: number): string {
    const url = new URL(ENDPOINT);
    url.searchParams.set('query', query.keywords || '');
    url.searchParams.set('per_page', String(PER_PAGE));
    url.searchParams.set('page', String(page));
    url.searchParams.set('expand', JSON.stringify(['company']));
    if (query.geoId === 'remote') url.searchParams.set('remote', 'true');
    else if (query.geoId) url.searchParams.set('country_code', query.geoId);
    return url.toString();
  }
}
