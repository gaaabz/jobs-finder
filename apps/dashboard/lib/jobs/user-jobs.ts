import type {
  DismissReason,
  JobStatus,
  PipelineEventType,
  Prisma,
  PrismaClient,
} from '@jobs-finder/database';

type Tx = Pick<Prisma.TransactionClient, 'userJob' | 'jobPosting' | 'pipelineEvent'>;

export type JobsDb = Tx & Pick<PrismaClient, '$transaction'>;

export const BURNABLE: JobStatus[] = ['REJECTED', 'DISMISSED'];

const target = (userId: string, jobId: string) => ({ userId_jobId: { userId, jobId } });

export function markViewed(db: Tx, userId: string, jobId: string, now: Date) {
  return db.userJob.updateMany({
    where: { userId, jobId, deletedAt: null, viewedAt: null },
    data: { viewedAt: now },
  });
}

async function readStatus(db: Tx, userId: string, jobId: string): Promise<JobStatus> {
  const row = await db.userJob.findFirst({
    where: { userId, jobId, deletedAt: null },
    select: { status: true },
  });
  if (row === null) throw new Error('job not found');
  return row.status;
}

/** Returns the status the job had before the change, or null when it was already there. */
async function moveTo(
  db: JobsDb,
  userId: string,
  jobId: string,
  status: 'APPLIED' | 'DISMISSED',
  now: Date,
): Promise<JobStatus | null> {
  return db.$transaction(async (tx) => {
    const from = await readStatus(tx, userId, jobId);
    if (from === status) return null;
    await tx.userJob.update({
      where: target(userId, jobId),
      data: status === 'APPLIED' ? { status, appliedAt: now } : { status, dismissedAt: now },
    });
    // A job cannot be acted on unopened, so the timestamp is backfilled rather than left
    // null and contradicting the status.
    await markViewed(tx, userId, jobId, now);
    return from;
  });
}

export const markApplied = (db: JobsDb, userId: string, jobId: string, now: Date) =>
  moveTo(db, userId, jobId, 'APPLIED', now);

export const markDismissed = (db: JobsDb, userId: string, jobId: string, now: Date) =>
  moveTo(db, userId, jobId, 'DISMISSED', now);

const dismissed = (userId: string, jobId: string) => ({
  userId,
  jobId,
  status: 'DISMISSED' as const,
  deletedAt: null,
});

export async function restoreDismissed(
  db: JobsDb,
  userId: string,
  jobId: string,
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const { count } = await tx.userJob.updateMany({
      where: dismissed(userId, jobId),
      data: { status: 'PASSED', dismissedAt: null, dismissReason: null },
    });
    if (count === 0) return false;
    await recordEvent(tx, userId, jobId, 'RESTORED', 'DISMISSED');
    return true;
  });
}

export async function saveDismissReason(
  db: Tx,
  userId: string,
  jobId: string,
  dismissReason: DismissReason,
): Promise<boolean> {
  const { count } = await db.userJob.updateMany({
    where: dismissed(userId, jobId),
    data: { dismissReason },
  });
  return count > 0;
}

async function primaryPostingKeys(db: Tx, jobIds: string[]): Promise<Map<string, string>> {
  const postings = await db.jobPosting.findMany({
    where: { jobId: { in: jobIds }, isPrimary: true },
    select: { jobId: true, source: true, externalJobId: true },
  });
  return new Map(postings.map((p) => [p.jobId, `${p.source}:${p.externalJobId}`]));
}

export async function recordEvent(
  db: Tx,
  userId: string,
  jobId: string,
  type: Extract<PipelineEventType, 'APPLIED' | 'DISMISSED' | 'RESCUED' | 'RESTORED'>,
  from: JobStatus,
): Promise<void> {
  const keys = await primaryPostingKeys(db, [jobId]);
  await db.pipelineEvent.create({
    data: { userId, jobId, type, postingKey: keys.get(jobId) ?? `job:${jobId}`, payload: { from } },
  });
}

/** Soft-deletes the caller's UserJob only; the shared Job and other users' rows stay. */
export async function burnOne(db: JobsDb, userId: string, jobId: string): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const row = await tx.userJob.findFirst({
      where: { userId, jobId, deletedAt: null, status: { in: BURNABLE } },
      select: { status: true },
    });
    if (!row) return false;
    await tx.userJob.update({ where: target(userId, jobId), data: { deletedAt: new Date() } });
    const keys = await primaryPostingKeys(tx, [jobId]);
    await tx.pipelineEvent.create({
      data: {
        userId,
        jobId,
        type: 'BURNED',
        postingKey: keys.get(jobId) ?? `job:${jobId}`,
        payload: { from: row.status },
      },
    });
    return true;
  });
}

export async function burnAllRejected(db: JobsDb, userId: string): Promise<string[]> {
  return db.$transaction(async (tx) => {
    const rows = await tx.userJob.findMany({
      where: { userId, status: 'REJECTED', deletedAt: null },
      select: { jobId: true },
    });
    const jobIds = rows.map((row) => row.jobId);
    if (jobIds.length === 0) return jobIds;
    await tx.userJob.updateMany({
      where: { userId, jobId: { in: jobIds }, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    const keys = await primaryPostingKeys(tx, jobIds);
    await tx.pipelineEvent.createMany({
      data: jobIds.map((id) => ({
        userId,
        jobId: id,
        type: 'BURNED' as const,
        postingKey: keys.get(id) ?? `job:${id}`,
        payload: { from: 'REJECTED' as const },
      })),
    });
    return jobIds;
  });
}
