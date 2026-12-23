import type { EmploymentType, Prisma, Seniority, SourceName } from '@jobs-finder/database';
import { prisma } from '@jobs-finder/database';
import { postingKey } from './events';
import type { CriteriaCheck, QueueEntry } from './ingest';

export interface QueueRow {
  id: string;
  postingKey: string;
  source: SourceName;
  searchQueryId: string | null;
  runId: string | null;
  card: unknown;
  attempts: number;
}

export type QueueResult = { status: 'DONE'; jobId: string } | { status: 'FILTERED' };

/** The detail worker's view of ScrapeQueue; injectable so the worker is testable without a database. */
export interface ScrapeQueueStore {
  /** Leases the oldest claimable row, or resolves null. Two callers never get the same row. */
  claim(leaseMs: number): Promise<QueueRow | null>;
  complete(id: string, result: QueueResult): Promise<void>;
  /** Back to PENDING, not claimable before `retryAt`. */
  retry(id: string, error: string, attempts: number, retryAt: Date): Promise<void>;
  fail(id: string, error: string, attempts: number): Promise<void>;
  /** Hands an unfinished row back without counting an attempt. */
  release(id: string): Promise<void>;
}

const CLAIM_CANDIDATES = 5;

/** PENDING rows past their retry time, or IN_PROGRESS rows whose worker died. */
function claimable(now: Date): Prisma.ScrapeQueueWhereInput {
  return {
    OR: [
      { status: 'PENDING', OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
      { status: 'IN_PROGRESS', leaseUntil: { lt: now } },
    ],
  };
}

/**
 * Keys wanted only by search-paused users. They stay PENDING, not FILTERED or FAILED, so
 * resuming picks them up again.
 */
async function pausedOnlyPostingKeys(): Promise<string[]> {
  const paused = await prisma.postingMatch.findMany({
    where: { filteredReason: null, user: { settings: { searchPaused: true } } },
    select: { postingKey: true },
    distinct: ['postingKey'],
  });
  if (paused.length === 0) return [];

  const keys = paused.map((match) => match.postingKey);
  const active = await prisma.postingMatch.findMany({
    where: {
      postingKey: { in: keys },
      filteredReason: null,
      user: { settings: { isNot: { searchPaused: true } } },
    },
    select: { postingKey: true },
    distinct: ['postingKey'],
  });
  const wanted = new Set(active.map((match) => match.postingKey));
  return keys.filter((key) => !wanted.has(key));
}

export const prismaScrapeQueue: ScrapeQueueStore = {
  async claim(leaseMs) {
    const now = new Date();
    const skipped = await pausedOnlyPostingKeys();
    const candidates = await prisma.scrapeQueue.findMany({
      where: { ...claimable(now), postingKey: { notIn: skipped } },
      orderBy: { createdAt: 'asc' },
      take: CLAIM_CANDIDATES,
      select: {
        id: true,
        postingKey: true,
        source: true,
        searchQueryId: true,
        runId: true,
        card: true,
        attempts: true,
      },
    });

    // The claim predicate is repeated in the conditional update, so a row another worker
    // took between the read and the write matches zero rows instead of being taken twice.
    // The fields returned never change while a row is claimable, so the candidate read is reused.
    for (const candidate of candidates) {
      const claimed = await prisma.scrapeQueue.updateMany({
        where: { id: candidate.id, ...claimable(now) },
        data: { status: 'IN_PROGRESS', leaseUntil: new Date(now.getTime() + leaseMs) },
      });
      if (claimed.count === 1) return candidate;
    }
    return null;
  },

  async complete(id, result) {
    await prisma.scrapeQueue.update({
      where: { id },
      data: {
        status: result.status,
        jobId: result.status === 'DONE' ? result.jobId : null,
        leaseUntil: null,
        lastError: null,
      },
    });
  },

  async retry(id, error, attempts, retryAt) {
    await prisma.scrapeQueue.update({
      where: { id },
      data: { status: 'PENDING', attempts, lastError: error, leaseUntil: retryAt },
    });
  },

  async fail(id, error, attempts) {
    await prisma.scrapeQueue.update({
      where: { id },
      data: { status: 'FAILED', attempts, lastError: error, leaseUntil: null },
    });
  },

  async release(id) {
    await prisma.scrapeQueue.updateMany({
      where: { id, status: 'IN_PROGRESS' },
      data: { status: 'PENDING', leaseUntil: null },
    });
  },
};

export interface KnownPosting {
  source: SourceName;
  externalJobId: string;
  jobId: string;
  seniority: Seniority | null;
  employmentType: EmploymentType | null;
}

export interface PostingMatchRow {
  userId: string;
  postingKey: string;
  searchQueryId: string;
}

/** The calls enqueueCards makes; injectable so tests can count round trips. */
export interface EnqueueDb {
  findKnownPostings(
    pairs: { source: SourceName; externalJobId: string }[],
  ): Promise<KnownPosting[]>;
  /** Resolves the posting keys whose match for this user is new. */
  recordMatches(rows: PostingMatchRow[]): Promise<string[]>;
  linkUserJobs(userId: string, jobIds: string[]): Promise<void>;
  markFiltered(userId: string, postingKey: string, reason: string): Promise<void>;
  /** FILTERED queue rows go back to PENDING so a new matcher's criteria get their say. */
  reopenFiltered(postingKeys: string[]): Promise<void>;
  insertSkippingDuplicates(
    rows: Prisma.ScrapeQueueCreateManyInput[],
  ): Promise<{ postingKey: string }[]>;
}

const prismaEnqueueDb: EnqueueDb = {
  findKnownPostings: (pairs) =>
    prisma.jobPosting
      .findMany({
        where: { OR: pairs },
        select: {
          source: true,
          externalJobId: true,
          jobId: true,
          job: { select: { seniority: true, employmentType: true } },
        },
      })
      .then((postings) => postings.map(({ job, ...posting }) => ({ ...posting, ...job }))),
  recordMatches: async (rows) =>
    (
      await prisma.postingMatch.createManyAndReturn({
        data: rows,
        skipDuplicates: true,
        select: { postingKey: true },
      })
    ).map((row) => row.postingKey),
  markFiltered: async (userId, postingKey, filteredReason) => {
    await prisma.postingMatch.updateMany({
      where: { userId, postingKey },
      data: { filteredReason },
    });
  },
  reopenFiltered: async (postingKeys) => {
    await prisma.scrapeQueue.updateMany({
      where: { postingKey: { in: postingKeys }, status: 'FILTERED' },
      data: { status: 'PENDING', attempts: 0, leaseUntil: null, lastError: null },
    });
  },
  linkUserJobs: async (userId, jobIds) => {
    await prisma.userJob.createMany({
      data: jobIds.map((jobId) => ({ userId, jobId })),
      skipDuplicates: true,
    });
  },
  // ON CONFLICT DO NOTHING RETURNING yields only the rows this call inserted.
  insertSkippingDuplicates: (rows) =>
    prisma.scrapeQueue.createManyAndReturn({
      data: rows,
      skipDuplicates: true,
      select: { postingKey: true },
    }),
};

/**
 * Queues a batch of listed cards for one user, skipping postings already known: an existing
 * JobPosting, or a queue row in any state (the unique postingKey). Resolves the keys actually
 * created, so a concurrent enqueue of the same card is never announced twice.
 *
 * Every listed card is recorded as the user's PostingMatch first, so whoever hydrates the
 * posting (now or later) judges it against this user's query. A posting whose Job already
 * exists is judged right here: the user gets a UserJob when `criteria` passes it and a
 * filtered match otherwise. A queue row FILTERED by other users reopens for a new matcher.
 */
export async function enqueueCards(
  entries: QueueEntry[],
  runId: string,
  userId: string,
  db: EnqueueDb = prismaEnqueueDb,
  criteria: CriteriaCheck = () => null,
): Promise<Set<string>> {
  if (entries.length === 0) return new Set();

  const newMatches = await db.recordMatches(
    entries.map(({ postingKey, searchQueryId }) => ({ userId, postingKey, searchQueryId })),
  );

  const known = await db.findKnownPostings(
    entries.map(({ source, externalJobId }) => ({ source, externalJobId })),
  );
  const knownKeys = new Set(
    known.map((posting) => postingKey(posting.source, posting.externalJobId)),
  );
  const wanted: string[] = [];
  for (const posting of known) {
    const key = postingKey(posting.source, posting.externalJobId);
    const reason = criteria(posting);
    if (reason) await db.markFiltered(userId, key, reason);
    else wanted.push(posting.jobId);
  }
  if (wanted.length > 0) await db.linkUserJobs(userId, [...new Set(wanted)]);

  const reopen = newMatches.filter((key) => !knownKeys.has(key));
  if (reopen.length > 0) await db.reopenFiltered(reopen);

  const rows = entries
    .filter((entry) => !knownKeys.has(entry.postingKey))
    .map((entry) => ({
      postingKey: entry.postingKey,
      source: entry.source,
      searchQueryId: entry.searchQueryId,
      runId,
      card: entry.card as unknown as Prisma.InputJsonValue,
    }));
  if (rows.length === 0) return new Set();

  const created = await db.insertSkippingDuplicates(rows);
  return new Set(created.map((row) => row.postingKey));
}
