import 'server-only';
import type { Prisma, RunStatus } from '@jobs-finder/database';
import { prisma } from '@/lib/db';
import { formatDuration, formatRunScope, formatSource, formatTimestamp } from '@/lib/format';
import { requireUser } from '@/lib/session';
import {
  isRunInFlight,
  isUnclaimed,
  RUN_STATUS_LABELS,
  RUN_TRIGGER_LABELS,
  type RunSourceExecutionView,
  type RunsOverview,
  type RunView,
  SOURCE_STRATEGY_LABELS,
} from './types';

/** Finished runs shown in the Recent section, newest first — not paginated, see the feature doc. */
export const RECENT_RUNS_LIMIT = 20;

const IN_FLIGHT_STATUSES: RunStatus[] = ['QUEUED', 'RUNNING'];
const FINISHED_STATUSES: RunStatus[] = ['SUCCESS', 'PARTIAL_SUCCESS', 'FAILED', 'CANCELLED'];

/**
 * Exactly the columns `/runs` renders, nothing wider — shared between the in-flight and
 * recent queries so the two cannot quietly drift apart in shape.
 */
const runSelect = {
  id: true,
  status: true,
  trigger: true,
  source: true,
  createdAt: true,
  startedAt: true,
  finishedAt: true,
  jobsFound: true,
  jobsCreated: true,
  jobsScored: true,
  jobsPassed: true,
  error: true,
  sourceExecutions: {
    // Creation order mirrors the order the harness actually attempted each source.
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      source: true,
      strategy: true,
      status: true,
      jobsFound: true,
      jobsCreated: true,
      error: true,
    },
  },
} as const;

type RunRow = Prisma.ExecutionRunGetPayload<{ select: typeof runSelect }>;
type SourceExecutionRow = RunRow['sourceExecutions'][number];

/**
 * Elapsed time for a run still in flight, total time for a finished one — both measured
 * from `startedAt`, falling back to `createdAt` when it is missing, the same `since` rule
 * `readRunProgress` (lib/runs/actions.ts) applies. The fallback matters for finished runs:
 * a legacy row created before run-once.ts started stamping RUNNING + startedAt on creation
 * (see run-once.ts's main()) never got a startedAt, and would otherwise show no duration at
 * all. Null only when a finished run is missing `finishedAt` — the honest absence, never a
 * guess.
 */
function elapsedSeconds(run: RunRow, now: Date): number | null {
  if (isRunInFlight(run.status)) {
    const since = run.startedAt ?? run.createdAt;
    return Math.max(0, Math.round((now.getTime() - since.getTime()) / 1000));
  }
  if (run.finishedAt === null) return null;
  const since = run.startedAt ?? run.createdAt;
  return Math.max(0, Math.round((run.finishedAt.getTime() - since.getTime()) / 1000));
}

function toSourceExecutionView(execution: SourceExecutionRow): RunSourceExecutionView {
  return {
    id: execution.id,
    source: execution.source,
    sourceLabel: formatSource(execution.source),
    strategyLabel: SOURCE_STRATEGY_LABELS[execution.strategy],
    status: execution.status,
    statusLabel: RUN_STATUS_LABELS[execution.status],
    jobsFound: execution.jobsFound,
    jobsCreated: execution.jobsCreated,
    error: execution.error,
  };
}

function toRunView(run: RunRow, now: Date): RunView {
  const seconds = elapsedSeconds(run, now);

  return {
    id: run.id,
    status: run.status,
    statusLabel: RUN_STATUS_LABELS[run.status],
    triggerLabel: RUN_TRIGGER_LABELS[run.trigger],
    scopeLabel: formatRunScope(run.source),
    createdAtLabel: formatTimestamp(run.createdAt),
    startedAtLabel: run.startedAt === null ? null : formatTimestamp(run.startedAt),
    finishedAtLabel: run.finishedAt === null ? null : formatTimestamp(run.finishedAt),
    durationLabel: seconds === null ? null : formatDuration(seconds),
    unclaimed: isUnclaimed(run.status, run.createdAt, now),
    counters: {
      jobsFound: run.jobsFound,
      jobsCreated: run.jobsCreated,
      jobsScored: run.jobsScored,
      jobsPassed: run.jobsPassed,
    },
    error: run.error,
    sourceExecutions: run.sourceExecutions.map(toSourceExecutionView),
  };
}

/**
 * Everything `/runs` needs to render: every QUEUED and RUNNING run (unbounded — the queue
 * itself is exactly what the page needs to surface), plus the most recent finished runs,
 * bounded by RECENT_RUNS_LIMIT.
 *
 * One `now` is captured here and threaded through every row, so a page of many runs reports
 * every duration against a single instant instead of drifting across the render.
 */
export async function readRunsOverview(): Promise<RunsOverview> {
  const user = await requireUser();
  const now = new Date();

  const [inFlightRuns, recentRuns] = await Promise.all([
    prisma.executionRun.findMany({
      where: { userId: user.id, status: { in: IN_FLIGHT_STATUSES } },
      orderBy: { createdAt: 'desc' },
      select: runSelect,
    }),
    prisma.executionRun.findMany({
      where: { userId: user.id, status: { in: FINISHED_STATUSES } },
      orderBy: { createdAt: 'desc' },
      take: RECENT_RUNS_LIMIT,
      select: runSelect,
    }),
  ]);

  return {
    inFlight: inFlightRuns.map((run) => toRunView(run, now)),
    recent: recentRuns.map((run) => toRunView(run, now)),
  };
}
