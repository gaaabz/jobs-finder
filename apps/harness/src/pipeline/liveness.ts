import type { SourceName } from '@jobs-finder/database';
import { prisma } from '@jobs-finder/database';
import { config } from '../config';
import { sleep } from '../lib/http';
import { logger } from '../lib/logger';
import { SOURCES } from '../sources/registry';
import type { LivenessVerdict } from '../sources/types';

/**
 * The post-run liveness sweep: re-checks a capped slice of the application queue against
 * its source and hides whatever the source now reports closed.
 *
 * Ghost offers accumulate exactly where the user looks first — see the ghost-offers
 * decision doc for the two highest-scored PASSED jobs that were already dead on LinkedIn.
 * hydrate() (sources/linkedin/index.ts) only catches a posting that was ALREADY closed the
 * moment it was first ingested; this sweep is what catches one that closes afterward.
 */

export interface LivenessCounts {
  checked: number;
  closed: number;
  open: number;
  unknown: number;
  /** No usable posting (no primary posting, or its source has no checkLiveness port). */
  skipped: number;
}

function emptyCounts(): LivenessCounts {
  return { checked: 0, closed: 0, open: 0, unknown: 0, skipped: 0 };
}

/**
 * The write one verdict produces. Pure so it is unit-testable without Prisma.
 *
 * - closed sets both columns: a positive verdict is itself proof the check happened.
 * - open only refreshes livenessCheckedAt — an open posting stays open until proven
 *   otherwise (closedAt is sticky, see its schema.prisma doc comment).
 * - unknown writes nothing at all. That is what keeps an inconclusive job first in line
 *   next sweep: sweepLiveness orders candidates by livenessCheckedAt ascending with nulls
 *   first, so a job nothing was ever learned about outranks one that was just re-confirmed
 *   open a moment ago.
 */
export function livenessUpdate(
  verdict: LivenessVerdict,
  now: Date,
): { closedAt: Date; livenessCheckedAt: Date } | { livenessCheckedAt: Date } | null {
  if (verdict === 'closed') return { closedAt: now, livenessCheckedAt: now };
  if (verdict === 'open') return { livenessCheckedAt: now };
  return null;
}

interface CandidatePosting {
  source: SourceName;
  externalJobId: string;
  isPrimary: boolean;
}

/**
 * The posting a liveness check re-verifies against.
 *
 * Mirrors run-once.ts's applyUrl precedence — the posting persist.ts marks isPrimary (the
 * one that created the Job), falling back to whatever is attached for the rare row that
 * predates that invariant — rather than inventing a second rule for "which posting speaks
 * for this Job" when the codebase already has one.
 */
export function primaryPosting(postings: CandidatePosting[]): CandidatePosting | undefined {
  return postings.find((posting) => posting.isPrimary) ?? postings[0];
}

/**
 * Re-verifies liveness for a capped, oldest-checked-first slice of the application queue.
 *
 * Scope is deliberately narrow — status PASSED, not dismissed, not already closed — because
 * that is the queue the user is actually looking at (see the ghost-offers decision doc for
 * why `status` stays untouched and `closedAt` is the orthogonal signal). APPLIED jobs are
 * out of scope: the user already acted on those, re-verifying them buys nothing. A source
 * with no `checkLiveness` port is skipped, not failed — the port exists so a source can adopt
 * it independently of this sweep, which both LinkedIn and Somewhere now do.
 *
 * Never throws. This is a best-effort secondary signal layered on a pipeline that already
 * succeeded (ingestion + scoring ran before this in orchestrator.ts): a transient failure,
 * or even the run's own abort signal firing mid-sweep, degrades to a logged warning and
 * whatever counts were gathered so far, never a FAILED run. The abort points elsewhere in
 * executeRun still fail the run on their own terms; this sweep is deliberately exempt.
 */
export async function sweepLiveness(signal?: AbortSignal): Promise<LivenessCounts> {
  const log = logger.child({ stage: 'liveness' });
  const counts = emptyCounts();

  try {
    const candidates = await prisma.job.findMany({
      where: {
        closedAt: null,
        userJobs: { some: { status: 'PASSED', dismissedAt: null, deletedAt: null } },
      },
      orderBy: [{ livenessCheckedAt: { sort: 'asc', nulls: 'first' } }],
      take: config.maxLivenessChecksPerRun,
      select: {
        id: true,
        postings: { select: { source: true, externalJobId: true, isPrimary: true } },
      },
    });

    const sourcesByName = new Map(SOURCES.map((source) => [source.name, source]));

    for (const candidate of candidates) {
      if (signal?.aborted) throw new Error('aborted');

      const posting = primaryPosting(candidate.postings);
      const source = posting ? sourcesByName.get(posting.source) : undefined;

      if (!posting || !source?.checkLiveness) {
        counts.skipped += 1;
        continue;
      }

      const verdict: LivenessVerdict = await source.checkLiveness(posting.externalJobId, signal);
      counts.checked += 1;
      if (verdict === 'closed') counts.closed += 1;
      else if (verdict === 'open') counts.open += 1;
      else counts.unknown += 1;

      const update = livenessUpdate(verdict, new Date());
      if (update) {
        await prisma.job.update({ where: { id: candidate.id }, data: update });
      }

      // Same politeness convention hydrate()'s caller (sources/linkedin/index.ts search())
      // applies between detail requests — checkLiveness itself does not sleep, the loop
      // driving it does, exactly like search()'s loop drives hydrate().
      await sleep(config.requestDelayMs, signal);
    }

    log.info('liveness sweep finished', { ...counts });
    return counts;
  } catch (error) {
    log.warn('liveness sweep failed, run continues', { error, ...counts });
    return counts;
  }
}
