import type { SearchQuery, SourceName, WorkMode } from '@jobs-finder/database';
import { config } from '../../config';
import { get } from '../../lib/http';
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
import { type Gate, linkedinGate } from './gate';
import { type GuestCard, inferWorkMode, parseJobDetail, parseSearchPage } from './parser';

const SEARCH_ENDPOINT = 'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search';
const DETAIL_ENDPOINT = 'https://www.linkedin.com/jobs-guest/jobs/api/jobPosting';

/** Measured: the endpoint returns ten postings per request, whatever step you use. */
const PAGE_SIZE = 10;
/** Measured: start=1000 and above return HTTP 400. */
const MAX_START = 1000;
/**
 * An empty page is not proof the results ran out.
 *
 * A probe hit start=800 returning HTTP 200 with a 26-byte body and zero postings, while
 * start=900 and start=975 returned ten each. Re-requesting that exact URL five times
 * returned ten every time. The empty response is intermittent and non-deterministic.
 *
 * Trusting it would truncate the run silently and lose hundreds of postings with no
 * error to show for it. So an empty page is retried before it is believed.
 */
const EMPTY_PAGE_RETRIES = 2;
/** Consecutive full-but-all-known pages after which pagination is treated as stuck. */
const STALE_PAGE_LIMIT = 3;

/**
 * f_WT codes LinkedIn's own filter UI sends: 1 onsite, 2 remote, 3 hybrid.
 *
 * Used only to build the guard parameter below — see buildWorkModeParam and
 * LinkedInSource.pushdown's doc comment for why sending it changes nothing today.
 */
const WORK_MODE_CODES: Record<WorkMode, string> = {
  ONSITE: '1',
  REMOTE: '2',
  HYBRID: '3',
};

/**
 * Builds f_WT as a guard only (deliberate): probing
 * proved the guest endpoint ignores it, so this cannot narrow results today, only if
 * LinkedIn ever starts honouring it. Codes are sorted ascending rather than kept in
 * query.workModes's own order, so the same set of modes always produces the same URL
 * regardless of how the array was built — a stable URL is what makes this diffable in
 * request logs. Returns null for an empty array so buildSearchUrl can omit the parameter
 * entirely instead of sending one that means "no preference" the hard way.
 */
function buildWorkModeParam(workModes: WorkMode[]): string | null {
  if (workModes.length === 0) return null;
  const codes = new Set(workModes.map((mode) => WORK_MODE_CODES[mode]));
  return [...codes].sort().join(',');
}

/**
 * LinkedIn via the public guest surface.
 *
 * The authenticated strategy is deferred: the guest endpoint returns ~1000
 * postings per query with no observed rate limiting, which removed the reason to risk
 * an account. The cost is that three documented filters are ignored, so this source
 * over-fetches and declares what it cannot push down.
 */
export class LinkedInSource implements JobSource {
  readonly name: SourceName = 'LINKEDIN';
  readonly settlesPagesBeforeNext = true as const;

  constructor(private readonly gate: Gate = linkedinGate) {}

  /**
   * Found by differential probing against an invented control parameter:
   * f_TPR and geoId are honoured; f_WT, f_E and f_JT are ignored exactly like the
   * control. Re-probed 2026-09-22 with keywords=frontend, geoId=91000011, f_TPR=r86400:
   * f_WT=1 and f_WT=2 both returned the identical 10 job ids in the same order as the
   * unfiltered baseline, so it is still ignored. buildSearchUrl sends f_WT anyway, but only
   * as a guard — it can only narrow results the day LinkedIn
   * starts honouring it, never today. Declaring workModes false here is what keeps it
   * false: the pipeline's prefilter (pipeline/score.ts) and the scorer are what actually
   * enforce work mode, and that must stay true regardless of whether the guard parameter
   * is silently doing anything.
   */
  readonly pushdown: PushdownSupport = {
    keywords: true,
    location: true,
    postedWithin: true,
    workModes: false,
    seniorities: false,
    employmentTypes: false,
  };

  async search(query: SearchQuery, options: SearchOptions = {}): Promise<SearchOutcome> {
    const { signal, observer } = options;
    const log = logger.child({ source: this.name, searchQuery: query.name });
    const warnings: string[] = [];
    const jobs: RawJob[] = [];
    // Cards are handed over page by page so the queue starts filling while the search walks on.
    const onNewCards = async (newCards: GuestCard[]): Promise<void> => {
      if (signal?.aborted) throw new Error('aborted');
      const page = newCards.map((card) => this.cardOnlyJob(card));
      jobs.push(...page);
      await observer?.onJobs?.(page, 'card-only');
    };
    const cards = await this.collectCards(query, warnings, log, onNewCards, signal);

    log.info('search pages collected', { cards: cards.length });

    return { strategy: 'PUBLIC_GUEST', jobs, warnings };
  }

  /** Walks the search endpoint until it dries up, hits the ceiling, or reaches the cap. */
  private async collectCards(
    query: SearchQuery,
    warnings: string[],
    log: ReturnType<typeof logger.child>,
    onNewCards: (cards: GuestCard[]) => Promise<void>,
    signal?: AbortSignal,
  ): Promise<GuestCard[]> {
    const seen = new Map<string, GuestCard>();
    let staleStreak = 0;

    for (let start = 0; start < MAX_START; start += PAGE_SIZE) {
      if (signal?.aborted) throw new Error('aborted');
      if (seen.size >= config.maxJobsPerQuery) {
        warnings.push(
          `stopped at the ${config.maxJobsPerQuery}-posting cap; more results were available`,
        );
        break;
      }

      const page = await this.fetchPageWithEmptyRetry(query, start, log, signal);

      if (page.length === 0) {
        log.info('pagination exhausted', { start, total: seen.size });
        break;
      }

      const before = seen.size;
      const fresh: GuestCard[] = [];
      for (const card of page) {
        if (seen.has(card.externalJobId) || seen.size >= config.maxJobsPerQuery) continue;
        seen.set(card.externalJobId, card);
        fresh.push(card);
      }
      log.info('page collected', {
        start,
        cards: page.length,
        new: fresh.length,
        total: seen.size,
      });
      await onNewCards(fresh);

      // Full pages that add nothing new mean `start` stopped advancing the result set.
      // Without this guard the loop would walk all 100 pages returning the same ten
      // postings — a hundred requests to collect ten jobs, with nothing in the logs
      // saying why the run took four minutes.
      if (seen.size === before) {
        staleStreak += 1;
        if (staleStreak >= STALE_PAGE_LIMIT) {
          warnings.push(`pagination stopped advancing at start=${start}; stopped early`);
          log.warn('pagination returning only known ids, stopping', { start, total: seen.size });
          break;
        }
      } else {
        staleStreak = 0;
      }
    }

    return [...seen.values()];
  }

  /**
   * Fetches one page, re-requesting it when it comes back empty.
   *
   * Returns an empty array only after EMPTY_PAGE_RETRIES consecutive empty responses,
   * which is the point where "no results" becomes credible rather than assumed.
   */
  private async fetchPageWithEmptyRetry(
    query: SearchQuery,
    start: number,
    log: ReturnType<typeof logger.child>,
    signal?: AbortSignal,
  ): Promise<GuestCard[]> {
    const url = this.buildSearchUrl(query, start);

    for (let attempt = 0; attempt <= EMPTY_PAGE_RETRIES; attempt++) {
      let response: Awaited<ReturnType<typeof get>>;
      try {
        response = await this.gate.run(() => get(url, { signal }), signal);
      } catch (error) {
        throw new SourceError(`LinkedIn search failed at start=${start}`, this.name, error);
      }

      // Past the ceiling. A permanent answer, not a transient one.
      if (response.status === 400) return [];
      if (response.status !== 200) {
        throw new SourceError(
          `LinkedIn search returned HTTP ${response.status} at start=${start}`,
          this.name,
        );
      }

      const cards = parseSearchPage(response.body);
      if (cards.length > 0) return cards;

      if (attempt < EMPTY_PAGE_RETRIES) {
        log.warn('empty page, retrying before treating it as exhausted', {
          start,
          attempt: attempt + 1,
          bodyBytes: response.body.length,
        });
      }
    }

    return [];
  }

  /** The card fields alone, shaped as a RawJob — what `search` reports. */
  private cardOnlyJob(card: GuestCard): RawJob {
    const base: RawJob = {
      externalJobId: card.externalJobId,
      sourceUrl: card.sourceUrl,
      title: card.title,
      company: card.company,
      raw: { card: { ...card } },
    };
    if (card.location) base.location = card.location;
    if (card.publishedAt) base.publishedAt = card.publishedAt;

    const inferred = inferWorkMode(card.title, card.location);
    if (inferred) base.workMode = inferred;

    return base;
  }

  /**
   * Fetches the public detail page for the fields the search card does not carry.
   *
   * 404/410 is positive evidence the posting is gone, so it returns the card marked closed.
   * Any other failure throws: the queue retries it instead of persisting a posting the
   * prefilter and the scorer would see half-blind.
   */
  async fetchDetail(card: RawJob, signal?: AbortSignal): Promise<RawJob> {
    const base: RawJob = { ...card, raw: { ...card.raw } };

    let response: Awaited<ReturnType<typeof get>>;
    try {
      const url = `${DETAIL_ENDPOINT}/${card.externalJobId}`;
      response = await this.gate.run(() => get(url, { signal }), signal);
    } catch (error) {
      if (signal?.aborted) throw new Error('aborted');
      throw new SourceError(
        `LinkedIn detail fetch failed for ${card.externalJobId}`,
        this.name,
        error,
      );
    }

    if (response.status === 404 || response.status === 410) {
      base.closed = true;
      return base;
    }
    if (response.status !== 200) {
      throw new SourceError(
        `LinkedIn detail returned HTTP ${response.status} for ${card.externalJobId}`,
        this.name,
      );
    }

    const detail = parseJobDetail(response.body);
    if (detail.description) base.description = detail.description;
    if (detail.seniority) base.seniority = detail.seniority;
    if (detail.employmentType) base.employmentType = detail.employmentType;
    if (detail.workMode) base.workMode = detail.workMode;
    if (detail.applicationUrl) base.applicationUrl = detail.applicationUrl;
    if (detail.closed) base.closed = true;
    base.raw = { ...base.raw, detail: { ...detail } };

    return base;
  }

  /**
   * The liveness sweep's per-posting check (pipeline/liveness.ts): re-fetches the same
   * detail page `fetchDetail()` fetches, without persisting anything itself.
   *
   * A single attempt (`maxAttempts: 1`) is deliberate, not a corner cut: the sweep runs over
   * many postings under a run-scoped cap, and a transient failure here costs nothing — the
   * candidate simply stays the oldest-unchecked and is retried automatically next sweep (see
   * sweepLiveness's ordering). Paying get()'s full exponential backoff per posting would
   * shrink how many postings one run-scoped cap can actually check, for a signal whose loss
   * is already fully recoverable.
   */
  async checkLiveness(externalJobId: string, signal?: AbortSignal): Promise<LivenessVerdict> {
    try {
      const url = `${DETAIL_ENDPOINT}/${externalJobId}`;
      const response = await this.gate.run(() => get(url, { signal, maxAttempts: 1 }), signal);

      if (response.status === 404 || response.status === 410) return 'closed';
      if (response.status !== 200) {
        logger.warn('liveness check returned a non-terminal status, treating as unknown', {
          externalJobId,
          status: response.status,
        });
        return 'unknown';
      }

      return parseJobDetail(response.body).closed ? 'closed' : 'open';
    } catch (error) {
      if (signal?.aborted) throw new Error('aborted');
      logger.warn('liveness check failed, treating as unknown', { externalJobId, error });
      return 'unknown';
    }
  }

  /**
   * Builds the search URL from semantic criteria.
   *
   * Only the parameters the endpoint was shown to honour as real filters are sent as
   * such. seniorities and employmentTypes stay deliberately absent for that reason:
   * sending them would look like filtering while changing nothing, which is worse than not
   * sending them.
   *
   * f_WT is the one exception: it is sent even though it does nothing today,
   * because it is a guard, not a filter (see pushdown's doc comment above) — free to send,
   * and it costs nothing to have it start working the day LinkedIn does honour it. That is
   * also why pushdown.workModes stays false regardless: the pipeline keeps enforcing work
   * mode itself either way.
   */
  private buildSearchUrl(query: SearchQuery, start: number): string {
    const url = new URL(SEARCH_ENDPOINT);
    url.searchParams.set('keywords', query.keywords);
    if (query.geoId) url.searchParams.set('geoId', query.geoId);
    else if (query.locationLabel) url.searchParams.set('location', query.locationLabel);
    if (query.postedWithinSeconds) {
      url.searchParams.set('f_TPR', `r${query.postedWithinSeconds}`);
    }
    const workModeParam = buildWorkModeParam(query.workModes);
    if (workModeParam) url.searchParams.set('f_WT', workModeParam);
    url.searchParams.set('start', String(start));
    return url.toString();
  }
}
