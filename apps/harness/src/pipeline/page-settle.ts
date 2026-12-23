import type { ScrapeQueueStatus } from '@jobs-finder/database';
import { prisma, SYSTEM_SETTINGS_ID } from '@jobs-finder/database';
import { config } from '../config';
import { sleep as abortableSleep } from '../lib/http';
import { logger } from '../lib/logger';
import { SCORABLE_STATUSES } from './score';
import { claimableUserJob, scoringView } from './scoring-worker';

/** What the scoring worker of this process is doing right now. */
export interface ScoringView {
  /** The UserJob was claimed and its call, prefilter or release has not finished. */
  isBusy(userJobId: string): boolean;
  /** A claim is in progress: a row it leases may not be busy yet. */
  isClaiming(): boolean;
  /** The worker would start a new call (not paused, not cooling down). */
  isAccepting(): boolean;
}

export interface PostingState {
  queueStatus: ScrapeQueueStatus;
  /** The run user's UserJob for the posting; null when the posting has none. */
  userJob: { id: string; scorable: boolean; claimable: boolean } | null;
}

const PAGE_POLL_MS = 2_000;

/**
 * True when nothing of the page is left to wait for: every detail is terminal and every
 * UserJob is final, being retried later, or cannot be scored right now.
 */
export function isPageSettled(
  rows: PostingState[],
  view: ScoringView,
  systemScoringPaused: boolean,
): boolean {
  return rows.every((row) => {
    if (row.queueStatus === 'PENDING' || row.queueStatus === 'IN_PROGRESS') return false;
    const userJob = row.userJob;
    if (!userJob?.scorable) return true;
    if (view.isBusy(userJob.id) || view.isClaiming()) return false;
    if (!userJob.claimable) return true;
    return systemScoringPaused || !view.isAccepting();
  });
}

export interface WaitOptions {
  timeoutMs: number;
  pollMs: number;
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Resolves true once `check` passes, false at the timeout; rejects as soon as the signal aborts. */
export async function waitUntilSettled(
  check: () => Promise<boolean>,
  options: WaitOptions,
): Promise<boolean> {
  const { timeoutMs, pollMs, signal, now = Date.now, sleep = abortableSleep } = options;
  const deadline = now() + timeoutMs;
  for (;;) {
    if (signal?.aborted) throw new Error('aborted');
    try {
      if (await check()) return true;
    } catch (error) {
      logger.warn('page settle check failed; polling again', { error });
    }
    const remaining = deadline - now();
    if (remaining <= 0) return false;
    await sleep(Math.min(pollMs, remaining), signal);
  }
}

async function loadPageState(
  postingKeys: string[],
  userId: string,
): Promise<{ rows: PostingState[]; systemScoringPaused: boolean }> {
  const now = new Date();
  const [queueRows, system] = await Promise.all([
    prisma.scrapeQueue.findMany({
      where: { postingKey: { in: postingKeys } },
      select: { status: true, jobId: true },
    }),
    prisma.systemSettings.findUnique({ where: { id: SYSTEM_SETTINGS_ID } }),
  ]);

  const jobIds = queueRows.flatMap((row) =>
    row.status === 'DONE' && row.jobId ? [row.jobId] : [],
  );
  const [userJobs, claimable] =
    jobIds.length === 0
      ? [[], []]
      : await Promise.all([
          prisma.userJob.findMany({
            where: { userId, jobId: { in: jobIds } },
            select: { id: true, jobId: true, status: true, deletedAt: true },
          }),
          prisma.userJob.findMany({
            where: { userId, jobId: { in: jobIds }, ...claimableUserJob(now) },
            select: { id: true },
          }),
        ]);

  const claimableIds = new Set(claimable.map((userJob) => userJob.id));
  const byJob = new Map(userJobs.map((userJob) => [userJob.jobId, userJob]));

  const rows = queueRows.map((row): PostingState => {
    const userJob = row.status === 'DONE' && row.jobId ? byJob.get(row.jobId) : undefined;
    return {
      queueStatus: row.status,
      userJob: userJob
        ? {
            id: userJob.id,
            scorable: userJob.deletedAt === null && SCORABLE_STATUSES.includes(userJob.status),
            claimable: claimableIds.has(userJob.id),
          }
        : null,
    };
  });
  return { rows, systemScoringPaused: system?.scoringPaused ?? false };
}

/**
 * The production `settle` of a run: waits until every posting of the page is settled for
 * `userId`, or the timeout passes. Resolves false on timeout; rejects when the run is cancelled.
 */
export function createPageSettler(userId: string, options: Partial<WaitOptions> = {}) {
  return (postingKeys: string[], signal?: AbortSignal): Promise<boolean> =>
    waitUntilSettled(
      async () => {
        const { rows, systemScoringPaused } = await loadPageState(postingKeys, userId);
        return isPageSettled(rows, scoringView, systemScoringPaused);
      },
      {
        timeoutMs: config.pageSettleTimeoutMs,
        pollMs: PAGE_POLL_MS,
        signal,
        ...options,
      },
    );
}

/** No scoring worker in this process (run-once) means nothing would ever score the page: no barrier. */
export function pageSettlerFor(userId: string, scoringRegistered: boolean) {
  return scoringRegistered ? createPageSettler(userId) : undefined;
}
