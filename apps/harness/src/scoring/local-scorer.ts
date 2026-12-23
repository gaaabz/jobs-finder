import { mapWithConcurrency } from '../lib/concurrency';
import { correlateResults, promptForJob } from './claude-cli';
import { chooseCv } from './cv-router';
import type { LocalCliInvoker } from './local-invoker';
import { PROMPT_VERSION } from './prompt';
import type {
  JobScorer,
  ScorableJob,
  ScoreBatchOptions,
  ScoreResult,
  ScoringProfile,
} from './types';
import { QuotaExhaustedError, ScoringInterruptedError } from './types';

export const DEFAULT_LOCAL_CONCURRENCY = 2;

export interface LocalCliScorerOptions {
  provider: string;
  invoker: LocalCliInvoker;
  router: LocalCliInvoker;
  concurrency?: number;
}

function hasResults(value: unknown): value is { results: unknown[] } {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { results?: unknown }).results)
  );
}

export class LocalCliScorer implements JobScorer {
  readonly provider: string;
  readonly model: string;
  readonly promptVersion = PROMPT_VERSION;
  readonly concurrency: number;
  private readonly invoker: LocalCliInvoker;
  private readonly router: LocalCliInvoker;

  constructor(options: LocalCliScorerOptions) {
    this.provider = options.provider;
    this.invoker = options.invoker;
    this.router = options.router;
    this.model = options.invoker.model;
    this.concurrency = Math.max(1, options.concurrency ?? DEFAULT_LOCAL_CONCURRENCY);
  }

  async scoreBatch(
    jobs: ScorableJob[],
    profile: ScoringProfile,
    options: ScoreBatchOptions = {},
  ): Promise<ScoreResult[]> {
    if (jobs.length === 0) return [];

    let failure: unknown = null;
    const perJob = await mapWithConcurrency(
      jobs,
      this.concurrency,
      async (job) => {
        try {
          return await this.scoreJob(job, profile, options);
        } catch (error) {
          failure ??= error;
          return [];
        }
      },
      { shouldStop: () => failure !== null || options.signal?.aborted === true },
    );
    const results = perJob.flatMap((entry) => entry ?? []);

    if (failure === null && options.signal?.aborted) failure = new Error('aborted');
    if (failure !== null) {
      if (failure instanceof QuotaExhaustedError) {
        throw new QuotaExhaustedError(failure.message, failure.cause, results);
      }
      throw new ScoringInterruptedError(
        failure instanceof Error ? failure.message : String(failure),
        failure,
        results,
      );
    }
    return results;
  }

  private async scoreJob(
    job: ScorableJob,
    profile: ScoringProfile,
    options: ScoreBatchOptions,
  ): Promise<ScoreResult[]> {
    const cv = await chooseCv(job, profile, this.router, options.signal);
    const output = await this.invoker.invoke(
      promptForJob(job, profile, cv?.text ?? null),
      options.signal,
    );
    if (!hasResults(output)) {
      throw new Error(`${this.provider} response is missing a valid results array`);
    }
    return correlateResults(output.results, [{ key: job.id, job }]).map((result) =>
      cv ? { ...result, cvRole: cv.role, cvReason: cv.reason } : result,
    );
  }
}
