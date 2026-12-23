import type { RunStatus, SearchQuery, SourceName } from '@jobs-finder/database';

export interface ResolvedRunQueries {
  eligible: SearchQuery[];
  unmatchedSources: SourceName[];
  /** True when queries matched the run's scope but the source switch turned all of them off. */
  allSourcesDisabled: boolean;
}

/**
 * Selects the queries one run may execute.
 *
 * `scope` is the run's own `source`, read at claim time: NULL means "every enabled query"
 * (the legacy behavior, unchanged) and a value restricts execution to that source.
 * `registeredSources` is the caller's single source of truth for what this harness actually
 * implements — orchestrator.ts derives it from `SOURCES.map((s) => s.name)`, so there is no
 * second list to drift out of sync. `unmatchedSources` names every distinct source in the
 * eligible set that is not in `registeredSources`, so the caller can warn visibly instead of
 * skipping it in silence.
 *
 * `enabledSources` is AppSettings' source switch; it applies to every run, and `scope`
 * narrows it further.
 *
 * Pure — the caller passes already-enabled queries and owns all I/O.
 */
export function resolveRunQueries(
  queries: SearchQuery[],
  scope: SourceName | null,
  registeredSources: readonly SourceName[],
  enabledSources: readonly SourceName[],
): ResolvedRunQueries {
  const scoped = scope === null ? queries : queries.filter((query) => query.source === scope);
  const eligible = scoped.filter((query) => enabledSources.includes(query.source));

  const registered = new Set<SourceName>(registeredSources);
  const unmatched = new Set<SourceName>();
  for (const query of eligible) {
    if (!registered.has(query.source)) unmatched.add(query.source);
  }

  return {
    eligible,
    unmatchedSources: [...unmatched],
    allSourcesDisabled: scoped.length > 0 && eligible.length === 0,
  };
}

export interface RunOutcomeInput {
  /** Scope-eligible queries the run claimed. 0 is the scoring-only run, never a failure. */
  eligibleCount: number;
  /** Distinct eligible sources with no registered implementation. */
  unmatchedSources: SourceName[];
  /** Registered source/query executions that completed without throwing. */
  succeeded: number;
  /** Registered source/query executions that threw. */
  failed: number;
  /** Of `succeeded`, how many fell back to a degraded strategy. */
  degraded: number;
  /** Scoring ran out of subscription quota before finishing. */
  quotaExhausted: boolean;
  /** Scoring stopped early on a non-quota failure but kept its completed verdicts. */
  interrupted: boolean;
  /** The user stopped the run. Wins over every other rule. */
  cancelled?: boolean;
}

export interface RunOutcome {
  status: RunStatus;
  error: string | null;
}

/**
 * Turns a run's execution counters into its terminal status and error.
 *
 * The fail-loud rule: queries were eligible for this run's scope, yet none reached a
 * registered source. That is a FAILED run naming the source(s), never a silent success and
 * never a FAILED whose error is null — the run history is the only place a missing or
 * mis-scoped source becomes visible, so it has to say which one.
 *
 * Everything else preserves the original derivation: zero eligible queries is a scoring-
 * only run (not a failure), any failed/degraded source or any scoring shortfall is
 * PARTIAL_SUCCESS, and a clean run is SUCCESS.
 */
export function deriveRunOutcome(input: RunOutcomeInput): RunOutcome {
  const { eligibleCount, unmatchedSources, succeeded, failed } = input;
  const matchedCount = succeeded + failed;

  if (input.cancelled) return { status: 'CANCELLED', error: null };

  if (eligibleCount > 0 && matchedCount === 0) {
    return { status: 'FAILED', error: zeroMatchError(unmatchedSources) };
  }

  if (eligibleCount > 0 && succeeded === 0) {
    return {
      status: 'FAILED',
      error: `all ${failed} matched source execution(s) failed; see each SourceExecution for the cause`,
    };
  }

  if (failed > 0 || input.degraded > 0 || input.quotaExhausted || input.interrupted) {
    return { status: 'PARTIAL_SUCCESS', error: null };
  }

  return { status: 'SUCCESS', error: null };
}

function zeroMatchError(unmatchedSources: SourceName[]): string {
  const base = 'no enabled SearchQuery matched a registered source';
  if (unmatchedSources.length === 0) return base;
  return `${base}; unmatched source(s): ${unmatchedSources.join(', ')}`;
}
