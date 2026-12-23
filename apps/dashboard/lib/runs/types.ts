import type { RunStatus, RunTrigger, SourceName, SourceStrategy } from '@jobs-finder/database';

/**
 * What the trigger control shows while a run is in flight.
 *
 * The counters are the ExecutionRun columns the pipeline writes as it goes, so progress is
 * read from the same rows the harness updates — there is no second channel to fall out of
 * sync with.
 */
export interface RunProgress {
  id: string;
  status: RunStatus;
  statusLabel: string;
  /** A stop was requested and the harness has not finished aborting yet. */
  stopRequested: boolean;
  jobsFound: number;
  jobsCreated: number;
  jobsScored: number;
  jobsPassed: number;
  error: string | null;
  /**
   * True when the run has been QUEUED for longer than a harness poll cycle plausibly
   * takes, which means no harness process is running to claim it. A run that will never
   * start has to say so rather than spin a progress indicator forever.
   */
  unclaimed: boolean;
  /** How long the run has been waiting or running, in whole seconds. */
  elapsedSeconds: number;
}

/** QUEUED and RUNNING are the two states worth polling; the rest are final. */
export function isRunInFlight(status: RunStatus): boolean {
  return status === 'QUEUED' || status === 'RUNNING';
}

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  QUEUED: 'Queued',
  RUNNING: 'Running',
  SUCCESS: 'Finished',
  PARTIAL_SUCCESS: 'Finished with warnings',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
};

/** How often the trigger asks the database for the run's counters, in milliseconds. */
export const RUN_POLL_INTERVAL_MS = 2_000;

/**
 * The harness default from apps/harness/src/config.ts. Read from the same variable so the
 * two planes cannot disagree about the poll cycle.
 */
function pollIntervalMs(): number {
  const parsed = Number.parseInt(process.env.HARNESS_POLL_INTERVAL_MS ?? '', 10);
  return Number.isNaN(parsed) || parsed <= 0 ? 30_000 : parsed;
}

/**
 * Three poll cycles. One is the expected wait, two absorbs a tick spent on the previous
 * run; past three, the honest conclusion is that nothing is listening.
 *
 * Shared by lib/runs/actions.ts (the header trigger's poll) and lib/runs/queries.ts (the
 * `/runs` list) so the two surfaces cannot quietly disagree about when a QUEUED run counts
 * as unclaimed.
 */
function unclaimedAfterMs(): number {
  return pollIntervalMs() * 3;
}

/** True once a QUEUED run has waited longer than the harness could plausibly still be busy. */
export function isUnclaimed(status: RunStatus, createdAt: Date, now: Date): boolean {
  return status === 'QUEUED' && now.getTime() - createdAt.getTime() > unclaimedAfterMs();
}

export const RUN_TRIGGER_LABELS: Record<RunTrigger, string> = {
  MANUAL: 'Manual',
  SCHEDULED: 'Scheduled',
};

/** Which path a source execution actually took — see SourceStrategy in schema.prisma. */
export const SOURCE_STRATEGY_LABELS: Record<SourceStrategy, string> = {
  AUTHENTICATED: 'Authenticated',
  PUBLIC_GUEST: 'Public guest',
};

/**
 * What a `/runs` row needs to render, already formatted — the same reasoning as
 * lib/jobs/types.ts's JobRowView: these objects cross the server/client boundary, and a
 * timestamp formatted on the client would render against the viewer's clock and diverge
 * from the server on hydration.
 */
export interface RunSourceExecutionView {
  id: string;
  source: SourceName;
  sourceLabel: string;
  /** "Authenticated" or "Public guest" — apps/harness/src/pipeline/scope.ts falls back to
   * the guest path, which is what turns the parent run PARTIAL_SUCCESS instead of SUCCESS. */
  strategyLabel: string;
  status: RunStatus;
  statusLabel: string;
  jobsFound: number;
  jobsCreated: number;
  error: string | null;
}

export interface RunView {
  id: string;
  status: RunStatus;
  statusLabel: string;
  triggerLabel: string;
  /** "—" while queued and not yet claimed — the harness resolves it at claim time. */
  /** A source, or "All sources" when `ExecutionRun.source` is null. */
  scopeLabel: string;
  createdAtLabel: string;
  /** Null until the harness claims the run. */
  startedAtLabel: string | null;
  /** Null until the run finishes. */
  finishedAtLabel: string | null;
  /**
   * Elapsed time for a run still in flight, total time for a finished one. Null only when a
   * finished run is missing `finishedAt` — the honest absence, never a guess.
   */
  durationLabel: string | null;
  /** True for a QUEUED run past the unclaimed threshold; always false once claimed. */
  unclaimed: boolean;
  counters: {
    jobsFound: number;
    jobsCreated: number;
    jobsScored: number;
    jobsPassed: number;
  };
  error: string | null;
  sourceExecutions: RunSourceExecutionView[];
}

export interface RunsOverview {
  /** Every QUEUED and RUNNING run, newest first — unbounded, because the queue itself is
   * exactly what this page needs to surface. */
  inFlight: RunView[];
  /** The most recent finished runs, newest first, bounded by RECENT_RUNS_LIMIT. */
  recent: RunView[];
}

export interface RunsEmptyState {
  headline: string;
  hint: string;
}
