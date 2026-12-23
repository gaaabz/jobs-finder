import type { PipelineEventType, Prisma, SourceName } from '@jobs-finder/database';
import { prisma } from '@jobs-finder/database';
import { logger } from '../lib/logger';

/**
 * Per-posting pipeline events: the feed the dashboard's live view animates.
 *
 * Best-effort by contract: a failed write is logged and dropped, never thrown, so the
 * event log can never cost a run the postings or verdicts it exists to show.
 */

export interface PipelineEventInput {
  type: PipelineEventType;
  postingKey: string;
  jobId?: string | null;
  /** Owner of the event. Unset on shared per-posting steps, which go to every matched user. */
  userId?: string | null;
  payload?: Prisma.InputJsonValue;
}

export type PipelineEventWriter = (
  runId: string | null,
  events: PipelineEventInput[],
) => Promise<void>;

/** Users whose searches found each posting, for events that belong to the posting itself. */
async function matchedUsers(keys: string[]): Promise<Map<string, string[]>> {
  const matches = await prisma.postingMatch.findMany({
    where: { postingKey: { in: keys } },
    select: { postingKey: true, userId: true },
  });
  const byKey = new Map<string, string[]>();
  for (const match of matches) {
    byKey.set(match.postingKey, [...(byKey.get(match.postingKey) ?? []), match.userId]);
  }
  return byKey;
}

/**
 * One row per event and owning user. Only the run's own user keeps the `runId`: the others
 * share the posting's steps but never ran it, and /runs must not show them a foreign run.
 */
export function buildEventRows(
  runId: string | null,
  runUserId: string | null,
  events: PipelineEventInput[],
  matchedByKey: Map<string, string[]>,
) {
  return events.flatMap((event) =>
    (event.userId ? [event.userId] : (matchedByKey.get(event.postingKey) ?? [])).map((userId) => ({
      runId: userId === runUserId ? runId : null,
      userId,
      jobId: event.jobId ?? null,
      postingKey: event.postingKey,
      type: event.type,
      payload: event.payload,
    })),
  );
}

const prismaWriter: PipelineEventWriter = async (runId, events) => {
  const shared = [...new Set(events.filter((e) => !e.userId).map((e) => e.postingKey))];
  const users = shared.length > 0 ? await matchedUsers(shared) : new Map<string, string[]>();
  const run = runId
    ? await prisma.executionRun.findUnique({ where: { id: runId }, select: { userId: true } })
    : null;

  const rows = buildEventRows(runId, run?.userId ?? null, events, users);
  if (rows.length > 0) await prisma.pipelineEvent.createMany({ data: rows });
};

export class PipelineEvents {
  constructor(
    private readonly runId: string | null,
    private readonly write: PipelineEventWriter = prismaWriter,
    private readonly userId: string | null = null,
  ) {}

  async emit(...events: PipelineEventInput[]): Promise<void> {
    if (events.length === 0) return;
    try {
      await this.write(
        this.runId,
        this.userId ? events.map((event) => ({ userId: this.userId, ...event })) : events,
      );
    } catch (error) {
      logger.warn('failed to record pipeline events', {
        runId: this.runId,
        types: events.map((event) => event.type),
        error,
      });
    }
  }
}

/** Discards everything; the default where no run is being observed. */
export const noEvents = new PipelineEvents(null, async () => undefined);

export function postingKey(source: SourceName, externalJobId: string): string {
  return `${source}:${externalJobId}`;
}

/**
 * The posting key of each job's primary posting, for events emitted after a posting became
 * a Job. A job with no primary posting falls back to `job:<id>` so its events still correlate.
 */
export async function postingKeysFor(jobIds: string[]): Promise<Map<string, string>> {
  const keys = new Map<string, string>();
  if (jobIds.length === 0) return keys;
  try {
    const postings = await prisma.jobPosting.findMany({
      where: { jobId: { in: jobIds }, isPrimary: true },
      select: { jobId: true, source: true, externalJobId: true },
    });
    for (const posting of postings) {
      keys.set(posting.jobId, postingKey(posting.source, posting.externalJobId));
    }
  } catch (error) {
    logger.warn('failed to resolve posting keys for pipeline events', { error });
  }
  for (const jobId of jobIds) {
    if (!keys.has(jobId)) keys.set(jobId, `job:${jobId}`);
  }
  return keys;
}
