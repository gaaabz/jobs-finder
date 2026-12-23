import 'server-only';
import type { PipelineEvent } from '@jobs-finder/database';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/session';
import type { FactoryEvent } from './types';

export const REPLAY_LIMIT = 500;

export function toFactoryEvent(row: PipelineEvent): FactoryEvent {
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    runId: row.runId,
    jobId: row.jobId,
    userId: row.userId,
    postingKey: row.postingKey,
    type: row.type,
    payload: (row.payload ?? null) as never,
  };
}

const chronological = [{ createdAt: 'asc' as const }, { id: 'asc' as const }];

export async function readEventsByIds(ids: string[]): Promise<FactoryEvent[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.pipelineEvent.findMany({
    where: { id: { in: ids } },
    orderBy: chronological,
  });
  return rows.map(toFactoryEvent);
}

export async function readRecentEvents(limit: number): Promise<FactoryEvent[]> {
  const user = await requireUser();
  const rows = await prisma.pipelineEvent.findMany({
    where: { userId: user.id },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  return rows.map(toFactoryEvent);
}

export type ReplayResult = { ok: true; events: FactoryEvent[] } | { ok: false };

/**
 * Events after `afterId`, oldest first. `ok: false` when the cursor is unknown or the gap
 * exceeds REPLAY_LIMIT: a partial replay would leave packages silently stale. With
 * `userId`, only that user's events count towards the gap and the result.
 */
export async function readEventsAfter(afterId: string, userId?: string): Promise<ReplayResult> {
  const cursor = await prisma.pipelineEvent.findUnique({
    where: { id: afterId },
    select: { createdAt: true, id: true },
  });
  if (cursor === null) return { ok: false };

  const rows = await prisma.pipelineEvent.findMany({
    where: {
      ...(userId === undefined ? {} : { userId }),
      OR: [
        { createdAt: { gt: cursor.createdAt } },
        { createdAt: cursor.createdAt, id: { gt: cursor.id } },
      ],
    },
    orderBy: chronological,
    take: REPLAY_LIMIT + 1,
  });
  if (rows.length > REPLAY_LIMIT) return { ok: false };
  return { ok: true, events: rows.map(toFactoryEvent) };
}
