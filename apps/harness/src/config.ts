import { loadWorkspaceEnv } from '@jobs-finder/database';

loadWorkspaceEnv();

/**
 * Every knob that is genuinely deployment-level. Anything a user would want to change
 * at runtime — the score threshold, the schedule, the LLM model — lives in AppSettings
 * instead, so changing it is not a redeploy.
 */
function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) throw new Error(`${name} must be an integer, got "${raw}"`);
  return parsed;
}

export const config = {
  /** How often the run loop looks for a QUEUED ExecutionRun. */
  pollIntervalMs: int('HARNESS_POLL_INTERVAL_MS', 30_000),
  /** A RUNNING run older than this is considered abandoned and reclaimable. */
  staleRunTimeoutMs: int('HARNESS_STALE_RUN_TIMEOUT_MS', 30 * 60_000),
  /** Politeness delay between requests to a source. */
  requestDelayMs: int('HARNESS_REQUEST_DELAY_MS', 2_000),
  /** How long a paginated search waits for a page to be detailed and scored before it moves on. */
  pageSettleTimeoutMs: int('HARNESS_PAGE_SETTLE_TIMEOUT_MS', 180_000),
  /** Safety cap on postings pulled per SearchQuery, independent of the provider ceiling. */
  maxJobsPerQuery: int('HARNESS_MAX_JOBS_PER_QUERY', 300),
  /**
   * Ceiling on how many application-queue jobs one liveness sweep re-checks
   * (pipeline/liveness.ts). Each check is a real HTTP request against the source, and the
   * sweep orders oldest-checked first, so whatever one sweep does not reach is exactly what
   * the next one starts with.
   */
  maxLivenessChecksPerRun: int('HARNESS_MAX_LIVENESS_CHECKS_PER_RUN', 50),
  /** How often the process runs the liveness sweep, independently of runs. */
  livenessIntervalMs: int('HARNESS_LIVENESS_INTERVAL_MS', 6 * 60 * 60_000),
  /** Queue rows hydrated at once. LinkedIn rate-limits, so this stays small. */
  detailConcurrency: int('HARNESS_DETAIL_CONCURRENCY', 1),
} as const;
