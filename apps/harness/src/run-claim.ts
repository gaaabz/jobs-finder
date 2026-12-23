import { isUniqueViolation, prisma } from '@jobs-finder/database';

/**
 * Oldest-first across users, at most one RUNNING run per user, never a search-paused user's.
 * A user without a settings row is not paused.
 */
export const queuedRunWhere = {
  status: 'QUEUED',
  user: {
    executionRuns: { none: { status: 'RUNNING' } },
    settings: { isNot: { searchPaused: true } },
  },
} as const;

/**
 * Claims a QUEUED run with a conditional update.
 *
 * `updateMany` with `status: 'QUEUED'` in the WHERE clause is atomic: two harness
 * instances polling the same row cannot both win, because the second update matches zero
 * rows. A read followed by a write would let both claim it and scrape twice — the fastest
 * way to get rate limited.
 */
export async function claimQueuedRun(): Promise<string | null> {
  const candidate = await prisma.executionRun.findFirst({
    where: queuedRunWhere,
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  if (!candidate) return null;

  try {
    const claimed = await prisma.executionRun.updateMany({
      where: { id: candidate.id, ...queuedRunWhere },
      data: { status: 'RUNNING', startedAt: new Date() },
    });
    return claimed.count === 1 ? candidate.id : null;
  } catch (error) {
    if (isUniqueViolation(error)) return null;
    throw error;
  }
}
