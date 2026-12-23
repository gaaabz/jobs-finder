import type { SearchQuery, SourceName } from '@jobs-finder/database';
import { config } from '../../config';
import { sleep } from '../../lib/http';
import { logger } from '../../lib/logger';
import { titleMatchesKeywords } from '../ats/eligibility';
import type {
  JobSource,
  LivenessVerdict,
  PushdownSupport,
  RawJob,
  SearchOptions,
  SearchOutcome,
} from '../types';
import { SourceError } from '../types';
import { STRIDER_ID_PREFIX, STRIDER_JOBS_URL, STRIDER_ORIGIN } from './constants';
import { type OfficialGet, type OfficialResponse, officialGet } from './http';
import {
  parseJobPosting,
  parseJobsList,
  postingMatchesSegment,
  segmentFromPath,
  toRawJob,
} from './parser';

const DETAIL_DELAY_MS = 300;

export interface StriderSourceDeps {
  get?: OfficialGet;
  delayMs?: number;
}

function segmentFromExternalId(externalJobId: string): string | null {
  if (!externalJobId.startsWith(STRIDER_ID_PREFIX)) return null;
  const segment = externalJobId.slice(STRIDER_ID_PREFIX.length);
  return segmentFromPath(`/jobs/${segment}`);
}

/**
 * Strider's public jobs page. The listing carries titles only, so the keyword filter runs on
 * it and only matching postings cost a detail request, read from the page's JobPosting
 * JSON-LD. Every request stays on the official origin; there is no login, cookie or browser.
 * Postings are evergreen, so there is no recency filter.
 */
export class StriderSource implements JobSource {
  readonly name: SourceName = 'STRIDER';

  readonly pushdown: PushdownSupport = {
    keywords: true,
    location: false,
    postedWithin: false,
    workModes: false,
    seniorities: false,
    employmentTypes: false,
  };

  private readonly httpGet: OfficialGet;
  private readonly delayMs: number;

  constructor(deps: StriderSourceDeps = {}) {
    this.httpGet = deps.get ?? officialGet;
    this.delayMs = deps.delayMs ?? DETAIL_DELAY_MS;
  }

  async search(query: SearchQuery, options: SearchOptions = {}): Promise<SearchOutcome> {
    const { signal, observer } = options;
    const log = logger.child({ source: this.name, searchQuery: query.name });
    const warnings: string[] = [];

    let response: OfficialResponse;
    try {
      response = await this.httpGet(STRIDER_JOBS_URL, { signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new SourceError('Strider listing request failed', this.name, error);
    }
    if (response.status !== 200) {
      throw new SourceError(`Strider listing returned HTTP ${response.status}`, this.name);
    }

    const listings = parseJobsList(response.body);
    if (listings.length === 0) {
      throw new SourceError('Strider listing page listed no postings', this.name);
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
      let detail: OfficialResponse;
      try {
        detail = await this.httpGet(`${STRIDER_ORIGIN}${listing.path}`, { signal });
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
    log.info('listing collected', {
      listed: listings.length,
      matching: matching.length,
      kept: jobs.length,
    });

    return { strategy: 'PUBLIC_GUEST', jobs, warnings };
  }

  /**
   * 'closed' only on a 404 or 410 of the posting's own page; 'open' only when that page still
   * carries a JobPosting for the same posting; every other answer, including redirects,
   * challenges and errors, is 'unknown'.
   */
  async checkLiveness(externalJobId: string, signal?: AbortSignal): Promise<LivenessVerdict> {
    const segment = segmentFromExternalId(externalJobId);
    if (!segment) return 'unknown';

    try {
      const response = await this.httpGet(`${STRIDER_JOBS_URL}/${segment}`, {
        signal,
        maxAttempts: 1,
      });
      if (response.status === 404 || response.status === 410) return 'closed';
      if (response.status !== 200) return 'unknown';

      const posting = parseJobPosting(response.body);
      return posting && postingMatchesSegment(posting, segment) ? 'open' : 'unknown';
    } catch (error) {
      if (signal?.aborted) throw new Error('aborted');
      logger.warn('strider liveness check failed, treating as unknown', { externalJobId, error });
      return 'unknown';
    }
  }
}
