import type { ApplicationStatus, Prisma } from '@jobs-finder/database';
import type { AttemptField, GivenAnswers } from '@jobs-finder/database/apply-browser';

const MAX_ANSWER_CHARS = 5_000;

export type ApplyDb = Pick<Prisma.TransactionClient, 'applicationAttempt' | 'userJob'>;

const RESTARTABLE: ApplicationStatus[] = [
  'NEEDS_LINK',
  'NEEDS_REVIEW',
  'UNCERTAIN',
  'FAILED',
  'CANCELLED',
];
const STOPPABLE: ApplicationStatus[] = [
  'QUEUED',
  'FILLING',
  'NEEDS_LINK',
  'NEEDS_REVIEW',
  'APPROVED',
  'FAILED',
];

export async function queueApplication(
  db: ApplyDb,
  userId: string,
  jobId: string,
): Promise<string | null> {
  const job = await db.userJob.findFirst({
    where: { userId, jobId, deletedAt: null },
    select: { status: true },
  });
  if (!job) return 'This job is no longer in your list.';
  if (job.status === 'APPLIED') return 'You already applied to this job.';
  const existing = await db.applicationAttempt.findUnique({
    where: { userId_jobId: { userId, jobId } },
    select: { id: true },
  });
  if (!existing) {
    await db.applicationAttempt.create({ data: { userId, jobId } });
    return null;
  }
  await db.applicationAttempt.updateMany({
    where: { id: existing.id, userId, status: { in: RESTARTABLE } },
    data: { status: 'QUEUED', automatic: false, browserOpen: false, message: null },
  });
  return null;
}

export async function giveAnswer(
  db: ApplyDb,
  userId: string,
  id: string,
  fieldId: string,
  value: string,
): Promise<string | null> {
  const where = { id, userId, status: 'NEEDS_REVIEW', browserOpen: true } as const;
  const row = await db.applicationAttempt.findFirst({
    where,
    select: { fields: true, answers: true },
  });
  const field = ((row?.fields ?? []) as unknown as AttemptField[]).find(
    (entry) => entry.ask?.id === fieldId,
  );
  if (!row || !field?.ask) return 'The page changed in the meantime. Look at the question again.';
  const answer = value.trim();
  if (!answer) return 'Write an answer first.';
  if (answer.length > MAX_ANSWER_CHARS) return 'That answer is too long.';
  const { kind, options } = field.ask;
  const chosen = kind === 'choices' ? answer.split('\n') : [answer];
  if (options.length > 0 && !chosen.every((entry) => options.includes(entry)))
    return 'Choose one of the options.';
  const answers: GivenAnswers = {
    ...(row.answers as unknown as GivenAnswers),
    [fieldId]: { question: field.label, value: answer, at: Date.now() },
  };
  const { count } = await db.applicationAttempt.updateMany({
    where,
    data: { answers: answers as unknown as Prisma.InputJsonValue },
  });
  return count === 1 ? null : 'The page changed in the meantime. Look at the question again.';
}

export async function moveApplication(
  db: ApplyDb,
  userId: string,
  id: string,
  to: 'APPROVED' | 'CANCELLED',
): Promise<boolean> {
  const { count } = await db.applicationAttempt.updateMany({
    where:
      to === 'APPROVED'
        ? { id, userId, status: 'NEEDS_REVIEW', browserOpen: true }
        : { id, userId, status: { in: STOPPABLE } },
    data: { status: to, ...(to === 'CANCELLED' ? { browserOpen: false, message: null } : {}) },
  });
  return count === 1;
}
