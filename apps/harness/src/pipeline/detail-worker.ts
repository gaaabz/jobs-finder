import type { SearchQuery, SourceName } from '@jobs-finder/database';
import { prisma } from '@jobs-finder/database';
import { config } from '../config';
import { sleep } from '../lib/http';
import { type Logger, logger } from '../lib/logger';
import { SOURCES } from '../sources/registry';
import type { JobSource } from '../sources/types';
import { PipelineEvents } from './events';
import { fromQueueCard, type Matcher, settlePosting } from './ingest';
import type { NormalizedJob } from './normalize';
import { type PersistResult, persistJob } from './persist';
import { prismaScrapeQueue, type QueueRow, type ScrapeQueueStore } from './scrape-queue';

/** Far above a detail fetch with http.ts's own retries, so a live worker never loses its row. */
export const DETAIL_LEASE_MS = 2 * 60_000;
export const DETAIL_MAX_ATTEMPTS = 3;
const DETAIL_IDLE_MS = 5_000;

/** 30 s, 60 s, ... after each failed attempt. */
export function detailRetryDelayMs(attempts: number): number {
  return 30_000 * 2 ** Math.max(0, attempts - 1);
}

export interface DetailWorkerDeps {
  store: ScrapeQueueStore;
  sourceFor(name: SourceName): JobSource | undefined;
  loadQuery(id: string): Promise<SearchQuery | null>;
  matchersFor(postingKey: string): Promise<Matcher[]>;
  markFiltered(postingKey: string, userId: string, reason: string): Promise<void>;
  linkUserJobs(jobId: string, userIds: string[]): Promise<void>;
  persist(
    job: NormalizedJob,
    source: SourceName,
    searchQueryId: string | null,
  ): Promise<PersistResult>;
  eventsFor(runId: string | null): PipelineEvents;
  /** Politeness pause after a real detail request. */
  pace(signal?: AbortSignal): Promise<void>;
  now?: () => Date;
  log?: Logger;
}

const QUERY_CACHE_MS = 60_000;

/** Consecutive rows mostly share one SearchQuery; a short cache saves a round trip per card. */
function cachedQueryLoader(
  load: (id: string) => Promise<SearchQuery | null>,
): (id: string) => Promise<SearchQuery | null> {
  const cache = new Map<string, { query: SearchQuery | null; at: number }>();
  return async (id) => {
    const hit = cache.get(id);
    if (hit && Date.now() - hit.at < QUERY_CACHE_MS) return hit.query;
    const query = await load(id);
    cache.set(id, { query, at: Date.now() });
    return query;
  };
}

export const prismaDetailDeps: DetailWorkerDeps = {
  store: prismaScrapeQueue,
  sourceFor: (name) => SOURCES.find((source) => source.name === name),
  loadQuery: cachedQueryLoader((id) => prisma.searchQuery.findUnique({ where: { id } })),
  matchersFor: async (postingKey) => {
    const matches = await prisma.postingMatch.findMany({
      where: { postingKey },
      select: {
        userId: true,
        searchQueryId: true,
        user: {
          select: {
            candidateProfiles: { where: { isActive: true }, select: { excludedCompanies: true } },
          },
        },
      },
    });
    return matches.map(({ user, ...match }) => ({
      ...match,
      excludedCompanies: user.candidateProfiles.flatMap((profile) => profile.excludedCompanies),
    }));
  },
  markFiltered: async (postingKey, userId, filteredReason) => {
    await prisma.postingMatch.updateMany({
      where: { postingKey, userId },
      data: { filteredReason },
    });
  },
  linkUserJobs: async (jobId, userIds) => {
    await prisma.userJob.createMany({
      data: userIds.map((userId) => ({ userId, jobId })),
      skipDuplicates: true,
    });
  },
  persist: persistJob,
  eventsFor: (runId) => new PipelineEvents(runId),
  pace: (signal) => sleep(config.requestDelayMs, signal),
};

/**
 * Claims one queued card, completes it and settles it (persisted or filtered). Resolves
 * whether a row was claimed, so the loop knows to go straight on or idle.
 */
export async function processNextCard(
  deps: DetailWorkerDeps,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return false;
  const row = await deps.store.claim(DETAIL_LEASE_MS);
  if (!row) return false;

  try {
    await processRow(row, deps, signal);
  } catch (error) {
    if (signal?.aborted) {
      await deps.store.release(row.id);
      return true;
    }
    await recordFailure(row, error, deps);
  }
  return true;
}

async function processRow(row: QueueRow, deps: DetailWorkerDeps, signal?: AbortSignal) {
  const source = deps.sourceFor(row.source);
  if (!source) throw new Error(`source ${row.source} is not registered in this harness`);

  const events = deps.eventsFor(row.runId);
  const { phase, job: card } = fromQueueCard(row.card);
  let job = card;
  // The politeness pause runs while the posting is persisted, and still ends before the next claim.
  let pacing: Promise<void> = Promise.resolve();

  try {
    if (phase === 'card-only' && source.fetchDetail) {
      await events.emit({ type: 'DETAIL_FETCHING', postingKey: row.postingKey });
      try {
        job = await source.fetchDetail(card, signal);
      } finally {
        pacing = deps.pace(signal).catch(() => undefined);
      }
      await events.emit({ type: 'DETAIL_FETCHED', postingKey: row.postingKey });
    }
    if (signal?.aborted) throw new Error('aborted');

    const outcome = await settlePosting(job, source, {
      persist: (normalized, searchQueryId) => deps.persist(normalized, source.name, searchQueryId),
      matchers: () => deps.matchersFor(row.postingKey),
      loadQuery: deps.loadQuery,
      markFiltered: (userId, reason) => deps.markFiltered(row.postingKey, userId, reason),
      linkUsers: deps.linkUserJobs,
      events,
    });

    if (outcome.status === 'failed') throw new Error('persisting the posting failed');
    await deps.store.complete(
      row.id,
      outcome.status === 'persisted'
        ? { status: 'DONE', jobId: outcome.jobId }
        : { status: 'FILTERED' },
    );
  } finally {
    await pacing;
  }
}

async function recordFailure(row: QueueRow, error: unknown, deps: DetailWorkerDeps) {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const attempts = row.attempts + 1;
  const log = deps.log ?? logger;

  if (attempts >= DETAIL_MAX_ATTEMPTS) {
    log.warn('queued card failed for good', { postingKey: row.postingKey, attempts, error });
    await deps.store.fail(row.id, message, attempts);
    await deps
      .eventsFor(row.runId)
      .emit({ type: 'FILTERED_OUT', postingKey: row.postingKey, payload: { reason: 'failed' } });
    return;
  }

  const now = deps.now?.() ?? new Date();
  const retryAt = new Date(now.getTime() + detailRetryDelayMs(attempts));
  log.warn('queued card failed, will retry', { postingKey: row.postingKey, attempts, error });
  await deps.store.retry(row.id, message, attempts, retryAt);
}

/** Drains the queue until the signal aborts, idling while it is empty. */
export async function runDetailWorker(
  deps: DetailWorkerDeps,
  signal: AbortSignal,
  idleMs = DETAIL_IDLE_MS,
): Promise<void> {
  const log = deps.log ?? logger.child({ worker: 'detail' });
  while (!signal.aborted) {
    let worked = false;
    try {
      worked = await processNextCard(deps, signal);
    } catch (error) {
      log.error('detail worker cycle failed, continuing', { error });
    }
    if (worked || signal.aborted) continue;
    try {
      await sleep(idleMs, signal);
    } catch {
      return;
    }
  }
}
