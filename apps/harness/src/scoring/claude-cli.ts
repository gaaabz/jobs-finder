import type {
  CandidateProfile,
  Decision,
  DistilledProfile,
  RejectionCategory,
} from '@jobs-finder/database';
import {
  Decision as DecisionValues,
  RejectionCategory as RejectionCategoryValues,
  validateDistilledProfile,
} from '@jobs-finder/database';
import { logger } from '../lib/logger';
import type { CandidateProfileForPrompt, KeyedJob } from './prompt';
import { buildPrompt } from './prompt';
import type { ScorableJob, ScoreBreakdown, ScoreResult } from './types';

const VALID_DECISIONS = new Set<string>(Object.values(DecisionValues));
const VALID_CATEGORIES = new Set<string>(Object.values(RejectionCategoryValues));

interface ValidatedResult {
  key: string;
  score: number;
  decision: Decision;
  reason: string;
  reasonCategory: RejectionCategory | null;
  breakdown: ScoreBreakdown | null;
  matchingSkills: string[];
  missingSkills: string[];
  summary: string | null;
}

function parseAxis(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100
    ? value
    : null;
}

/** A malformed breakdown is dropped, not the verdict: the score itself is still valid. */
function parseBreakdown(value: unknown): ScoreBreakdown | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const breakdown = {
    skills: parseAxis(raw.skills),
    experience: parseAxis(raw.experience),
    remote: parseAxis(raw.remote),
    salary: parseAxis(raw.salary),
  };
  return Object.values(breakdown).every((axis) => axis === null) ? null : breakdown;
}

function parseSkills(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const skills = value
    .filter((skill): skill is string => typeof skill === 'string')
    .map((skill) => skill.trim())
    .filter((skill) => skill.length > 0);
  return [...new Set(skills)];
}

function parseSummary(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Validates one raw result object against the batch it claims to belong to.
 *
 * Returns null for anything unsalvageable — the caller drops it with a warning rather than
 * persisting an invented score. `validKeys` is scoped to the current chunk, not the whole
 * job list: a key that belonged to a different invocation is exactly as untrustworthy as
 * one that never existed, because nothing ties the model's answer in THIS invocation to a
 * job it was never shown.
 */
export function validateResult(
  raw: unknown,
  validKeys: ReadonlySet<string>,
): ValidatedResult | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const candidate = raw as Record<string, unknown>;

  const { key, score, decision, reasonCategory } = candidate;
  const reason = parseSummary(candidate.reason) ?? parseSummary(candidate.summary);

  if (typeof key !== 'string' || !validKeys.has(key)) return null;
  if (typeof score !== 'number' || !Number.isInteger(score) || score < 0 || score > 100) {
    return null;
  }
  if (typeof decision !== 'string' || !VALID_DECISIONS.has(decision)) return null;
  if (reason === null) return null;

  // Rule from the contract in types.ts: PASS never carries a category, REJECT always does.
  // A REJECT missing one is not thrown away — the model simply skipped a field the schema
  // asked for, and OTHER records that honestly rather than inventing specificity.
  let category: RejectionCategory | null;
  if (decision === 'PASS') {
    category = null;
  } else if (reasonCategory === null || reasonCategory === undefined) {
    category = 'OTHER';
  } else if (typeof reasonCategory === 'string' && VALID_CATEGORIES.has(reasonCategory)) {
    category = reasonCategory as RejectionCategory;
  } else {
    return null;
  }

  return {
    key,
    score,
    decision: decision as Decision,
    reason,
    reasonCategory: category,
    breakdown: parseBreakdown(candidate.breakdown),
    matchingSkills: parseSkills(candidate.matchingSkills),
    missingSkills: parseSkills(candidate.missingSkills),
    summary: parseSummary(candidate.summary),
  };
}

export function toPromptProfile(profile: CandidateProfile): CandidateProfileForPrompt {
  return {
    name: profile.name,
    summary: profile.summary,
    yearsExperience: profile.yearsExperience,
    preferredRoles: profile.preferredRoles,
    preferredLocations: profile.preferredLocations,
    workModes: profile.workModes,
    languages: profile.languages,
    salaryMin: profile.salaryMin,
    salaryCurrency: profile.salaryCurrency,
    distilled: readDistilled(profile.distilled),
  };
}

/** A stored value that no longer validates is left out of the prompt rather than half-rendered. */
function readDistilled(value: unknown): DistilledProfile | null {
  if (value === null || value === undefined) return null;
  const parsed = validateDistilledProfile(value);
  if (!parsed.ok) {
    logger.warn('ignoring an invalid distilled profile', { error: parsed.error });
    return null;
  }
  return parsed.value;
}

/** One job per prompt: no verdict is anchored on the other postings in the same call. */
export function promptForJob(
  job: ScorableJob,
  profile: CandidateProfile,
  cvText: string | null = null,
): string {
  return buildPrompt([{ key: job.id, job }], { ...toPromptProfile(profile), cvText });
}

/**
 * Matches raw model output back to the jobs it was asked about, by `key` — never by
 * array position. The schema does not promise the model preserves input order, and testing
 * against real batches confirmed it doesn't reliably: nothing here may assume result[i]
 * answers batch[i]. Extracted from parseResults so batching/correlation is testable without
 * spawning the CLI (see score-batching in claude-cli.test.ts).
 */
export function correlateResults(rawResults: unknown[], batch: KeyedJob[]): ScoreResult[] {
  const validKeys = new Set(batch.map((entry) => entry.key));
  const jobsByKey = new Map(batch.map((entry) => [entry.key, entry.job]));
  const results: ScoreResult[] = [];

  for (const raw of rawResults) {
    const validated = validateResult(raw, validKeys);
    if (!validated) {
      logger.warn('discarding an unvalidated scoring result', { raw });
      continue;
    }

    const job = jobsByKey.get(validated.key);
    // Unreachable given validKeys already filtered on this exact map's keys, but keeps
    // the lookup total instead of trusting a non-null assertion.
    if (!job) continue;

    results.push({
      jobId: job.id,
      score: validated.score,
      decision: validated.decision,
      reason: validated.reason,
      reasonCategory: validated.reasonCategory,
      breakdown: validated.breakdown,
      matchingSkills: validated.matchingSkills,
      missingSkills: validated.missingSkills,
      summary: validated.summary,
    });
  }

  return results;
}
