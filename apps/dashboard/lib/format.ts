import type { SourceName, WorkMode } from '@jobs-finder/database';

/**
 * Presentation of values the pipeline could not parse.
 *
 * Salary is unknown on most postings and work mode on roughly two out of three. PRODUCT.md
 * is explicit that a field that could not be parsed is null and never a guess, so the
 * interface states the absence rather than hiding the column or printing a zero — a
 * pipeline that reports honestly deserves a UI that does the same.
 */

const AMOUNT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

/**
 * Fixed locale and UTC on purpose. These strings are produced on the server and hydrated
 * on the client; anything that reads the viewer's locale or clock renders differently on
 * the two sides and React replaces the row.
 */
const TIMESTAMP = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function formatTimestamp(value: Date): string {
  return `${TIMESTAMP.format(value)} UTC`;
}

export function formatSalary(
  min: number | null,
  max: number | null,
  currency: string | null,
): string {
  if (min === null && max === null) return 'Salary not stated';

  const unit = currency ? `${currency} ` : '';
  if (min !== null && max !== null) return `${unit}${AMOUNT.format(min)}–${AMOUNT.format(max)}`;
  if (min !== null) return `From ${unit}${AMOUNT.format(min)}`;
  return `Up to ${unit}${AMOUNT.format(max as number)}`;
}

const WORK_MODES: Record<WorkMode, string> = {
  ONSITE: 'On-site',
  REMOTE: 'Remote',
  HYBRID: 'Hybrid',
};

export function formatWorkMode(mode: WorkMode | null): string {
  return mode === null ? 'Work mode not stated' : WORK_MODES[mode];
}

export function formatLocation(location: string | null): string {
  return location ?? 'Location not stated';
}

const SOURCES: Record<SourceName, string> = {
  LINKEDIN: 'LinkedIn',
  SOMEWHERE: 'Somewhere',
  GETONBOARD: 'Get on Board',
  ATS: 'ATS boards',
  HOWDY: 'Howdy',
  STRIDER: 'Strider',
};

export function formatSource(source: SourceName): string {
  return SOURCES[source];
}

/**
 * "All sources" is real UI text, not a fallback for missing data — `ExecutionRun.source` is
 * genuinely nullable, and a run scoped to every enabled query deserves to say so plainly
 * rather than print a blank cell.
 */
export function formatRunScope(source: SourceName | null): string {
  return source === null ? 'All sources' : formatSource(source);
}

/**
 * `TECHNOLOGY_MISMATCH` reads as "Technology mismatch". Written as a transform rather than
 * a table because RejectionCategory grows with the prompt, and a table that falls behind
 * would print the raw enum at exactly the moment a new category needed explaining.
 */
export function formatEnumLabel(value: string): string {
  const words = value.toLowerCase().split('_');
  const [first, ...rest] = words;
  if (first === undefined) return value;
  return [first.charAt(0).toUpperCase() + first.slice(1), ...rest].join(' ');
}

/**
 * A run's elapsed or total time, in a compact human form: `12s`, `3m 45s`, `1h 20m`. Rounds
 * down to the last whole unit instead of carrying seconds into the hour column — a run's
 * duration is read at a glance on a list, not audited to the second.
 */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;

  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  if (minutes < 60) return `${minutes}m ${remainingSeconds}s`;

  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return `${hours}h ${remainingMinutes}m`;
}
