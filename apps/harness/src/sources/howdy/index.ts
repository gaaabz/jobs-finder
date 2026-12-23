import type { SearchQuery, SourceName } from '@jobs-finder/database';
import { config } from '../../config';
import { get, sleep } from '../../lib/http';
import { logger } from '../../lib/logger';
import { titleMatchesKeywords } from '../ats/eligibility';
import type { JobSource, PushdownSupport, RawJob, SearchOptions, SearchOutcome } from '../types';
import { SourceError } from '../types';
import { HOWDY_ORIGIN, parseCareersList, parseJobPosting, toRawJob } from './parser';

const DETAIL_DELAY_MS = 300;
const HEADERS = { 'User-Agent': 'Mozilla/5.0' };

export interface HowdySourceDeps {
  get?: typeof get;
  delayMs?: number;
}

/**
 * Howdy's careers site. The list carries titles only, so the keyword filter runs on it and
 * only matching postings cost a detail request, read from the page's JobPosting JSON-LD.
 * Postings are evergreen, so there is no recency filter.
 */
export class HowdySource implements JobSource {
  readonly name: SourceName = 'HOWDY';

  readonly pushdown: PushdownSupport = {
    keywords: true,
    location: false,
    postedWithin: false,
    workModes: false,
    seniorities: false,
    employmentTypes: false,
  };

  private readonly httpGet: typeof get;
  private readonly delayMs: number;

  constructor(deps: HowdySourceDeps = {}) {
    this.httpGet = deps.get ?? get;
    this.delayMs = deps.delayMs ?? DETAIL_DELAY_MS;
  }

  async search(query: SearchQuery, options: SearchOptions = {}): Promise<SearchOutcome> {
    const { signal, observer } = options;
    const log = logger.child({ source: this.name, searchQuery: query.name });
    const warnings: string[] = [];

    let response: Awaited<ReturnType<typeof get>>;
    try {
      response = await this.httpGet(`${HOWDY_ORIGIN}/careers`, { signal, headers: HEADERS });
    } catch (error) {
      throw new SourceError('Howdy careers request failed', this.name, error);
    }
    if (response.status !== 200) {
      throw new SourceError(`Howdy careers returned HTTP ${response.status}`, this.name);
    }

    const listings = parseCareersList(response.body);
    if (listings.length === 0) {
      throw new SourceError('Howdy careers page listed no postings', this.name);
    }

    const matching = listings.filter((listing) =>
      titleMatchesKeywords(listing.title, query.keywords || ''),
    );
    const selected = matching.slice(0, config.maxJobsPerQuery);
    if (matching.length > selected.length) {
      warnings.push(
        `stopped at the ${config.maxJobsPerQuery}-posting cap; more results were available`,
      );
    }

    const jobs: RawJob[] = [];
    for (const [index, listing] of selected.entries()) {
      if (signal?.aborted) throw new Error('aborted');
      if (index > 0) await sleep(this.delayMs, signal);

      const label = listing.title || listing.id;
      let detail: Awaited<ReturnType<typeof get>>;
      try {
        detail = await this.httpGet(`${HOWDY_ORIGIN}${listing.path}`, {
          signal,
          headers: HEADERS,
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        warnings.push(`${label}: detail request failed`);
        continue;
      }
      if (detail.status !== 200) {
        warnings.push(`${label}: detail returned HTTP ${detail.status}`);
        continue;
      }

      const posting = parseJobPosting(detail.body);
      const job = posting ? toRawJob(listing, posting) : null;
      if (!job) {
        warnings.push(`${label}: no JobPosting data on the detail page`);
        continue;
      }
      jobs.push(job);
    }

    if (jobs.length > 0) await observer?.onJobs?.(jobs, 'listing');
    log.info('careers collected', {
      listed: listings.length,
      matching: matching.length,
      kept: jobs.length,
    });

    return { strategy: 'PUBLIC_GUEST', jobs, warnings };
  }
}
