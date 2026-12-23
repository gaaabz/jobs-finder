import type {
  CandidateProfile,
  Decision,
  JobStatus,
  RejectionCategory,
  WorkMode,
} from '@jobs-finder/database';
import { prisma } from '@jobs-finder/database';
import type { Logger } from '../lib/logger';
import type { JobScorer, ScorableJob, ScoreResult } from '../scoring/types';
import { partialResultsOf, QuotaExhaustedError } from '../scoring/types';
import type { PipelineEvents } from './events';

/**
 * Scoring of DISCOVERED and SCORING_PENDING jobs against the active CandidateProfile, one
 * job per call (the scoring worker in scoring-worker.ts drives it).
 *
 * Two rules learned from the source/pipeline split (sources/types.ts, normalize.ts):
 * a job that never reaches the LLM is not silently dropped, and a failure loses no work
 * that already completed. The prefilter persists its rejections just like the LLM does,
 * and QuotaExhaustedError carries partial results so a verdict already paid for is kept.
 */

export const SCORABLE_STATUSES: JobStatus[] = ['DISCOVERED', 'SCORING_PENDING'];

/**
 * schema.prisma's own defaults, used only if the UserSettings row is missing.
 * FALLBACK_MINIMUM_SCORE is exported so a one-off script re-scoring outside the worker
 * reads UserSettings the same way, instead of re-guessing.
 */
export const FALLBACK_MINIMUM_SCORE = 70;
export const FALLBACK_PREFILTER_ENABLED = true;

export interface PrefilterCandidate {
  id: string;
  title: string;
  /** Optional so the role/technology/company/location tests already in score.test.ts need no
   *  fixture change; missing or null are treated identically — never a match, see
   *  applyPrefilter's company and location checks. Normalize.ts does not guarantee either is
   *  ever populated, so a NULL here is routine, not an error. */
  company?: string | null;
  location?: string | null;
  /** Optional so the role/technology tests already in score.test.ts need no fixture change;
   *  missing or null are treated identically — see applyPrefilter's work-mode check. */
  workMode?: WorkMode | null;
}

export interface PrefilterInputs {
  excludedRoles: string[];
  excludedTechnologies: string[];
  /** Matched against PrefilterCandidate.company/location with the same case-insensitive,
   *  word-boundary semantics as excludedRoles/excludedTechnologies (see matchesTerm).
   *  Optional so the existing role/technology/work-mode tests in score.test.ts stay
   *  untouched — missing behaves exactly like an empty list. */
  excludedCompanies?: string[];
  excludedLocations?: string[];
  /** The profile's accepted work modes. Missing or empty both mean no work-mode preference
   *  at all — optional for the same reason PrefilterCandidate.workMode is: the role- and
   *  technology-only tests already in score.test.ts stay untouched. */
  workModes?: WorkMode[];
}

export interface PrefilterRejection {
  jobId: string;
  reason: string;
  /** PREFILTER for a title match, WORK_MODE_MISMATCH for a known work-mode conflict — see
   *  applyPrefilter's and persistPrefilterRejections' own comments for why a title match
   *  is never EXCLUDED_ROLE/EXCLUDED_TECHNOLOGY here even though that is what matched. */
  reasonCategory: RejectionCategory;
}

/** A rejection of one user's view of a job. */
export interface UserPrefilterRejection extends PrefilterRejection {
  userJobId: string;
}

export interface PrefilterOutcome<T extends PrefilterCandidate> {
  kept: T[];
  rejected: PrefilterRejection[];
}

/**
 * Splits candidates into what still needs scoring and what the profile already rules out.
 *
 * Four independent checks, all applied before a job ever reaches the LLM, in this order:
 *
 *   1. Title matching, against both excludedRoles and excludedTechnologies — the
 *      CandidateProfile.excludedTechnologies comment in schema.prisma is explicit that
 *      this is "against the job TITLE only, never the description", because a description
 *      lists its stack as an OR ("React, Vue or Angular"), and excluding on any one word
 *      there would drop postings that never asked for the excluded technology at all.
 *
 *   2. Company matching, against excludedCompanies — a blocked employer, whatever the role.
 *      A NULL job.company is never a match; normalize.ts does not guarantee it is populated.
 *
 *   3. Location matching, against excludedLocations — the same case-insensitive,
 *      word-boundary semantics as title matching (see matchesTerm's own doc comment for the
 *      non-ASCII caveat this shares with company and title matching). A NULL job.location is
 *      never a match either, for the same reason a NULL company is not.
 *
 *   4. Work mode, against profile.workModes — but only when the job's workMode is already
 *      KNOWN. normalize.ts's Rule 2 explains why a NULL value is never treated as a
 *      mismatch here (~80% of LinkedIn postings have no structured work mode at all): it
 *      still goes to the scorer, which can read the description. A known HYBRID or ONSITE
 *      job that the profile did not ask for is cheap and safe to reject right here, for
 *      free, before spending an LLM call telling us the same thing.
 *
 * Kept as a pure function — no Prisma import here — so it can be unit tested without a
 * database (see score.test.ts).
 */
/**
 * Whole-term match against a piece of text — a job's title, company, or location.
 *
 * `includes` was wrong here, and wrong in a way that hides: excluding "java" silently
 * discarded every "JavaScript Developer", because "javascript" contains "java". The
 * prefilter never reaches the LLM, so those postings vanished with a PREFILTER row and
 * nobody would think to question the exclusion they themselves configured.
 *
 * Word boundaries are expressed as alphanumeric lookarounds rather than `\b`, because
 * `\b` breaks on the terms people actually exclude: "node.js" and "c++" end in non-word
 * characters, where `\b` either fails to match or matches in the wrong place.
 *
 * Non-ASCII note: the lookarounds only treat `[a-z0-9]` as a "word" character, so a
 * letter like "ã" or "í" sitting right at a match's edge reads as a boundary too — the same
 * looseness `\b` itself has, just scoped to ASCII instead of Unicode. For the location terms
 * this prefilter is actually configured with (CandidateProfile.excludedLocations), that only
 * bites "Brasil" as a prefix of an accented "Brasília" spelling — and even then the verdict
 * stays correct, because Brasília is itself a Brazilian city, so the exclusion holds either
 * way. Every other configured term sits at a plain space or string boundary in the location
 * text LinkedIn actually sends (e.g. "Greater São Paulo Area"). Widening this to a real
 * Unicode word boundary would be a genuine improvement but is out of scope here — nothing in
 * the current exclusion list depends on it.
 */
function matchesTerm(text: string, term: string): boolean {
  const escaped = term.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`).test(text);
}

export function applyPrefilter<T extends PrefilterCandidate>(
  jobs: T[],
  profile: PrefilterInputs,
): PrefilterOutcome<T> {
  const roles = profile.excludedRoles.filter((role) => role.trim().length > 0);
  const technologies = profile.excludedTechnologies.filter((tech) => tech.trim().length > 0);
  const companies = (profile.excludedCompanies ?? []).filter(
    (company) => company.trim().length > 0,
  );
  const locations = (profile.excludedLocations ?? []).filter(
    (location) => location.trim().length > 0,
  );
  const workModes = profile.workModes ?? [];

  const kept: T[] = [];
  const rejected: PrefilterRejection[] = [];

  for (const job of jobs) {
    const title = job.title.toLowerCase();

    const matchedRole = roles.find((role) => matchesTerm(title, role));
    if (matchedRole) {
      rejected.push({
        jobId: job.id,
        reason: `title matches excluded role "${matchedRole}"`,
        reasonCategory: 'PREFILTER',
      });
      continue;
    }

    const matchedTechnology = technologies.find((tech) => matchesTerm(title, tech));
    if (matchedTechnology) {
      rejected.push({
        jobId: job.id,
        reason: `title matches excluded technology "${matchedTechnology}"`,
        reasonCategory: 'PREFILTER',
      });
      continue;
    }

    // A NULL company never matches, whatever the profile excludes — there is nothing to
    // compare against, and normalize.ts makes no promise this field is ever populated.
    if (job.company) {
      const company = job.company.toLowerCase();
      const matchedCompany = companies.find((excluded) => matchesTerm(company, excluded));
      if (matchedCompany) {
        rejected.push({
          jobId: job.id,
          reason: `company matches excluded company "${matchedCompany}"`,
          reasonCategory: 'PREFILTER',
        });
        continue;
      }
    }

    // Same reasoning as company, immediately above: a NULL location is never a match.
    if (job.location) {
      const location = job.location.toLowerCase();
      const matchedLocation = locations.find((excluded) => matchesTerm(location, excluded));
      if (matchedLocation) {
        rejected.push({
          jobId: job.id,
          reason: `location matches excluded location "${matchedLocation}"`,
          reasonCategory: 'PREFILTER',
        });
        continue;
      }
    }

    // Empty profile.workModes means no preference at all — nothing to compare against, so
    // every job passes this check regardless of its own workMode. A NULL job.workMode is
    // never rejected either, whatever the profile asks for: see this function's own doc
    // comment for why an unknown value goes to the scorer instead of being guessed at here.
    const jobWorkMode = job.workMode ?? null;
    if (workModes.length > 0 && jobWorkMode !== null && !workModes.includes(jobWorkMode)) {
      rejected.push({
        jobId: job.id,
        reason: `Work mode ${jobWorkMode} is not in the profile's work modes (${workModes.join(', ')}).`,
        reasonCategory: 'WORK_MODE_MISMATCH',
      });
      continue;
    }

    kept.push(job);
  }

  return { kept, rejected };
}

export type ScoreOneOutcome =
  /** The verdict is persisted. `quotaExhausted` when the call that returned it also hit the wall. */
  | { status: 'scored'; passed: boolean; quotaExhausted: boolean }
  | { status: 'quota_exhausted' }
  | { status: 'aborted' }
  | { status: 'failed'; error: unknown };

export interface ScoreOneDeps {
  scorer: JobScorer;
  profile: CandidateProfile;
  /** Persists one verdict; resolves to whether the job passed. */
  persist(result: ScoreResult): Promise<boolean>;
  events: PipelineEvents;
  postingKey: string;
  /** Owner of the events this call emits. */
  userId?: string;
  /** Which scoring slot runs the call, 0..N-1; the live view draws one machine per slot. */
  slot: number;
  log: Logger;
  signal?: AbortSignal;
}

/**
 * Scores one job in its own call, persisting and announcing the verdict the moment it
 * returns. A verdict attached to a thrown error was paid for, so it is kept. Without a
 * verdict the job gets SCORING_FAILED; putting it back in the queue is the caller's job.
 */
export async function scoreOneJob(job: ScorableJob, deps: ScoreOneDeps): Promise<ScoreOneOutcome> {
  const { scorer, profile, events, postingKey, userId, slot, log, signal } = deps;
  const failed = (reason: string) =>
    events.emit({
      type: 'SCORING_FAILED',
      postingKey,
      userId,
      jobId: job.id,
      payload: { reason, slot },
    });

  await events.emit({
    type: 'SCORING_STARTED',
    postingKey,
    userId,
    jobId: job.id,
    payload: { slot },
  });

  let results: ScoreResult[];
  let callError: unknown = null;
  try {
    results = await scorer.scoreBatch([job], profile, { signal });
  } catch (error) {
    callError = error;
    results = partialResultsOf(error) ?? [];
  }

  const quotaExhausted = callError instanceof QuotaExhaustedError;
  const result = results.find((candidate) => candidate.jobId === job.id);
  if (!result) {
    if (signal?.aborted) {
      await failed('interrupted');
      return { status: 'aborted' };
    }
    if (quotaExhausted) {
      await failed('quota_exhausted');
      return { status: 'quota_exhausted' };
    }
    await failed('error');
    return { status: 'failed', error: callError ?? new Error('the scorer returned no verdict') };
  }

  let passed: boolean;
  try {
    passed = await deps.persist(result);
  } catch (error) {
    log.error('failed to persist a scoring verdict', { jobId: job.id, error });
    await failed('persist_failed');
    return { status: 'failed', error };
  }

  await events.emit({
    type: 'SCORED',
    postingKey,
    userId,
    jobId: job.id,
    payload: {
      score: result.score,
      decision: result.decision,
      status: passed ? 'PASSED' : 'REJECTED',
      slot,
    },
  });
  return { status: 'scored', passed, quotaExhausted };
}

/**
 * Whether a scorer's verdict clears the bar to become PASSED — not just what the model
 * itself decided.
 *
 * Pulled out as its own pure, exported function specifically to pin one guarantee by test
 * (score.test.ts): decision REJECT can never yield PASSED, whatever score comes with it.
 * The HYBRID job that leaked under the v2 prompt had decision PASS with score 75 — that
 * was a PROMPT problem (see scoring/prompt.ts's v3 work-mode rule), not a status-derivation
 * one, and this function is what proves the second half was never the bug: a REJECT with
 * score 100 is exactly as unpassable as a REJECT with score 0.
 */
export function isPassingVerdict(decision: Decision, score: number, minimumScore: number): boolean {
  return decision === 'PASS' && score >= minimumScore;
}

/**
 * Writes one JobScore and repoints UserJob.currentScoreId, exactly the pattern JobScore's own
 * schema comment describes: "re-scoring INSERTS a new row and repoints
 * UserJob.currentScoreId; it never updates." One transaction per job for the same reason
 * persist.ts uses one per posting — a bad row costs that job, not the whole batch.
 *
 * Returns whether the job passed, so the caller can update totals without re-deriving the
 * threshold check. Exported so a one-off re-score outside a normal run
 * writes a verdict through the exact same path the scoring worker uses —
 * including on a job that is already PASSED: nothing here reads or branches on the job's
 * current status, so re-scoring an existing PASS is already supported, no schema change
 * needed. JobScore stays append-only (INSERT, never UPDATE) either way.
 */
export async function persistScoreResult(
  result: ScoreResult,
  candidateProfileId: string,
  scorer: JobScorer,
  minimumScore: number,
  userJobId: string,
): Promise<boolean> {
  const passed = isPassingVerdict(result.decision, result.score, minimumScore);

  await prisma.$transaction(async (tx) => {
    const score = await tx.jobScore.create({
      data: {
        jobId: result.jobId,
        userJobId,
        candidateProfileId,
        score: result.score,
        decision: result.decision,
        reasonCategory: result.reasonCategory,
        reason: result.reason,
        breakdownSkills: result.breakdown?.skills ?? null,
        breakdownExperience: result.breakdown?.experience ?? null,
        breakdownRemote: result.breakdown?.remote ?? null,
        breakdownSalary: result.breakdown?.salary ?? null,
        matchingSkills: result.matchingSkills ?? [],
        missingSkills: result.missingSkills ?? [],
        summary: result.summary ?? null,
        cvRole: result.cvRole ?? null,
        cvReason: result.cvReason ?? null,
        provider: scorer.provider,
        model: scorer.model,
        promptVersion: scorer.promptVersion,
      },
    });

    await tx.userJob.update({
      where: { id: userJobId },
      data: {
        currentScoreId: score.id,
        score: result.score,
        decision: result.decision,
        status: passed ? 'PASSED' : 'REJECTED',
        scoringLeaseUntil: null,
      },
    });
  });

  return passed;
}

/**
 * Persists a prefiltered job exactly like a scored one — a JobScore row, decision REJECT —
 * never EXCLUDED_ROLE or EXCLUDED_TECHNOLOGY for a title match, even though that is what
 * actually matched: it stays reasonCategory PREFILTER instead. RejectionCategory.PREFILTER
 * exists precisely so a pre-LLM rejection stays distinguishable from the model's own
 * verdict: the schema comment calls this "persisted anyway, to audit false negatives" —
 * losing that distinction would make it impossible to tell a bad prefilter rule from a bad
 * model call later.
 *
 * A work-mode rejection is the one exception: it persists as WORK_MODE_MISMATCH, not
 * PREFILTER, because applyPrefilter already set rejection.reasonCategory to the specific
 * category worth auditing separately — unlike an excluded title, "known work mode the
 * profile did not ask for" is exactly the category a human would want to filter run logs
 * by, not a bucket that also needs the free-text reason opened to know what happened.
 *
 * Exported so a one-off script persists a
 * work-mode rejection through this exact path instead of duplicating the write.
 */
export async function persistPrefilterRejections(
  rejections: UserPrefilterRejection[],
  candidateProfileId: string,
  signal?: AbortSignal,
): Promise<void> {
  for (const rejection of rejections) {
    if (signal?.aborted) throw new Error('aborted');

    await prisma.$transaction(async (tx) => {
      const score = await tx.jobScore.create({
        data: {
          jobId: rejection.jobId,
          userJobId: rejection.userJobId,
          candidateProfileId,
          score: 0,
          decision: 'REJECT',
          reasonCategory: rejection.reasonCategory,
          reason: rejection.reason,
          provider: 'prefilter',
          model: 'n/a',
          promptVersion: 'n/a',
        },
      });

      await tx.userJob.update({
        where: { id: rejection.userJobId },
        data: {
          currentScoreId: score.id,
          score: 0,
          decision: 'REJECT',
          status: 'REJECTED',
          scoringLeaseUntil: null,
        },
      });
    });
  }
}
