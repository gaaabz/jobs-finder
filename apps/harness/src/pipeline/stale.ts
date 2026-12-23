import type { Prisma } from '@jobs-finder/database';
import { prisma } from '@jobs-finder/database';
import { logger } from '../lib/logger';

/**
 * Only RUNNING rows are ever reclaimed: a CANCELLED (or any other finished) run is final. A
 * stale run the user had asked to stop is closed as CANCELLED rather than FAILED.
 */
export function staleRunFilters(cutoff: Date): {
  cancelled: Prisma.ExecutionRunWhereInput;
  abandoned: Prisma.ExecutionRunWhereInput;
} {
  const stale = { status: 'RUNNING' as const, startedAt: { lt: cutoff } };
  return {
    cancelled: { ...stale, cancelRequestedAt: { not: null } },
    abandoned: { ...stale, cancelRequestedAt: null },
  };
}

/**
 * Reclaims runs abandoned by a process that died mid-flight.
 *
 * Without this, one crash leaves an ExecutionRun in RUNNING forever. Nothing would ever
 * clear it, and every future run would look like it was competing with a live one.
 */
export async function reclaimStaleRuns(staleRunTimeoutMs: number): Promise<void> {
  const filters = staleRunFilters(new Date(Date.now() - staleRunTimeoutMs));
  const finishedAt = new Date();

  const cancelled = await prisma.executionRun.updateMany({
    where: filters.cancelled,
    data: { status: 'CANCELLED', finishedAt },
  });
  const abandoned = await prisma.executionRun.updateMany({
    where: filters.abandoned,
    data: {
      status: 'FAILED',
      finishedAt,
      error: `Reclaimed: still RUNNING after ${Math.round(staleRunTimeoutMs / 60_000)} minutes. The process that owned it did not finish.`,
    },
  });

  if (cancelled.count + abandoned.count > 0) {
    logger.warn('reclaimed stale runs', { failed: abandoned.count, cancelled: cancelled.count });
  }
}

export const ORPHANED_RUN_ERROR =
  'The harness restarted while this search was running; cards it had queued keep processing.';

type RunUpdater = (args: {
  where: Prisma.ExecutionRunWhereInput;
  data: Prisma.ExecutionRunUpdateManyMutationInput;
}) => Promise<{ count: number }>;

/**
 * Closes every RUNNING run at startup. There is one harness process, so a run still RUNNING
 * when it starts was owned by the process that just died.
 */
export async function closeOrphanedRuns(
  update: RunUpdater = (args) => prisma.executionRun.updateMany(args),
): Promise<{ cancelled: number; failed: number }> {
  const finishedAt = new Date();
  const cancelled = await update({
    where: { status: 'RUNNING', cancelRequestedAt: { not: null } },
    data: { status: 'CANCELLED', finishedAt },
  });
  const failed = await update({
    where: { status: 'RUNNING', cancelRequestedAt: null },
    data: { status: 'FAILED', finishedAt, error: ORPHANED_RUN_ERROR },
  });

  logger.info('closed runs orphaned by a restart', {
    cancelled: cancelled.count,
    failed: failed.count,
  });
  return { cancelled: cancelled.count, failed: failed.count };
}
