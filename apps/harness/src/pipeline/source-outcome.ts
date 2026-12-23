import type { RunStatus } from '@jobs-finder/database';

export interface SourceFailureOutcome {
  status: Extract<RunStatus, 'CANCELLED' | 'FAILED' | 'PARTIAL_SUCCESS'>;
  /** What the run derivation counts: a partial result still succeeded, with a degradation. */
  result: 'failed' | 'degraded';
}

/** The error text of a failed source, with the warnings its search had already raised. */
export function failureText(reason: string, warnings: string[]): string {
  return [reason, ...warnings].join('; ');
}

/** How a source execution ends when its search threw. Cancellation is decided first. */
export function sourceFailureOutcome(input: {
  cancelled: boolean;
  enqueued: number;
}): SourceFailureOutcome {
  if (input.cancelled) return { status: 'CANCELLED', result: 'failed' };
  if (input.enqueued > 0) return { status: 'PARTIAL_SUCCESS', result: 'degraded' };
  return { status: 'FAILED', result: 'failed' };
}
