import type { EmploymentType, SearchQuery, Seniority, WorkMode } from '@jobs-finder/database';
import type { JobSource, RawJob } from '../sources/types';

/**
 * Turns each source's raw output into the shape the Job model expects, and applies the
 * criteria the source could not push down to the provider.
 *
 * The rule that governs every function here: a field that cannot be parsed becomes null,
 * never a guess. A wrong salary is worse than a missing one — scoring consumes it, and
 * nothing downstream can tell an invented value from a real one.
 */

export interface NormalizedJob {
  externalJobId: string;
  sourceUrl: string;
  applicationUrl: string | null;

  title: string;
  company: string;
  location: string | null;
  description: string | null;

  // Null, never undefined. A normalized field has exactly two states — known, or known to
  // be unknown — and collapsing both absences into one keeps every consumer from having
  // to handle the difference.
  workMode: WorkMode | null;
  seniority: Seniority | null;
  employmentType: EmploymentType | null;

  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;

  publishedAt: Date | null;
  /** True only when the source gave positive evidence of closure (see RawJob.closed). */
  closed: boolean;
  raw: Record<string, unknown>;
}

/** Collapses whitespace and drops empties, so "  " never becomes a stored value. */
function clean(value: string | undefined | null): string | null {
  const trimmed = value?.replace(/\s+/g, ' ').trim();
  return trimmed ? trimmed : null;
}

function cleanLines(value: string | undefined | null): string | null {
  const trimmed = value
    ?.replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return trimmed ? trimmed : null;
}

const CURRENCY_BY_SYMBOL: Record<string, string> = {
  $: 'USD',
  '€': 'EUR',
  '£': 'GBP',
  R$: 'BRL',
  US$: 'USD',
  AR$: 'ARS',
  MX$: 'MXN',
};

/** Multipliers that turn a stated period into a yearly figure. */
const PERIOD_MULTIPLIER: Record<string, number> = {
  hour: 1_920, // 40h/week × 48 weeks
  hr: 1_920,
  hora: 1_920,
  month: 12,
  mo: 12,
  mes: 12,
  year: 1,
  yr: 1,
  año: 1,
  anual: 1,
};

export interface ParsedSalary {
  min: number | null;
  max: number | null;
  currency: string | null;
}

/**
 * Extracts a yearly salary range from free text.
 *
 * Deliberately conservative: it only accepts text that states a currency AND at least one
 * number with a magnitude that looks like pay. Job descriptions are full of numbers —
 * years of experience, team sizes, founding dates — and a parser that grabs any of them
 * produces a confidently wrong salary, which is the one outcome worth avoiding.
 *
 * Returns nulls whenever the text is ambiguous.
 */
export function parseSalary(text: string | null): ParsedSalary {
  const empty: ParsedSalary = { min: null, max: null, currency: null };
  if (!text) return empty;

  const symbols = Object.keys(CURRENCY_BY_SYMBOL)
    .map((symbol) => symbol.replace(/[$]/g, '\\$'))
    .join('|');
  const pattern = new RegExp(
    `(${symbols}|USD|EUR|GBP|BRL|ARS|MXN)\\s?([\\d.,]+)\\s*(?:-|–|to|a)?\\s*(?:(${symbols}|USD|EUR|GBP|BRL|ARS|MXN)?\\s?([\\d.,]+))?\\s*(?:\\/|per|por)?\\s*(${Object.keys(PERIOD_MULTIPLIER).join('|')})?`,
    'i',
  );

  const match = pattern.exec(text);
  if (!match) return empty;

  const currency = CURRENCY_BY_SYMBOL[match[1] ?? ''] ?? match[1]?.toUpperCase() ?? null;

  const toNumber = (value: string | undefined): number | null => {
    if (!value) return null;
    // "120,000" and "120.000" both mean 120000; the last separator is only decimal when
    // it is followed by exactly two digits.
    const normalized = /[.,]\d{2}$/.test(value)
      ? value.replace(/[.,](?=\d{3})/g, '').replace(',', '.')
      : value.replace(/[.,]/g, '');
    const parsed = Number.parseFloat(normalized);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const multiplier = PERIOD_MULTIPLIER[match[5]?.toLowerCase() ?? ''] ?? 1;
  const first = toNumber(match[2]);
  const second = toNumber(match[4]);

  const scale = (value: number | null): number | null =>
    value === null ? null : Math.round(value * multiplier);

  const min = scale(first);
  const max = scale(second) ?? min;

  // A currency with no amount is not a partial answer, it is noise: the parser found
  // "ARS" somewhere in the prose and nothing else. Storing it alone produced jobs with
  // salaryCurrency set and both bounds null, which tells the scorer nothing and looks
  // like data.
  if (min === null) return empty;

  // Anything below this is a number that happened to sit next to a currency symbol, not
  // a salary. Better to report nothing than to report noise.
  const PLAUSIBLE_YEARLY_FLOOR = 1_000;
  if (min < PLAUSIBLE_YEARLY_FLOOR) return empty;

  return { min, max, currency };
}

export function normalize(job: RawJob): NormalizedJob {
  const salary =
    job.salaryMin !== undefined
      ? {
          min: job.salaryMin,
          max: job.salaryMax ?? job.salaryMin,
          currency: job.salaryCurrency ?? null,
        }
      : parseSalary(clean(job.description));

  return {
    externalJobId: job.externalJobId,
    sourceUrl: job.sourceUrl,
    applicationUrl: clean(job.applicationUrl),
    title: clean(job.title) ?? job.title,
    company: clean(job.company) ?? job.company,
    location: clean(job.location),
    description: cleanLines(job.description),
    workMode: job.workMode ?? null,
    seniority: job.seniority ?? null,
    employmentType: job.employmentType ?? null,
    salaryMin: salary.min,
    salaryMax: salary.max,
    salaryCurrency: salary.currency,
    publishedAt: job.publishedAt ?? null,
    closed: job.closed ?? false,
    raw: job.raw,
  };
}

export interface FilterOutcome {
  kept: NormalizedJob[];
  /** How many each criterion removed, for the run log. Silent filtering is not allowed. */
  removedBy: Record<string, number>;
}

/**
 * The first pipeline-applied criterion of `query` the posting fails, or null when it passes.
 * Rule 2 (work mode) is deliberately absent, see applyPipelineCriteria.
 */
export function criteriaVerdict(
  job: Pick<NormalizedJob, 'seniority' | 'employmentType'>,
  query: SearchQuery,
  source: JobSource,
): string | null {
  // Rule 1: only postings whose seniority is known can fail this test.
  if (!source.pushdown.seniorities && query.seniorities.length > 0) {
    if (job.seniority !== null && !query.seniorities.includes(job.seniority)) return 'seniority';
  }
  if (!source.pushdown.employmentTypes && query.employmentTypes.length > 0) {
    if (job.employmentType !== null && !query.employmentTypes.includes(job.employmentType)) {
      return 'employmentType';
    }
  }
  return null;
}

/**
 * Applies the criteria the source could not push down to the provider.
 *
 * Two rules, both learned from measuring real coverage:
 *
 *   1. A NULL VALUE NEVER EXCLUDES. A criterion filters only postings where the field is
 *      actually known. Absence of evidence is not evidence of mismatch — `seniority` is
 *      missing on a fifth to a half of LinkedIn postings depending on the hour, and
 *      excluding those would discard real matches for a reason nobody could see.
 *
 *   2. `workMode` IS NEVER FILTERED HERE, AT DISCOVERY TIME. LinkedIn does not expose it
 *      on the guest surface at all; the ~20% we have comes from a title heuristic, so
 *      filtering on it this early would drop four out of five postings, including remote
 *      jobs that simply do not say so in the title. A NULL workMode goes to the scorer
 *      instead, which reads the full description — where modality usually IS stated — and
 *      weighs it against the candidate profile.
 *
 *      A KNOWN workMode is a different story: pipeline/score.ts's prefilter rejects a job
 *      whose workMode is set and not in the profile's workModes before it ever reaches the
 *      LLM (WORK_MODE_MISMATCH), for free and with no LLM call spent proving what was
 *      already on the row. So workMode is not filtered by this function, but it is not
 *      unfiltered end to end either — the enforcement just waits for the one signal
 *      (source hydration, not discovery-time criteria) trustworthy enough to act on.
 */
export function applyPipelineCriteria(
  jobs: NormalizedJob[],
  query: SearchQuery,
  source: JobSource,
): FilterOutcome {
  const removedBy: Record<string, number> = {};
  const reject = (criterion: string): false => {
    removedBy[criterion] = (removedBy[criterion] ?? 0) + 1;
    return false;
  };

  const kept = jobs.filter((job) => {
    const reason = criteriaVerdict(job, query, source);
    if (reason) return reject(reason);
    return true;
  });

  return { kept, removedBy };
}

/** Work modes the query asked for, passed to the scorer as a preference rather than a filter. */
export function workModePreference(query: SearchQuery): WorkMode[] {
  return query.workModes;
}
