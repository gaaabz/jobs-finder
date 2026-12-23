import { type DataPart, STOPS_AUTO_APPLY } from '../data-reset';
import type { JobStatus, Prisma } from '../generated/client';
import { createLocalClient } from './client';
import { ensureLocalUser, LOCAL_USER } from './local-user';

export class ApplicationSending extends Error {}

export async function assertNothingSending(databaseUrl: string): Promise<void> {
  const client = createLocalClient(databaseUrl);
  try {
    const sending = await client.applicationAttempt.count({ where: { status: 'SUBMITTING' } });
    if (sending > 0) throw new ApplicationSending('An application is being sent');
  } finally {
    await client.$disconnect();
  }
}

export async function resetLocalData(databaseUrl: string): Promise<void> {
  const client = createLocalClient(databaseUrl);
  try {
    const tables = await client.$queryRaw<{ name: string }[]>`
      SELECT quote_ident(tablename) AS name FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    await client.$transaction([
      client.$executeRawUnsafe(`TRUNCATE ${tables.map((table) => table.name).join(', ')}`),
      ensureLocalUser(client),
    ]);
  } finally {
    await client.$disconnect();
  }
}

const JOB_STATUSES: Partial<Record<DataPart, JobStatus[]>> = {
  good: ['PASSED'],
  rejected: ['REJECTED', 'DISMISSED'],
  applied: ['APPLIED'],
  waiting: ['DISCOVERED', 'SCORING_PENDING'],
};

async function deleteJobs(tx: Prisma.TransactionClient, statuses: JobStatus[]): Promise<void> {
  if (statuses.length === 0) return;
  const jobs = `SELECT "jobId" FROM "UserJob" WHERE "status"::text = ANY($1)`;
  for (const table of ['PipelineEvent', 'ScrapeQueue', 'PostingMatch'])
    await tx.$executeRawUnsafe(
      `DELETE FROM "${table}" WHERE "postingKey" IN (
        SELECT "source"::text || ':' || "externalJobId" FROM "JobPosting" WHERE "jobId" IN (${jobs}))`,
      statuses,
    );
  await tx.$executeRawUnsafe(`DELETE FROM "Job" WHERE "id" IN (${jobs})`, statuses);
}

export async function deleteLocalData(
  databaseUrl: string,
  parts: readonly DataPart[],
): Promise<void> {
  const userId = LOCAL_USER.id;
  const client = createLocalClient(databaseUrl);
  try {
    await client.$transaction(async (tx) => {
      await deleteJobs(
        tx,
        parts.flatMap((part) => JOB_STATUSES[part] ?? []),
      );
      if (parts.includes('applied')) await tx.applicationAttempt.deleteMany({ where: { userId } });
      if (parts.some((part) => STOPS_AUTO_APPLY.includes(part)))
        await tx.userSettings.updateMany({ where: { userId }, data: { autoApply: false } });
      if (parts.includes('waiting')) {
        await tx.$executeRaw`DELETE FROM "PostingMatch" WHERE "postingKey" IN (
          SELECT "postingKey" FROM "ScrapeQueue" WHERE "status" <> 'DONE')`;
        await tx.scrapeQueue.deleteMany({ where: { status: { not: 'DONE' } } });
        await tx.pipelineEvent.deleteMany();
        await tx.executionRun.deleteMany();
      }
      if (parts.includes('searches')) await tx.searchQuery.deleteMany({ where: { userId } });
      if (parts.includes('cvs')) {
        await tx.roleCv.deleteMany({ where: { userId } });
        await tx.candidateCV.deleteMany();
        await tx.profileImport.deleteMany({ where: { userId } });
        await tx.userSettings.updateMany({ where: { userId }, data: { scoringCvRole: null } });
      }
      if (parts.includes('answers')) {
        await tx.approvedAnswer.deleteMany({ where: { userId } });
        await tx.applyRecipe.deleteMany({ where: { userId } });
        await tx.userSettings.updateMany({ where: { userId }, data: { answersFile: null } });
      }
    });
  } finally {
    await client.$disconnect();
  }
}
