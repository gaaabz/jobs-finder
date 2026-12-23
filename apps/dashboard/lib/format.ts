import type { JobStatus, SourceName, WorkMode } from '@jobs-finder/database';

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
const DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'UTC',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const TIMESTAMP = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  dateStyle: 'medium',
  timeStyle: 'short',
});

/** ISO-shaped `2026-09-08`, so a column of dates lines up under tabular figures. */
export function formatDay(value: Date): string {
  return DAY.format(value);
}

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

const STATUSES: Record<JobStatus, string> = {
  DISCOVERED: 'Discovered',
  SCORING_PENDING: 'Scoring pending',
  PASSED: 'Passed',
  REJECTED: 'Rejected',
  APPLIED: 'Applied',
  DISMISSED: 'Dismissed',
};

export function formatStatus(status: JobStatus): string {
  return STATUSES[status];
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

/** JobScore.provider values the two scorers actually write, plus the prefilter's shortcut. */
const SCORE_PROVIDERS: Record<string, string> = {
  'claude-cli': 'Claude (CLI)',
  'typesafe-jev': 'Jev (TypeSafe)',
  prefilter: 'Prefilter',
};

/** An unrecognized provider prints as-is rather than disappearing behind a fallback label. */
export function formatScoreProvider(provider: string): string {
  return SCORE_PROVIDERS[provider] ?? provider;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A posting counts as stale once it has outlived the default 7-day recency window,
 * regardless of which window the user currently has selected. This is descriptive, not a
 * second filter — "All" still shows it, just dimmed.
 */
const STALE_AFTER_DAYS = 7;

export interface JobAge {
  /** Short enough for a table cell: "today", "2d", "20d", or "Unknown" absent a date. */
  label: string;
  /** Full sentence for a title attribute: "Published 20 days ago", or the honest absence. */
  title: string;
  /**
   * True once the posting has outlived the default window. Always false for an unknown
   * date — a field the pipeline could not parse is never treated as evidence of age.
   */
  stale: boolean;
}

/**
 * How long ago a posting went live, computed against `now` rather than the client's clock
 * so the same instant is used for every row on the page.
 */
export function formatAge(publishedAt: Date | null, now: Date): JobAge {
  if (publishedAt === null) {
    return { label: 'Unknown', title: 'Published date unknown', stale: false };
  }

  const days = Math.max(0, Math.floor((now.getTime() - publishedAt.getTime()) / DAY_MS));
  if (days === 0) return { label: 'today', title: 'Published today', stale: false };

  return {
    label: `${days}d`,
    title: `Published ${days} day${days === 1 ? '' : 's'} ago`,
    stale: days > STALE_AFTER_DAYS,
  };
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
