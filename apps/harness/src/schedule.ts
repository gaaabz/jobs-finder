import { type ExecutionRun, isUniqueViolation, type PrismaClient } from '@jobs-finder/database';
import { dueSlot } from '@jobs-finder/database/schedule';
import { logger } from './lib/logger';

const LATE_MS = 10 * 60_000;

export type ScheduleDb = Pick<
  PrismaClient,
  'searchSchedule' | 'executionRun' | 'searchQuery' | '$transaction'
>;

type RunTimes = Pick<ExecutionRun, 'createdAt' | 'finishedAt'>;

function isLate(slot: Date, runs: RunTimes[], now: Date): boolean {
  let limit = slot.getTime() + LATE_MS;
  for (const { createdAt, finishedAt } of runs) {
    if (finishedAt && createdAt.getTime() <= limit)
      limit = Math.max(limit, finishedAt.getTime() + LATE_MS);
  }
  return now.getTime() > limit;
}

export async function queueScheduledRuns(db: ScheduleDb, now: Date): Promise<number> {
  const schedules = await db.searchSchedule.findMany({
    where: { enabled: true },
    orderBy: { source: { sort: 'asc', nulls: 'first' } },
    include: {
      user: { select: { settings: { select: { searchPaused: true, enabledSources: true } } } },
    },
  });

  let queued = 0;
  for (const { id, userId, source, user, ...schedule } of schedules) {
    const slot = dueSlot(schedule, now);
    if (!slot) continue;

    const runs = await db.executionRun.findMany({
      where: {
        userId,
        OR: [{ status: { in: ['QUEUED', 'RUNNING'] } }, { finishedAt: { gte: slot } }],
      },
      orderBy: { createdAt: 'asc' },
      select: { status: true, source: true, createdAt: true, finishedAt: true },
    });
    const searched = runs.some(
      (run) => run.status !== 'FAILED' && (run.source === null || run.source === source),
    );
    const busy = runs.some((run) => run.status === 'QUEUED' || run.status === 'RUNNING');
    if (busy && !searched) continue;

    const paused = user.settings?.searchPaused ?? false;
    const late = !schedule.catchUp && isLate(slot, runs, now);
    const enabledSources = user.settings?.enabledSources;
    const search =
      !searched &&
      !paused &&
      !late &&
      (await db.searchQuery.count({
        where: {
          userId,
          enabled: true,
          AND: [
            ...(source ? [{ source }] : []),
            ...(enabledSources ? [{ source: { in: enabledSources } }] : []),
          ],
        },
      })) > 0;

    try {
      await db.$transaction(async (tx) => {
        await tx.searchSchedule.updateMany({ where: { id }, data: { since: now } });
        if (search)
          await tx.executionRun.create({
            data: { userId, trigger: 'SCHEDULED', status: 'QUEUED', source },
          });
      });
    } catch (error) {
      if (isUniqueViolation(error)) continue;
      throw error;
    }
    if (search) queued += 1;
    logger.info(search ? 'queued the scheduled search' : 'skipped the scheduled search', {
      slot: slot.toISOString(),
      source,
      searched,
      paused,
      late,
    });
  }
  return queued;
}
