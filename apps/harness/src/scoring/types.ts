import type {
  CandidateProfile,
  CvRole,
  Decision,
  EmploymentType,
  RejectionCategory,
  Seniority,
  WorkMode,
} from '@jobs-finder/database';

/**
 * The contract every scorer implements.
 *
 * Two rules keep scorers replaceable, mirroring the source contract in sources/types.ts:
 *   1. A scorer never writes to the database. It returns verdicts; the pipeline persists
 *      them as JobScore rows and repoints Job.currentScoreId.
 *   2. A scorer never decides the pass/fail threshold. `minimumScore` lives in AppSettings
 *      and the pipeline applies it to the 0-100 score this returns — the scorer's own
 *      `decision` is the model's independent PASS/REJECT judgment, which the pipeline
 *      stores but does not treat as the final word (see pipeline/score.ts).
 */
export interface JobScorer {
  /** Persisted on every JobScore row, e.g. "anthropic-cli". Without it a model or prompt
   *  change makes historical scores incomparable — the same reason JobScore.provider
   *  exists in the schema. */
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string;
  /** How many jobs the pipeline scores at once, one `scoreBatch` call per job. Defaults to 1. */
  readonly concurrency?: number;

  scoreBatch(
    jobs: ScorableJob[],
    profile: ScoringProfile,
    options?: ScoreBatchOptions,
  ): Promise<ScoreResult[]>;
}

export interface RoleCvText {
  role: CvRole;
  text: string;
}

export type ScoringProfile = CandidateProfile & {
  roleCvs?: RoleCvText[];
  scoringCvRole?: CvRole | null;
};

export interface ScoreBatchOptions {
  signal?: AbortSignal;
}

/**
 * What a scorer needs to judge one job. Narrower than the Job model: no ids for the
 * dedupe/status machinery, no timestamps, nothing the LLM has no business reasoning about.
 */
export interface ScorableJob {
  id: string;
  title: string;
  company: string;
  location: string | null;
  description: string | null;
  workMode: WorkMode | null;
  seniority: Seniority | null;
  employmentType: EmploymentType | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  cvRole?: CvRole | null;
}

/** Per-axis fit, 0-100 integer each. Null when the posting gives nothing to judge that axis by. */
export interface ScoreBreakdown {
  skills: number | null;
  experience: number | null;
  remote: number | null;
  salary: number | null;
}

export interface ScoreResult {
  jobId: string;
  /** 0-100, integer. Enforced by the caller — see validateScoreResult in claude-cli.ts. */
  score: number;
  decision: Decision;
  reason: string;
  /** Null exactly when decision is PASS: a pass has nothing to categorize a rejection by. */
  reasonCategory: RejectionCategory | null;
  /** Absent for scorers that cannot produce it (Jev); persisted as null / empty. */
  breakdown?: ScoreBreakdown | null;
  matchingSkills?: string[];
  missingSkills?: string[];
  summary?: string | null;
  cvRole?: CvRole | null;
  cvReason?: string | null;
}

/**
 * Thrown when the provider reports its usage limit hit rather than a generic failure.
 *
 * The distinction is the whole reason this class exists and not a plain Error: catching
 * QuotaExhaustedError specifically is what lets pipeline/score.ts decide "stop scoring,
 * keep what's done, mark the rest SCORING_PENDING, finish PARTIAL_SUCCESS" instead of
 * treating a spent subscription the same as a malformed response or a network blip, which
 * would otherwise get retried on the next run and burn the same quota for nothing.
 *
 * `partialResults` carries whatever a batching scorer already produced before hitting the
 * limit (e.g. earlier CLI invocations in the same scoreBatch call). Without it, quota
 * exhaustion on invocation 3 of 5 would silently discard invocations 1 and 2 — real, valid
 * verdicts thrown away along with the failure that had nothing to do with them.
 */
export class QuotaExhaustedError extends Error {
  constructor(
    message: string,
    override readonly cause?: unknown,
    readonly partialResults: ScoreResult[] = [],
  ) {
    super(message);
    this.name = 'QuotaExhaustedError';
  }
}

/**
 * Any other mid-batch failure, carrying the verdicts already produced.
 *
 * The same argument that justifies partialResults on quota exhaustion applies to every
 * failure: a timeout on invocation 3 of 5 has nothing to do with invocations 1 and 2, and
 * those already cost real subscription quota. Discarding them means paying twice for the
 * same twenty postings.
 *
 * Kept separate from QuotaExhaustedError because the two lead to different decisions — a
 * quota wall means stop and come back later, an ordinary failure means the run degraded
 * and the remaining jobs are retryable right away.
 */
export class ScoringInterruptedError extends Error {
  constructor(
    message: string,
    override readonly cause?: unknown,
    readonly partialResults: ScoreResult[] = [],
  ) {
    super(message);
    this.name = 'ScoringInterruptedError';
  }
}

/** Either failure shape that still carries usable verdicts. */
export function partialResultsOf(error: unknown): ScoreResult[] | null {
  if (error instanceof QuotaExhaustedError || error instanceof ScoringInterruptedError) {
    return error.partialResults;
  }
  return null;
}
