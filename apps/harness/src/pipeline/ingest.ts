import type { Prisma, SearchQuery, SourceName, SourceStrategy } from '@jobs-finder/database';
import { logger } from '../lib/logger';
import type { JobPhase, JobSource, RawJob } from '../sources/types';
import type { PipelineEvents } from './events';
import { postingKey } from './events';
import { isExcludedCompany } from './excluded-company';
import { criteriaVerdict, type NormalizedJob, normalize } from './normalize';
import type { PersistResult } from './persist';

/** What a ScrapeQueue row stores: the posting as listed, and whether it still needs its detail. */
export interface QueueCard {
  phase: JobPhase;
  job: Prisma.InputJsonValue;
}

export interface QueueEntry {
  postingKey: string;
  source: SourceName;
  externalJobId: string;
  searchQueryId: string;
  card: QueueCard;
}

/** The reason the searching user's query rejects an already hydrated posting, or null. */
export type CriteriaCheck = (
  job: Pick<NormalizedJob, 'seniority' | 'employmentType'>,
) => string | null;

export interface DiscoverDeps {
  /** Queues the batch and resolves the posting keys actually created; known postings are skipped. */
  enqueue(entries: QueueEntry[], criteria?: CriteriaCheck): Promise<Set<string>>;
  events: PipelineEvents;
  excludedCompanies?: string[];
  /**
   * Resolves true once the page's postings are settled for the run's user, false when it gave
   * up waiting; rejects when the run is cancelled. Only sources that opt in are waited for.
   */
  settle?(postingKeys: string[], signal?: AbortSignal): Promise<boolean>;
}

/** Updated as cards are listed, so a caller still sees the counts if the search throws. */
export interface DiscoverProgress {
  seen: number;
  enqueued: number;
  /** Raised by the pipeline itself; kept here so they outlive a search that throws. */
  warnings: string[];
}

export function emptyDiscoverProgress(): DiscoverProgress {
  return { seen: 0, enqueued: 0, warnings: [] };
}

export interface DiscoverOutcome extends DiscoverProgress {
  strategy: SourceStrategy;
  warnings: string[];
}

function unsettledWarning(pages: number): string {
  return `${pages} page${pages === 1 ? '' : 's'} did not settle in time; the search moved on`;
}

export function toQueueCard(job: RawJob, phase: JobPhase): QueueCard {
  return { phase, job: JSON.parse(JSON.stringify(job)) as Prisma.InputJsonValue };
}

export function fromQueueCard(card: unknown): { phase: JobPhase; job: RawJob } {
  const { phase, job } = card as {
    phase: JobPhase;
    job: Omit<RawJob, 'publishedAt'> & { publishedAt?: string };
  };
  const { publishedAt, ...rest } = job;
  return { phase, job: publishedAt ? { ...rest, publishedAt: new Date(publishedAt) } : rest };
}

/**
 * Runs one source search and enqueues every new card the moment it is listed. Nothing is
 * fetched or persisted here: the detail worker drains the queue independently of the run.
 *
 * Only newly queued cards are announced: a repeat run re-sees mostly known postings, and
 * replaying them all would bury the ones that matter.
 */
export async function discoverSource(
  source: JobSource,
  query: SearchQuery,
  deps: DiscoverDeps,
  options: { signal?: AbortSignal; progress?: DiscoverProgress } = {},
): Promise<DiscoverOutcome> {
  const { signal, progress = emptyDiscoverProgress() } = options;
  const handled = new Set<string>();
  let unsettledPages = 0;

  const handle = async (jobs: RawJob[], phase: JobPhase, waitForPage = false): Promise<void> => {
    const fresh = jobs.filter((job) => !handled.has(job.externalJobId));
    if (fresh.length === 0) return;
    for (const job of fresh) handled.add(job.externalJobId);
    const wanted = fresh.filter((job) => !isExcludedCompany(job, deps.excludedCompanies ?? []));
    if (wanted.length < fresh.length) {
      logger.info('dropped postings from excluded companies', {
        source: source.name,
        dropped: fresh.length - wanted.length,
      });
    }
    if (wanted.length === 0) return;
    progress.seen += wanted.length;

    const entries = wanted.map((job) => ({
      postingKey: postingKey(source.name, job.externalJobId),
      source: source.name,
      externalJobId: job.externalJobId,
      searchQueryId: query.id,
      card: toQueueCard(job, phase),
    }));
    const created = await deps.enqueue(entries, (known) => criteriaVerdict(known, query, source));
    const announced = wanted.filter((job) =>
      created.has(postingKey(source.name, job.externalJobId)),
    );
    progress.enqueued += announced.length;

    await deps.events.emit(
      ...announced.map((job) => ({
        type: 'CARD_FOUND' as const,
        postingKey: postingKey(source.name, job.externalJobId),
        payload: {
          title: job.title,
          company: job.company,
          location: job.location ?? null,
          source: source.name,
        },
      })),
    );

    if (waitForPage && deps.settle && announced.length > 0) {
      const keys = announced.map((job) => postingKey(source.name, job.externalJobId));
      if (!(await deps.settle(keys, signal))) {
        unsettledPages += 1;
        progress.warnings = [unsettledWarning(unsettledPages)];
        logger.warn('page did not settle in time; requesting the next one', {
          source: source.name,
          query: query.name,
          postings: keys.length,
        });
      }
    }
  };

  const outcome = await source.search(query, {
    signal,
    observer: {
      onJobs: (jobs, phase) => handle(jobs, phase, source.settlesPagesBeforeNext === true),
    },
  });

  // A source that does not report through `onJobs` still gets every posting queued.
  await handle(outcome.jobs, source.fetchDetail ? 'card-only' : 'listing');

  return {
    ...progress,
    strategy: outcome.strategy,
    warnings: [...outcome.warnings, ...progress.warnings],
  };
}

/** A user whose search found the posting. */
export interface Matcher {
  userId: string;
  searchQueryId: string | null;
  excludedCompanies?: string[];
}

export interface SettleDeps {
  persist(job: NormalizedJob, searchQueryId: string | null): Promise<PersistResult>;
  matchers(): Promise<Matcher[]>;
  loadQuery(id: string): Promise<SearchQuery | null>;
  markFiltered(userId: string, reason: string): Promise<void>;
  linkUsers(jobId: string, userIds: string[]): Promise<void>;
  events: PipelineEvents;
}

export type SettleOutcome =
  | { status: 'persisted'; jobId: string }
  | { status: 'filtered'; reason: string }
  | { status: 'failed' };

/**
 * Normalizes a complete posting and judges it per matched user against that user's query.
 * The Job is persisted when at least one user's criteria pass; only those users get a
 * UserJob, and the others see FILTERED_OUT. Matchers are read again after persisting, so a
 * user who matched meanwhile is judged too. A user without a query has no criteria to apply.
 */
export async function settlePosting(
  raw: RawJob,
  source: JobSource,
  deps: SettleDeps,
): Promise<SettleOutcome> {
  const key = postingKey(source.name, raw.externalJobId);
  const normalized = normalize(raw);
  const announced = new Set<string>();

  const judge = async () => {
    const wanted: Matcher[] = [];
    const rejected: { userId: string; reason: string }[] = [];
    for (const matcher of await deps.matchers()) {
      const query = matcher.searchQueryId ? await deps.loadQuery(matcher.searchQueryId) : null;
      const reason = isExcludedCompany(normalized, matcher.excludedCompanies ?? [])
        ? 'excludedCompany'
        : query
          ? criteriaVerdict(normalized, query, source)
          : null;
      if (reason) rejected.push({ userId: matcher.userId, reason });
      else wanted.push(matcher);
    }
    for (const { userId, reason } of rejected) {
      await deps.markFiltered(userId, reason);
      if (announced.has(userId)) continue;
      announced.add(userId);
      await deps.events.emit({
        type: 'FILTERED_OUT',
        postingKey: key,
        userId,
        payload: { reason },
      });
    }
    return { wanted, rejected };
  };

  const first = await judge();
  if (first.wanted.length === 0) {
    const reason = [...new Set(first.rejected.map((entry) => entry.reason))].join(',');
    return { status: 'filtered', reason: reason || 'unmatched' };
  }

  const result = await deps.persist(normalized, first.wanted[0]?.searchQueryId ?? null);
  if (result.result === 'failed') return { status: 'failed' };

  const { wanted } = await judge();
  await deps.linkUsers(
    result.jobId,
    wanted.map((matcher) => matcher.userId),
  );
  for (const { userId } of wanted) {
    await deps.events.emit({
      type: 'PERSISTED',
      postingKey: key,
      userId,
      jobId: result.jobId,
      payload: {
        isNew: result.result !== 'duplicate',
        potentialDuplicate: result.result === 'flagged',
      },
    });
  }
  return { status: 'persisted', jobId: result.jobId };
}
