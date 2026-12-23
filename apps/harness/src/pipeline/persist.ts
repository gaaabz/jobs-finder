import type { SourceName } from '@jobs-finder/database';
import { prisma } from '@jobs-finder/database';
import { logger } from '../lib/logger';
import { matchExisting } from './dedupe';
import type { NormalizedJob } from './normalize';

/**
 * Writes normalized postings into Job and JobPosting.
 *
 * Sources return data; this is the only place that persists it. Each posting is written
 * in its own transaction: one malformed row out of three hundred should cost that row,
 * not the whole run.
 */

export interface PersistOutcome {
  created: number;
  /** Matched an existing Job — a new JobPosting on it, or a posting we already had. */
  duplicates: number;
  flagged: number;
  failed: number;
}

export type PersistResult =
  | { result: 'created' | 'flagged' | 'duplicate'; jobId: string }
  | { result: 'failed' };

export function tallyPersistResult(outcome: PersistOutcome, persisted: PersistResult): void {
  if (persisted.result === 'duplicate') outcome.duplicates += 1;
  else if (persisted.result === 'failed') outcome.failed += 1;
  else {
    outcome.created += 1;
    if (persisted.result === 'flagged') outcome.flagged += 1;
  }
}

/** Writes one posting in its own transaction; a failure is logged and reported, never thrown. */
export async function persistJob(
  job: NormalizedJob,
  source: SourceName,
  searchQueryId: string | null,
): Promise<PersistResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      const match = await matchExisting(tx, job, source);

      if (match.jobId) {
        // Known opportunity. Refresh lastSeenAt so a listing that stops appearing
        // becomes visible later, and attach this posting if the source is new to it.
        await tx.job.update({
          where: { id: match.jobId },
          data: { lastSeenAt: new Date() },
        });

        // Positive evidence beats a stale liveness verdict, but never the reverse: a
        // source re-confirming "closed" is not news, and a source saying nothing about
        // liveness this time is not evidence the posting reopened (closedAt is sticky —
        // see its schema.prisma doc comment). The `closedAt: null` guard is what makes
        // this update a no-op once the job is already known closed.
        if (job.closed) {
          const closedNow = new Date();
          await tx.job.updateMany({
            where: { id: match.jobId, closedAt: null },
            data: { closedAt: closedNow, livenessCheckedAt: closedNow },
          });
        }

        const alreadyKnown = await tx.jobPosting.findUnique({
          where: { source_externalJobId: { source, externalJobId: job.externalJobId } },
          select: { id: true },
        });

        if (!alreadyKnown) {
          await tx.jobPosting.create({
            data: buildPostingData(job, source, match.jobId, searchQueryId, false),
          });
        }

        return { result: 'duplicate' as const, jobId: match.jobId };
      }

      // New opportunity. The Job and its first posting are created together: a Job with
      // no posting has no URL to apply to and no id to deduplicate on later.
      const discoveredNow = new Date();
      const created = await tx.job.create({
        data: {
          title: job.title,
          company: job.company,
          description: job.description,
          location: job.location,
          workMode: job.workMode,
          seniority: job.seniority,
          employmentType: job.employmentType,
          salaryMin: job.salaryMin,
          salaryMax: job.salaryMax,
          salaryCurrency: job.salaryCurrency,
          lastSeenAt: discoveredNow,
          // A job ingested already closed still needs to exist — it may be a real
          // opportunity a duplicate posting from another source re-opens later — it just
          // never enters scoring or the queue (see score.ts and dashboard/lib/jobs/tabs.ts).
          closedAt: job.closed ? discoveredNow : null,
          livenessCheckedAt: job.closed ? discoveredNow : null,
          potentialDuplicateOfId: match.potentialDuplicateOfId,
        },
      });

      await tx.jobPosting.create({
        data: buildPostingData(job, source, created.id, searchQueryId, true),
      });

      return {
        result: match.potentialDuplicateOfId ? ('flagged' as const) : ('created' as const),
        jobId: created.id,
      };
    });
  } catch (error) {
    logger.error('failed to persist a posting', {
      source,
      externalJobId: job.externalJobId,
      error,
    });
    return { result: 'failed' };
  }
}

export function buildPostingData(
  job: NormalizedJob,
  source: SourceName,
  jobId: string,
  searchQueryId: string | null,
  isPrimary: boolean,
) {
  return {
    jobId,
    source,
    externalJobId: job.externalJobId,
    sourceUrl: job.sourceUrl,
    // Stored exactly as the provider gave it, not normalized: this column is also the
    // display href (dashboard applicationLink()), and normalizeUrl() lowercases, which
    // 404s a case-sensitive ATS slug on every click. The APPLICATION_URL match strategy
    // in dedupe.ts compares case-insensitively instead, so this column can serve both jobs.
    applicationUrl: job.applicationUrl,
    publishedAt: job.publishedAt,
    isPrimary,
    searchQueryId,
    rawData: job.raw as object,
  };
}
