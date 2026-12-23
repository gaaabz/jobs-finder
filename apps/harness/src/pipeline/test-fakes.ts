import type { SearchQuery, Seniority, SourceName } from '@jobs-finder/database';
import type { Logger } from '../lib/logger';
import type { JobPhase, JobSource, RawJob, SearchOptions, SearchOutcome } from '../sources/types';
import { type PipelineEventInput, PipelineEvents, type PipelineEventWriter } from './events';
import type { QueueEntry } from './ingest';
import type { QueueResult, QueueRow, ScrapeQueueStore } from './scrape-queue';

/** Shared fakes for the pipeline tests; nothing here touches a database or the network. */

export const silentLog: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLog,
};

export function fakeQuery(overrides: Partial<SearchQuery> = {}): SearchQuery {
  return {
    id: 'query-1',
    name: 'query-1',
    source: 'LINKEDIN',
    keywords: 'engineer',
    geoId: null,
    locationLabel: null,
    postedWithinSeconds: null,
    workModes: [],
    seniorities: [],
    employmentTypes: [],
    extraParams: {},
    enabled: true,
    lastRunAt: null,
    userId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

export function rawCard(externalJobId: string): RawJob {
  return {
    externalJobId,
    sourceUrl: `https://www.linkedin.com/jobs/view/${externalJobId}`,
    title: 'Frontend Engineer',
    company: 'Acme',
    location: 'Remote',
    publishedAt: new Date('2026-09-29T10:00:00Z'),
    raw: {},
  };
}

const PUSHDOWN = {
  keywords: true,
  location: true,
  postedWithin: true,
  workModes: false,
  seniorities: false,
  employmentTypes: false,
};

/**
 * Mirrors LinkedInSource: lists card-only postings, completes them in `fetchDetail`.
 * `beforeCard` runs before each card is reported, e.g. to cancel mid-search.
 */
export class FakeCardSource implements JobSource {
  readonly pushdown = PUSHDOWN;
  readonly fetched: string[] = [];
  detailError: ((externalJobId: string) => Error | null) | null = null;

  constructor(
    private readonly cards: RawJob[],
    private readonly options: {
      name?: SourceName;
      seniority?: Seniority;
      beforeCard?: (index: number) => void;
      detailGate?: (signal?: AbortSignal) => Promise<void>;
    } = {},
  ) {}

  get name(): SourceName {
    return this.options.name ?? 'LINKEDIN';
  }

  async search(_query: SearchQuery, options: SearchOptions = {}): Promise<SearchOutcome> {
    const jobs: RawJob[] = [];
    for (const [index, card] of this.cards.entries()) {
      this.options.beforeCard?.(index);
      if (options.signal?.aborted) throw new Error('aborted');
      jobs.push(card);
      await options.observer?.onJobs?.([card], 'card-only');
    }
    return { strategy: 'PUBLIC_GUEST', jobs, warnings: [] };
  }

  async fetchDetail(card: RawJob, signal?: AbortSignal): Promise<RawJob> {
    this.fetched.push(card.externalJobId);
    await this.options.detailGate?.(signal);
    if (signal?.aborted) throw new Error('aborted');
    const error = this.detailError?.(card.externalJobId);
    if (error) throw error;
    const job: RawJob = { ...card, description: 'Build UIs' };
    if (this.options.seniority) job.seniority = this.options.seniority;
    return job;
  }
}

/** Mirrors SomewhereSource: the listing is the whole posting, there is no detail phase. */
export function listingSource(ids: string[], phase: JobPhase = 'listing'): JobSource {
  return {
    name: 'SOMEWHERE',
    pushdown: PUSHDOWN,
    search: async (_query, options = {}) => {
      const jobs = ids.map((id) => ({ ...rawCard(id), sourceUrl: `https://x/${id}` }));
      await options.observer?.onJobs?.(jobs, phase);
      return { strategy: 'PUBLIC_GUEST', jobs, warnings: [] };
    },
  };
}

export function eventRecorder(runId: string | null = 'run-1') {
  const events: (PipelineEventInput & { runId: string | null })[] = [];
  const writer: PipelineEventWriter = async (id, batch) => {
    for (const event of batch) events.push({ ...event, runId: id });
  };
  return { events, writer, sink: new PipelineEvents(runId, writer) };
}

interface MemoryRow extends QueueRow {
  status: 'PENDING' | 'IN_PROGRESS' | 'DONE' | 'FILTERED' | 'FAILED';
  leaseUntil: number | null;
  lastError: string | null;
  jobId: string | null;
}

/**
 * ScrapeQueue in memory, with the same claim rule as the Prisma store: PENDING past its
 * retry time, or IN_PROGRESS with an expired lease. The claim is synchronous up to its
 * first await, so concurrent callers see each other's leases just like conditional updates.
 */
export function memoryQueue(clock: () => number = () => Date.now()) {
  const rows = new Map<string, MemoryRow>();
  const known = new Set<string>();
  let seq = 0;

  const enqueueOne = (entry: QueueEntry, runId: string | null) => {
    if (known.has(entry.postingKey)) return false;
    for (const row of rows.values()) if (row.postingKey === entry.postingKey) return false;
    seq += 1;
    rows.set(`row-${seq}`, {
      id: `row-${seq}`,
      postingKey: entry.postingKey,
      source: entry.source,
      searchQueryId: entry.searchQueryId,
      runId,
      card: JSON.parse(JSON.stringify(entry.card)),
      attempts: 0,
      status: 'PENDING',
      leaseUntil: null,
      lastError: null,
      jobId: null,
    });
    return true;
  };

  const enqueue = async (entries: QueueEntry[], runId: string | null = 'run-1') =>
    new Set(entries.filter((entry) => enqueueOne(entry, runId)).map((entry) => entry.postingKey));

  const store: ScrapeQueueStore = {
    claim: async (leaseMs) => {
      const now = clock();
      for (const row of rows.values()) {
        const leaseOver = row.leaseUntil === null || row.leaseUntil < now;
        const pending = row.status === 'PENDING' && leaseOver;
        const expired = row.status === 'IN_PROGRESS' && row.leaseUntil !== null && leaseOver;
        if (pending || expired) {
          row.status = 'IN_PROGRESS';
          row.leaseUntil = now + leaseMs;
          return { ...row };
        }
      }
      return null;
    },
    complete: async (id, result: QueueResult) => {
      const row = rows.get(id) as MemoryRow;
      row.status = result.status;
      row.jobId = result.status === 'DONE' ? result.jobId : null;
      row.leaseUntil = null;
    },
    retry: async (id, error, attempts, retryAt) => {
      const row = rows.get(id) as MemoryRow;
      Object.assign(row, {
        status: 'PENDING',
        lastError: error,
        attempts,
        leaseUntil: retryAt.getTime(),
      });
    },
    fail: async (id, error, attempts) => {
      const row = rows.get(id) as MemoryRow;
      Object.assign(row, { status: 'FAILED', lastError: error, attempts, leaseUntil: null });
    },
    release: async (id) => {
      const row = rows.get(id) as MemoryRow;
      if (row.status === 'IN_PROGRESS') Object.assign(row, { status: 'PENDING', leaseUntil: null });
    },
  };

  return { rows, known, enqueue, store };
}
