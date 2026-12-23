import { type AtsProvider, prisma, type SearchQuery, type SourceName } from '@jobs-finder/database';
import { config } from '../../config';
import { get, sleep } from '../../lib/http';
import { logger } from '../../lib/logger';
import type { JobSource, PushdownSupport, RawJob, SearchOptions, SearchOutcome } from '../types';
import { SourceError } from '../types';
import { ashbyUrl, parseAshby } from './ashby';
import { isOpenToLatam, REMOTE_LATAM_SCOPE, titleMatchesKeywords } from './eligibility';
import { greenhouseUrl, parseGreenhouse } from './greenhouse';
import { leverUrl, parseLever } from './lever';
import type { AtsBoardRef, AtsPosting } from './types';

const CONCURRENCY = 4;
const BOARD_DELAY_MS = 200;

export const ATS_BOARDS: Record<
  AtsProvider,
  { url(slug: string): string; parse(body: string, board: AtsBoardRef): AtsPosting[] }
> = {
  GREENHOUSE: { url: greenhouseUrl, parse: parseGreenhouse },
  LEVER: { url: leverUrl, parse: parseLever },
  ASHBY: { url: ashbyUrl, parse: parseAshby },
};

export interface AtsCompanyStore {
  /** Globally enabled companies the user has not deselected. */
  listEnabled(userId: string | null): Promise<(AtsBoardRef & { id: string })[]>;
  /** `error` null clears a previous failure. */
  recordResult(id: string, error: string | null): Promise<void>;
}

export const prismaAtsStore: AtsCompanyStore = {
  listEnabled: (userId) =>
    prisma.atsCompany.findMany({
      where: { enabled: true, ...(userId ? { userExclusions: { none: { userId } } } : {}) },
      orderBy: [{ provider: 'asc' }, { slug: 'asc' }],
      select: { id: true, provider: true, slug: true, name: true },
    }),
  recordResult: async (id, error) => {
    await prisma.atsCompany.update({ where: { id }, data: { lastError: error } });
  },
};

export interface AtsSourceDeps {
  store?: AtsCompanyStore;
  get?: typeof get;
  delayMs?: number;
}

interface BoardResult {
  kept: AtsPosting[];
  fetched: number;
  failure?: string;
}

/**
 * Public job boards of a curated company list (Greenhouse, Lever, Ashby). None of the
 * providers searches server-side, so every board is fetched whole and filtered here.
 * `query.geoId` holds the location scope.
 */
export class AtsSource implements JobSource {
  readonly name: SourceName = 'ATS';

  readonly pushdown: PushdownSupport = {
    keywords: true,
    location: true,
    postedWithin: true,
    workModes: false,
    seniorities: false,
    employmentTypes: false,
  };

  private readonly store: AtsCompanyStore;
  private readonly httpGet: typeof get;
  private readonly delayMs: number;

  constructor(deps: AtsSourceDeps = {}) {
    this.store = deps.store ?? prismaAtsStore;
    this.httpGet = deps.get ?? get;
    this.delayMs = deps.delayMs ?? BOARD_DELAY_MS;
  }

  async search(query: SearchQuery, options: SearchOptions = {}): Promise<SearchOutcome> {
    const { signal, observer } = options;
    const log = logger.child({ source: this.name, searchQuery: query.name });
    const warnings: string[] = [];

    const companies = await this.store.listEnabled(query.userId);
    if (companies.length === 0) {
      warnings.push('no ATS companies are enabled');
      return { strategy: 'PUBLIC_GUEST', jobs: [], warnings };
    }

    const cutoff =
      query.postedWithinSeconds && query.postedWithinSeconds > 0
        ? Date.now() - query.postedWithinSeconds * 1000
        : null;
    const latamOnly = query.geoId === REMOTE_LATAM_SCOPE;
    const keep = (posting: AtsPosting): boolean =>
      titleMatchesKeywords(posting.title, query.keywords || '') &&
      (!latamOnly || isOpenToLatam(posting.locations, posting.remote)) &&
      !(cutoff !== null && posting.publishedAt && posting.publishedAt.getTime() < cutoff);

    const results: BoardResult[] = new Array(companies.length);
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < companies.length) {
        if (signal?.aborted) throw new Error('aborted');
        const index = next++;
        const company = companies[index] as (typeof companies)[number];
        const result = await this.readBoard(company, keep, signal);
        results[index] = result;
        await this.store
          .recordResult(company.id, result.failure ?? null)
          .catch((error: unknown) => log.warn('could not record board result', { error }));
        if (next < companies.length) await sleep(this.delayMs, signal);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, companies.length) }, worker));

    let fetched = 0;
    const postings: AtsPosting[] = [];
    let failed = 0;
    for (const [index, result] of results.entries()) {
      const company = companies[index] as (typeof companies)[number];
      fetched += result.fetched;
      postings.push(...result.kept);
      if (result.failure) {
        failed++;
        warnings.push(`${company.provider.toLowerCase()}:${company.slug} ${result.failure}`);
      }
    }
    if (failed === companies.length) {
      throw new SourceError(`every ATS board failed (${warnings.join('; ')})`, this.name);
    }

    postings.sort((a, b) => (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0));
    const capped = postings.slice(0, config.maxJobsPerQuery);
    if (postings.length > capped.length) {
      warnings.push(
        `stopped at the ${config.maxJobsPerQuery}-posting cap; more results were available`,
      );
    }

    let jobs: RawJob[];
    try {
      jobs = capped.map((posting) => posting.build());
    } catch (error) {
      throw new SourceError('ATS posting mapping failed', this.name, error);
    }
    if (jobs.length > 0) await observer?.onJobs?.(jobs, 'listing');
    log.info('boards collected', { boards: companies.length, failed, fetched, kept: jobs.length });

    return { strategy: 'PUBLIC_GUEST', jobs, warnings };
  }

  private async readBoard(
    board: AtsBoardRef,
    keep: (posting: AtsPosting) => boolean,
    signal?: AbortSignal,
  ): Promise<BoardResult> {
    const provider = ATS_BOARDS[board.provider];
    let response: Awaited<ReturnType<typeof get>>;
    try {
      response = await this.httpGet(provider.url(board.slug), {
        signal,
        headers: { Accept: 'application/json' },
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      return { kept: [], fetched: 0, failure: 'board request failed' };
    }
    if (response.status === 404) return { kept: [], fetched: 0, failure: 'board not found' };
    if (response.status !== 200) {
      return { kept: [], fetched: 0, failure: `board returned HTTP ${response.status}` };
    }

    let postings: AtsPosting[];
    try {
      postings = provider.parse(response.body, board);
    } catch {
      return { kept: [], fetched: 0, failure: 'board response was malformed' };
    }
    return { kept: postings.filter(keep), fetched: postings.length };
  }
}
