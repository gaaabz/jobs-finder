import { type PrismaClient, prisma } from '@jobs-finder/database';
import { NEW_JOBS, type NewJobsNotice } from '@jobs-finder/database/background';
import { sleep } from './lib/http';
import { logger } from './lib/logger';
import { claimableUserJob, scoringView } from './pipeline/scoring-worker';

const CHECK_MS = 20_000;

export type NewJobsDb = Pick<
  PrismaClient,
  'userSettings' | 'userJob' | 'executionRun' | 'scrapeQueue'
>;

export async function isStillWorking(
  db: NewJobsDb,
  scoring: Pick<typeof scoringView, 'isAccepting' | 'isWorking'>,
  now: Date,
): Promise<boolean> {
  if (scoring.isWorking()) return true;
  const running = { status: { in: ['QUEUED' as const, 'RUNNING' as const] } };
  if ((await db.executionRun.count({ where: running })) > 0) return true;
  const cards = { status: { in: ['PENDING' as const, 'IN_PROGRESS' as const] } };
  const paused = (await db.userSettings.count({ where: { searchPaused: true } })) > 0;
  if (!paused && (await db.scrapeQueue.count({ where: cards })) > 0) return true;
  return scoring.isAccepting() && (await db.userJob.count({ where: claimableUserJob(now) })) > 0;
}

export async function findNewJobs(db: NewJobsDb, since: Date): Promise<NewJobsNotice | null> {
  const muted = await db.userSettings.count({ where: { notifyNewJobs: false } });
  if (muted > 0) return null;
  const where = {
    status: 'PASSED' as const,
    deletedAt: null,
    viewedAt: null,
    job: { closedAt: null },
    currentScore: { createdAt: { gt: since } },
  };
  const best = await db.userJob.findFirst({
    where,
    orderBy: { score: 'desc' },
    select: { score: true, job: { select: { title: true, company: true } } },
  });
  if (!best) return null;
  return {
    type: NEW_JOBS,
    count: await db.userJob.count({ where }),
    best: `${best.job.title}, ${best.job.company} (${best.score}%)`,
  };
}

export async function runNewJobsNotice(signal: AbortSignal): Promise<void> {
  if (!process.send) return;
  let since = new Date();
  while (!signal.aborted) {
    try {
      await sleep(CHECK_MS, signal);
    } catch {
      return;
    }
    try {
      const now = new Date();
      if (await isStillWorking(prisma, scoringView, now)) continue;
      const notice = await findNewJobs(prisma, since);
      since = now;
      if (notice) process.send(notice);
    } catch (error) {
      logger.warn('could not check for new good jobs', { error });
    }
  }
}
