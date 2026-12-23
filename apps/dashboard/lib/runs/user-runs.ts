import type { Prisma } from '@jobs-finder/database';

export type RunsDb = Pick<Prisma.TransactionClient, 'executionRun'>;
export type SearchPauseDb = Pick<Prisma.TransactionClient, 'executionRun' | 'userSettings'>;

export type StopOutcome = 'not-found' | 'cancelled' | 'cancel-requested' | 'unchanged';

/**
 * A run the caller does not own is indistinguishable from one that does not exist.
 * QUEUED is cancelled on the spot (the same conditional update the harness claims with, so
 * the two cannot both win); RUNNING gets `cancelRequestedAt` for the harness to act on.
 */
export async function stopUserRun(
  db: RunsDb,
  userId: string,
  runId: string,
  now: Date,
): Promise<StopOutcome> {
  const owned = await db.executionRun.findFirst({
    where: { id: runId, userId },
    select: { id: true },
  });
  if (owned === null) return 'not-found';

  const queued = await db.executionRun.updateMany({
    where: { id: runId, userId, status: 'QUEUED' },
    data: { status: 'CANCELLED', cancelRequestedAt: now, finishedAt: now },
  });
  if (queued.count > 0) return 'cancelled';

  const running = await db.executionRun.updateMany({
    where: { id: runId, userId, status: 'RUNNING', cancelRequestedAt: null },
    data: { cancelRequestedAt: now },
  });
  return running.count > 0 ? 'cancel-requested' : 'unchanged';
}

/**
 * Pausing stops the user's searching: no new run is claimed, QUEUED runs are cancelled and the
 * RUNNING one gets a stop request. Resuming only clears the flag. Run inside a transaction.
 */
export async function applySearchPause(
  db: SearchPauseDb,
  userId: string,
  paused: boolean,
  now: Date,
): Promise<void> {
  await db.userSettings.upsert({
    where: { userId },
    create: { userId, searchPaused: paused },
    update: { searchPaused: paused },
  });
  if (!paused) return;

  const inFlight = await db.executionRun.findMany({
    where: { userId, status: { in: ['QUEUED', 'RUNNING'] } },
    select: { id: true },
  });
  for (const run of inFlight) await stopUserRun(db, userId, run.id, now);
}
