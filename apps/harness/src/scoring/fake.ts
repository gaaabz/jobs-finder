import type { CandidateProfile, Decision } from '@jobs-finder/database';
import type { JobScorer, ScorableJob, ScoreBatchOptions, ScoreResult } from './types';
import { QuotaExhaustedError } from './types';

/**
 * A scorer that never touches the network or the disk, for testing the pipeline without
 * spending subscription quota on every test run.
 *
 * Determinism is the entire point: the same job produces the same verdict every time, on
 * this run or the next. Anything that reads Date.now(), Math.random() or process state
 * outside this class would break that and make a failing test impossible to reproduce.
 */
export interface FakeScorerOptions {
  provider?: string;
  model?: string;
  promptVersion?: string;
  /** Overrides the hash-derived score for every job. Useful for pinning PASS/REJECT paths. */
  fixedScore?: number;
  /** Overrides the hash-derived decision. If unset, decision follows fixedScore/score vs. passThreshold. */
  fixedDecision?: Decision;
  /** Score at or above this is PASS. Only applies when fixedDecision is not set. */
  passThreshold?: number;
  /**
   * 1-based count of jobs scored across every scoreBatch call on this instance. When the
   * running total reaches this number, that job throws QuotaExhaustedError instead of
   * returning a verdict — the fake's way of exercising pipeline/score.ts's mid-batch quota
   * handling without a real subscription limit to hit.
   */
  exhaustQuotaAtJobNumber?: number;
}

const DEFAULT_PASS_THRESHOLD = 70;

/** FNV-1a: cheap, stable across runs and platforms, good enough to spread scores 0-100. */
function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Same job in, same score out — the hash depends only on fields already on ScorableJob. */
function deterministicScore(job: ScorableJob): number {
  return hashString(`${job.id}:${job.title}:${job.company}`) % 101;
}

const FAKE_SKILLS = ['TypeScript', 'React', 'Node.js', 'PostgreSQL', 'GraphQL', 'AWS'];

/** Breakdown and skills derived from the job alone, so dev runs render every UI state. */
function deterministicDetail(
  job: ScorableJob,
  score: number,
): Pick<ScoreResult, 'breakdown' | 'matchingSkills' | 'missingSkills' | 'summary'> {
  const seed = hashString(`${job.id}:detail`);
  const axis = (offset: number) => Math.max(0, Math.min(100, score + ((seed >> offset) % 21) - 10));
  const split = seed % (FAKE_SKILLS.length + 1);
  return {
    breakdown: {
      skills: axis(0),
      experience: axis(5),
      remote: job.workMode === null ? null : axis(10),
      salary: job.salaryMin === null && job.salaryMax === null ? null : axis(15),
    },
    matchingSkills: FAKE_SKILLS.slice(0, split),
    missingSkills: FAKE_SKILLS.slice(split),
    summary: `fake scorer: ${job.title} at ${job.company} scored ${score}.`,
  };
}

export class FakeScorer implements JobScorer {
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string;

  private readonly fixedScore: number | undefined;
  private readonly fixedDecision: Decision | undefined;
  private readonly passThreshold: number;
  private readonly exhaustQuotaAtJobNumber: number | undefined;
  /** Running total across every scoreBatch call this instance has made. */
  private scoredCount = 0;

  constructor(options: FakeScorerOptions = {}) {
    this.provider = options.provider ?? 'fake';
    this.model = options.model ?? 'fake-deterministic-v1';
    this.promptVersion = options.promptVersion ?? 'fake-v1';
    this.fixedScore = options.fixedScore;
    this.fixedDecision = options.fixedDecision;
    this.passThreshold = options.passThreshold ?? DEFAULT_PASS_THRESHOLD;
    this.exhaustQuotaAtJobNumber = options.exhaustQuotaAtJobNumber;
  }

  async scoreBatch(
    jobs: ScorableJob[],
    _profile: CandidateProfile,
    options: ScoreBatchOptions = {},
  ): Promise<ScoreResult[]> {
    const results: ScoreResult[] = [];

    for (const job of jobs) {
      if (options.signal?.aborted) throw new Error('aborted');

      this.scoredCount += 1;
      if (this.scoredCount === this.exhaustQuotaAtJobNumber) {
        throw new QuotaExhaustedError(
          `fake scorer configured to exhaust quota at job #${this.exhaustQuotaAtJobNumber}`,
          undefined,
          results,
        );
      }

      const score = this.fixedScore ?? deterministicScore(job);
      const decision: Decision =
        this.fixedDecision ?? (score >= this.passThreshold ? 'PASS' : 'REJECT');

      results.push({
        jobId: job.id,
        score,
        decision,
        reason:
          decision === 'PASS'
            ? `fake scorer: deterministic pass (score ${score})`
            : `fake scorer: deterministic reject (score ${score})`,
        reasonCategory: decision === 'PASS' ? null : 'OTHER',
        ...deterministicDetail(job, score),
      });
    }

    return results;
  }
}
