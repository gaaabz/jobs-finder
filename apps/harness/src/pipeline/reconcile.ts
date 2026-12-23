import type { EmploymentType, SearchQuery, Seniority, SourceName } from '@jobs-finder/database';
import { prisma } from '@jobs-finder/database';
import { SOURCES } from '../sources/registry';
import type { JobSource } from '../sources/types';
import { criteriaVerdict } from './normalize';

const BATCH = 100;

/** A wanted match whose posting already has a Job but no UserJob for the matching user. */
export interface OrphanMatch {
  userId: string;
  postingKey: string;
  searchQueryId: string | null;
  source: SourceName;
  jobId: string;
  seniority: Seniority | null;
  employmentType: EmploymentType | null;
}

export interface ReconcileDb {
  findOrphans(limit: number): Promise<OrphanMatch[]>;
  loadQuery(id: string): Promise<SearchQuery | null>;
  createUserJob(userId: string, jobId: string): Promise<void>;
  markFiltered(userId: string, postingKey: string, reason: string): Promise<void>;
}

const prismaReconcileDb: ReconcileDb = {
  findOrphans: (limit) =>
    prisma.$queryRaw<OrphanMatch[]>`
      SELECT pm."userId", pm."postingKey", pm."searchQueryId", jp."source", jp."jobId",
        j."seniority", j."employmentType"
      FROM "PostingMatch" pm
      JOIN "JobPosting" jp ON pm."postingKey" = jp."source"::text || ':' || jp."externalJobId"
      JOIN "Job" j ON j."id" = jp."jobId"
      WHERE pm."filteredReason" IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM "UserJob" uj WHERE uj."userId" = pm."userId" AND uj."jobId" = jp."jobId")
      LIMIT ${limit}`,
  loadQuery: (id) => prisma.searchQuery.findUnique({ where: { id } }),
  createUserJob: async (userId, jobId) => {
    await prisma.userJob.createMany({ data: [{ userId, jobId }], skipDuplicates: true });
  },
  markFiltered: async (userId, postingKey, filteredReason) => {
    await prisma.postingMatch.updateMany({
      where: { userId, postingKey },
      data: { filteredReason },
    });
  },
};

/**
 * Closes the window where a user matched a posting after the detail worker judged it but
 * before its Job existed: that match would never get a UserJob. Judges each orphan like the
 * intake does for an already hydrated Job. Idempotent; resolves how many UserJobs it created.
 */
export async function reconcileMatches(
  db: ReconcileDb = prismaReconcileDb,
  sources: JobSource[] = SOURCES,
  limit = BATCH,
): Promise<number> {
  let created = 0;
  for (const orphan of await db.findOrphans(limit)) {
    const query = orphan.searchQueryId ? await db.loadQuery(orphan.searchQueryId) : null;
    const source = sources.find((candidate) => candidate.name === orphan.source);
    const reason = query && source ? criteriaVerdict(orphan, query, source) : null;
    if (reason) {
      await db.markFiltered(orphan.userId, orphan.postingKey, reason);
      continue;
    }
    await db.createUserJob(orphan.userId, orphan.jobId);
    created += 1;
  }
  return created;
}
