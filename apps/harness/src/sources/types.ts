import type {
  EmploymentType,
  SearchQuery,
  Seniority,
  SourceName,
  SourceStrategy,
  WorkMode,
} from '@jobs-finder/database';

/**
 * The contract every job source implements.
 *
 * Three rules keep sources replaceable:
 *   1. A source never writes to the database. It returns data; the pipeline persists.
 *   2. A source never scores and never deduplicates.
 *   3. A failing source throws. The orchestrator records a failed SourceExecution and
 *      keeps the run alive with whatever the other sources returned.
 */
export interface JobSource {
  readonly name: SourceName;

  /**
   * Which criteria this source can push down to the provider.
   *
   * This exists because the LinkedIn guest endpoint silently ignores
   * f_WT, f_E and f_JT. A source that cannot express a criterion must say so, and the
   * pipeline filters it after normalization instead. Without this declaration the
   * system would believe it filtered when it did not — the worst possible outcome,
   * because it fails silently and looks like it worked.
   */
  readonly pushdown: PushdownSupport;

  /**
   * The search requests page N+1 only after the postings enqueued from page N were detailed
   * and scored (or can no longer be), so a rate-limited source is walked one page at a time.
   */
  readonly settlesPagesBeforeNext?: true;

  /** Lists postings only; a source with a detail phase leaves it to `fetchDetail`. */
  search(query: SearchQuery, options?: SearchOptions): Promise<SearchOutcome>;

  /**
   * Completes a posting `search` reported as 'card-only'. Throws on a transient failure so
   * the queue retries it; a posting the provider reports gone comes back with `closed`.
   */
  fetchDetail?(card: RawJob, signal?: AbortSignal): Promise<RawJob>;

  /**
   * Re-checks whether a single, already-known posting is still live.
   *
   * Optional: only a source whose provider exposes a per-posting signal can answer this at
   * all. The pipeline liveness sweep (pipeline/liveness.ts) skips any source missing this
   * method rather than failing, which is what let LinkedIn ship the port ahead of a second
   * implementation, and Somewhere adopt it later (`somewhere/index.ts`) without the sweep
   * changing at all.
   *
   * Same three rules as `search()`: no database access, no scoring, and 'unknown' — never a
   * guess — whenever the provider did not give a real answer (a transient HTTP failure, a
   * thrown error, an aborted request). Only 'closed' may ever set `Job.closedAt`.
   */
  checkLiveness?(externalJobId: string, signal?: AbortSignal): Promise<LivenessVerdict>;
}

/**
 * 'unknown' covers every inconclusive outcome on purpose — a 500, a timeout, an abort, a
 * markup change nobody has seen yet. Collapsing them into one value is what lets the sweep
 * (pipeline/liveness.ts) treat "we could not tell" uniformly: never write closedAt, and put
 * the job back at the front of the queue next time (see livenessUpdate).
 */
export type LivenessVerdict = 'open' | 'closed' | 'unknown';

export interface SearchOptions {
  signal?: AbortSignal;

  /**
   * Progress hooks, awaited so the pipeline can enqueue each posting as soon as it is
   * listed. The returned SearchOutcome still lists every job; the pipeline skips the ones
   * it already handled through `onJobs`.
   */
  observer?: SearchObserver;
}

/** How complete a listed posting is, which decides whether it still needs `fetchDetail`. */
export type JobPhase =
  /** Card fields only; the detail page has not been fetched. */
  | 'card-only'
  /** The source has no detail phase; the listing carries the whole posting. */
  | 'listing';

export interface SearchObserver {
  /**
   * A batch of postings was listed, typically one results page, so the pipeline can enqueue
   * it in a constant number of queries. Throwing here fails the source like any other error.
   */
  onJobs?(jobs: RawJob[], phase: JobPhase): Promise<void>;
}

/** Criteria a source can hand to the provider rather than filtering locally. */
export interface PushdownSupport {
  keywords: boolean;
  location: boolean;
  postedWithin: boolean;
  workModes: boolean;
  seniorities: boolean;
  employmentTypes: boolean;
}

export interface SearchOutcome {
  /** Which path actually ran. A degraded path makes the parent run PARTIAL_SUCCESS. */
  strategy: SourceStrategy;
  jobs: RawJob[];
  /** Non-fatal problems worth surfacing in the run history (truncated pages, skipped details). */
  warnings: string[];
}

/**
 * A posting as the source found it, before normalization.
 *
 * Everything optional is genuinely unknown at this stage. A field the source could not
 * read stays undefined; it never gets a guessed value. A wrong salary is worse than a
 * missing one — it corrupts scoring, and nothing downstream can tell it was invented.
 */
export interface RawJob {
  /** The provider's own id. Becomes JobPosting.externalJobId. */
  externalJobId: string;
  sourceUrl: string;
  applicationUrl?: string;

  title: string;
  company: string;
  location?: string;

  description?: string;
  workMode?: WorkMode;
  seniority?: Seniority;
  employmentType?: EmploymentType;

  /** Yearly amounts, for sources whose provider states salary structurally. */
  salaryMin?: number;
  salaryMax?: number;
  salaryCurrency?: string;

  publishedAt?: Date;

  /**
   * True only on positive evidence that the source reports this posting closed or removed
   * (a detail 404/410, or a closed banner on the detail page). Left undefined for every
   * other case, including a detail page fetched cleanly with no banner — absence of
   * evidence is never treated as evidence of closure, so there is no `false` state here to
   * confuse with "checked and confirmed open" (that finer signal is `checkLiveness`'s job,
   * not hydration's).
   */
  closed?: boolean;

  /** Stored untouched in JobPosting.rawData so a parser bug is fixable without re-scraping. */
  raw: Record<string, unknown>;
}

/** Thrown by a source when the whole search failed. The run survives; this source does not. */
export class SourceError extends Error {
  constructor(
    message: string,
    readonly source: SourceName,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'SourceError';
  }
}
