import 'server-only';
import type { Prisma } from '@jobs-finder/database';
import { prisma } from '@/lib/db';
import { readLatestRun } from '@/lib/runs/actions';
import { nextSearchOf, readReadySources, readSchedules } from '@/lib/search/schedules';
import { requireUser } from '@/lib/session';
import { readUserControls } from '@/lib/settings/user-settings';
import { readRecentEvents } from './events';
import {
  type FactoryArea,
  type FactoryJob,
  type FactoryQueueCard,
  type FactorySettings,
  type FactorySnapshot,
  factoryAreaOf,
  PROFILE_STATE,
  type ProfileState,
  SCORING_CONCURRENCY_MAX,
} from './types';

const GOOD_LIMIT = 200;
const QUEUED_LIMIT = 200;
const REJECTED_LIMIT = 60;
const APPLICATIONS_LIMIT = 60;
const DISCARDED_LIMIT = 60;
const RECENT_EVENTS_LIMIT = 20;
const QUEUE_CARDS_LIMIT = 100;

const jobContentSelect = {
  id: true,
  title: true,
  company: true,
  location: true,
  workMode: true,
  seniority: true,
  salaryMin: true,
  salaryMax: true,
  salaryCurrency: true,
  closedAt: true,
  postings: {
    select: {
      isPrimary: true,
      source: true,
      externalJobId: true,
      sourceUrl: true,
      applicationUrl: true,
      publishedAt: true,
    },
    orderBy: { discoveredAt: 'asc' },
  },
} satisfies Prisma.JobSelect;

const jobSelect = {
  status: true,
  createdAt: true,
  appliedAt: true,
  cvRole: true,
  job: { select: jobContentSelect },
  currentScore: {
    select: {
      score: true,
      decision: true,
      reason: true,
      summary: true,
      reasonCategory: true,
      breakdownSkills: true,
      breakdownExperience: true,
      breakdownRemote: true,
      breakdownSalary: true,
      matchingSkills: true,
      missingSkills: true,
      provider: true,
      model: true,
      cvRole: true,
      cvReason: true,
      createdAt: true,
    },
  },
} satisfies Prisma.UserJobSelect;

type JobRow = Prisma.UserJobGetPayload<{ select: typeof jobSelect }>;

function toFactoryJob(row: JobRow): FactoryJob {
  const { job } = row;
  const flagged = job.postings.find((posting) => posting.isPrimary);
  const primary = flagged ?? job.postings[0];
  const score = row.currentScore;
  return {
    id: job.id,
    // Mirrors the harness: only a flagged primary posting names the key.
    postingKey: flagged ? `${flagged.source}:${flagged.externalJobId}` : `job:${job.id}`,
    title: job.title,
    company: job.company,
    location: job.location,
    workMode: job.workMode,
    seniority: job.seniority,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    salaryCurrency: job.salaryCurrency,
    source: primary?.source ?? null,
    url: primary ? (primary.applicationUrl ?? primary.sourceUrl) : null,
    discoveredAt: row.createdAt.toISOString(),
    postedAt: primary?.publishedAt?.toISOString() ?? null,
    appliedAt: row.appliedAt?.toISOString() ?? null,
    closedAt: job.closedAt?.toISOString() ?? null,
    status: row.status,
    area: factoryAreaOf(row.status),
    cvRole: row.cvRole,
    score: score && {
      score: score.score,
      decision: score.decision,
      reason: score.reason,
      summary: score.summary,
      reasonCategory: score.reasonCategory,
      breakdownSkills: score.breakdownSkills,
      breakdownExperience: score.breakdownExperience,
      breakdownRemote: score.breakdownRemote,
      breakdownSalary: score.breakdownSalary,
      matchingSkills: score.matchingSkills,
      missingSkills: score.missingSkills,
      provider: score.provider,
      model: score.model,
      cvRole: score.cvRole,
      cvReason: score.cvReason,
      scoredAt: score.createdAt.toISOString(),
    },
  };
}

/** The card Json is `{ phase, job: RawJob }` as the harness enqueued it. */
function toQueueCard(row: {
  postingKey: string;
  source: FactoryQueueCard['source'];
  card: Prisma.JsonValue;
}): FactoryQueueCard {
  const job = (row.card as { job?: Record<string, unknown> } | null)?.job ?? {};
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null);
  return {
    postingKey: row.postingKey,
    source: row.source,
    title: text(job.title) ?? 'Job posting',
    company: text(job.company) ?? '',
    location: text(job.location),
  };
}

function startOfToday(now: Date): Date {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day;
}

/** Burned jobs are soft-deleted and must never be read back. */
const ownedBy = (userId: string) =>
  ({ userId, deletedAt: null }) satisfies Prisma.UserJobWhereInput;

/** Closed postings stay out of Good: they can no longer be applied to. */
const goodWhere = (userId: string) =>
  ({
    ...ownedBy(userId),
    status: 'PASSED',
    job: { closedAt: null },
  }) satisfies Prisma.UserJobWhereInput;
const queuedWhere = (userId: string) =>
  ({
    ...ownedBy(userId),
    status: { in: ['DISCOVERED', 'SCORING_PENDING'] },
  }) satisfies Prisma.UserJobWhereInput;

const pendingCardsWhere = {
  status: { in: ['PENDING', 'IN_PROGRESS'] },
} satisfies Prisma.ScrapeQueueWhereInput;

/** The shared queue holds every user's cards; PostingMatch says which ones are the caller's. */
async function matchedKeys(userId: string, keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await prisma.postingMatch.findMany({
    where: { userId, postingKey: { in: keys } },
    select: { postingKey: true },
    distinct: ['postingKey'],
  });
  return new Set(rows.map((row) => row.postingKey));
}

async function readUserQueue(userId: string) {
  const [pending, failed] = await Promise.all([
    prisma.scrapeQueue.findMany({
      where: pendingCardsWhere,
      orderBy: { createdAt: 'asc' },
      select: { postingKey: true, source: true, card: true },
    }),
    prisma.scrapeQueue.findMany({ where: { status: 'FAILED' }, select: { postingKey: true } }),
  ]);
  const [pendingMine, failedMine] = await Promise.all([
    matchedKeys(
      userId,
      pending.map((row) => row.postingKey),
    ),
    matchedKeys(
      userId,
      failed.map((row) => row.postingKey),
    ),
  ]);
  const cards = pending.filter((row) => pendingMine.has(row.postingKey));
  return {
    cards: cards.slice(0, QUEUE_CARDS_LIMIT),
    cardsPending: cards.length,
    cardsFailed: failedMine.size,
  };
}

async function readProfileState(userId: string): Promise<ProfileState> {
  const [active, total] = await Promise.all([
    prisma.candidateProfile.count({ where: { userId, isActive: true } }),
    prisma.candidateProfile.count({ where: { userId } }),
  ]);
  if (active > 0) return PROFILE_STATE.ACTIVE;
  return total > 0 ? PROFILE_STATE.INACTIVE : PROFILE_STATE.MISSING;
}

export async function readFactorySettings(): Promise<FactorySettings> {
  const user = await requireUser();
  const now = new Date();
  const [settings, controls, profile, schedules, ready] = await Promise.all([
    prisma.systemSettings.findUnique({
      where: { id: 'singleton' },
      select: {
        scoringPaused: true,
        scoringConcurrency: true,
        scoringHoldUntil: true,
        scoringHoldReason: true,
      },
    }),
    readUserControls(prisma, user.id),
    readProfileState(user.id),
    readSchedules(prisma, user.id),
    readReadySources(prisma, user.id),
  ]);
  const until = settings?.scoringHoldUntil;
  const reason = settings?.scoringHoldReason;
  return {
    scoringPaused: controls.scoringPaused,
    scoringPausedByAdmin: settings?.scoringPaused ?? false,
    searchPaused: controls.searchPaused,
    scoringHold: until && reason && until > now ? { until: until.toISOString(), reason } : null,
    nextSearchAt: nextSearchOf(schedules, ready, now)?.toISOString() ?? null,
    scoringConcurrency: Math.min(
      SCORING_CONCURRENCY_MAX,
      Math.max(1, settings?.scoringConcurrency ?? 3),
    ),
    profile,
  };
}

export async function readDescription(jobId: string): Promise<string | null> {
  const user = await requireUser();
  const row = await prisma.userJob.findFirst({
    where: { ...ownedBy(user.id), jobId },
    select: { job: { select: { description: true } } },
  });
  return row?.job.description ?? null;
}

export async function readFactoryJobsById(ids: string[]): Promise<FactoryJob[]> {
  const user = await requireUser();
  if (ids.length === 0) return [];
  const rows = await prisma.userJob.findMany({
    where: { ...ownedBy(user.id), jobId: { in: ids } },
    select: jobSelect,
  });
  return rows.map(toFactoryJob);
}

function readGoodRows(userId: string) {
  return prisma.userJob.findMany({
    where: goodWhere(userId),
    orderBy: [{ score: 'desc' }, { createdAt: 'desc' }],
    take: GOOD_LIMIT,
    select: jobSelect,
  });
}

export async function readBestJobs(): Promise<FactoryJob[]> {
  const user = await requireUser();
  return (await readGoodRows(user.id)).map(toFactoryJob);
}

export async function readFactorySnapshot(): Promise<FactorySnapshot> {
  const user = await requireUser();
  const owned = ownedBy(user.id);
  const now = new Date();
  const today = startOfToday(now);

  const [
    good,
    rejected,
    applications,
    discarded,
    queued,
    goodCount,
    rejectedCount,
    appliedCount,
    backlog,
    discoveredToday,
    applicationsToday,
    scoredToday,
    activeRun,
    recentEvents,
    settings,
    queue,
  ] = await Promise.all([
    readGoodRows(user.id),
    prisma.userJob.findMany({
      where: { ...owned, status: 'REJECTED' },
      orderBy: { updatedAt: 'desc' },
      take: REJECTED_LIMIT,
      select: jobSelect,
    }),
    prisma.userJob.findMany({
      where: { ...owned, status: 'APPLIED' },
      orderBy: { appliedAt: 'desc' },
      take: APPLICATIONS_LIMIT,
      select: jobSelect,
    }),
    prisma.userJob.findMany({
      where: { ...owned, status: 'DISMISSED' },
      orderBy: { dismissedAt: 'desc' },
      take: DISCARDED_LIMIT,
      select: jobSelect,
    }),
    prisma.userJob.findMany({
      where: queuedWhere(user.id),
      orderBy: { createdAt: 'desc' },
      take: QUEUED_LIMIT,
      select: jobSelect,
    }),
    prisma.userJob.count({ where: goodWhere(user.id) }),
    prisma.userJob.count({ where: { ...owned, status: 'REJECTED' } }),
    prisma.userJob.count({ where: { ...owned, status: 'APPLIED' } }),
    prisma.userJob.count({ where: queuedWhere(user.id) }),
    prisma.userJob.count({ where: { ...owned, createdAt: { gte: today } } }),
    prisma.userJob.count({ where: { ...owned, appliedAt: { gte: today } } }),
    prisma.jobScore.aggregate({
      where: { createdAt: { gte: today }, userJob: owned },
      _count: { _all: true },
      _avg: { score: true },
    }),
    readLatestRun(),
    readRecentEvents(RECENT_EVENTS_LIMIT),
    readFactorySettings(),
    readUserQueue(user.id),
  ]);

  const jobs: Record<FactoryArea, FactoryJob[]> = {
    good: good.map(toFactoryJob),
    rejected: rejected.map(toFactoryJob),
    applications: applications.map(toFactoryJob),
    queued: queued.map(toFactoryJob),
  };
  const avg = scoredToday._avg.score;

  return {
    generatedAt: now.toISOString(),
    jobs,
    discarded: discarded.map(toFactoryJob),
    counters: {
      discoveredToday,
      analyzedToday: scoredToday._count._all,
      good: goodCount,
      rejected: rejectedCount,
      applied: appliedCount,
      applicationsToday,
      backlog,
      cardsPending: queue.cardsPending,
      cardsFailed: queue.cardsFailed,
      avgScoreToday: avg === null ? null : Math.round(avg),
    },
    activeRun,
    settings,
    queueCards: queue.cards.map(toQueueCard),
    recentEvents,
  };
}
