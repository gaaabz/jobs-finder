import type { ProfileProposal } from '@jobs-finder/database';

/** One reviewable row. `salary` covers salaryMin and salaryCurrency together. */
export type FieldKey =
  | 'name'
  | 'summary'
  | 'yearsExperience'
  | 'seniority'
  | 'preferredRoles'
  | 'preferredLocations'
  | 'workModes'
  | 'languages'
  | 'salary'
  | 'skills'
  | 'skillDepth'
  | 'highlights'
  | 'fundamentals'
  | 'domains'
  | 'leadership';

interface FieldAccess {
  label: string;
  value(profile: ProfileProposal): unknown;
  isEmpty(profile: ProfileProposal): boolean;
  /** `target` with this field taken from `source`. */
  copy(target: ProfileProposal, source: ProfileProposal): ProfileProposal;
}

function column<K extends keyof ProfileProposal>(key: K, label: string): FieldAccess {
  return {
    label,
    value: (profile) => profile[key],
    isEmpty: (profile) => isBlank(profile[key]),
    copy: (target, source) => ({ ...target, [key]: source[key] }),
  };
}

function distilled<K extends keyof ProfileProposal['distilled']>(
  key: K,
  label: string,
): FieldAccess {
  return {
    label,
    value: (profile) => profile.distilled[key],
    isEmpty: (profile) => isBlank(profile.distilled[key]),
    copy: (target, source) => ({
      ...target,
      distilled: { ...target.distilled, [key]: source.distilled[key] },
    }),
  };
}

function isBlank(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

export const FIELDS: Record<FieldKey, FieldAccess> = {
  name: column('name', 'Name'),
  summary: column('summary', 'Summary'),
  yearsExperience: column('yearsExperience', 'Years of experience'),
  seniority: distilled('seniority', 'Level'),
  preferredRoles: column('preferredRoles', 'Preferred roles'),
  preferredLocations: column('preferredLocations', 'Preferred locations'),
  workModes: column('workModes', 'Work modes'),
  languages: column('languages', 'Languages'),
  salary: {
    label: 'Salary floor',
    value: (profile) => [profile.salaryMin, profile.salaryCurrency],
    isEmpty: (profile) => profile.salaryMin === null,
    copy: (target, source) => ({
      ...target,
      salaryMin: source.salaryMin,
      salaryCurrency: source.salaryCurrency,
    }),
  },
  skills: column('skills', 'Skills by category'),
  skillDepth: distilled('skills', 'Skill depth'),
  highlights: distilled('highlights', 'Highlights'),
  fundamentals: distilled('fundamentals', 'Fundamentals'),
  domains: distilled('domains', 'Domains'),
  leadership: distilled('leadership', 'Leadership'),
};

export const FIELD_KEYS = Object.keys(FIELDS) as FieldKey[];

/** What the user wants now, not facts about them: a CV value never replaces these by default. */
export const PREFERENCE_FIELDS: readonly FieldKey[] = [
  'preferredRoles',
  'preferredLocations',
  'workModes',
  'salary',
];

/** The name column is required, so it can never be cleared. */
export function canClear(key: FieldKey): boolean {
  return key !== 'name';
}

export const EMPTY_PROFILE: ProfileProposal = {
  name: null,
  summary: null,
  yearsExperience: null,
  preferredRoles: [],
  preferredLocations: [],
  workModes: [],
  languages: [],
  skills: {},
  salaryMin: null,
  salaryCurrency: null,
  distilled: {
    skills: [],
    highlights: [],
    fundamentals: [],
    domains: [],
    seniority: null,
    leadership: null,
  },
};

export function isFieldKey(value: unknown): value is FieldKey {
  return typeof value === 'string' && value in FIELDS;
}

export function sameField(key: FieldKey, a: ProfileProposal, b: ProfileProposal): boolean {
  return JSON.stringify(FIELDS[key].value(a)) === JSON.stringify(FIELDS[key].value(b));
}

/** Where the review starts: the CV fills what it states, except where it must not overwrite. */
export function initialDraft(
  proposal: ProfileProposal,
  current: ProfileProposal | null,
): ProfileProposal {
  if (current === null) return proposal;
  return FIELD_KEYS.reduce((draft, key) => {
    const field = FIELDS[key];
    if (field.isEmpty(current)) return draft;
    const keep = field.isEmpty(proposal) || key === 'summary' || PREFERENCE_FIELDS.includes(key);
    return keep ? field.copy(draft, current) : draft;
  }, proposal);
}

/**
 * The values to write. An empty value never replaces a non-empty one unless the user
 * cleared that field explicitly.
 */
export function mergeProposal(
  current: ProfileProposal | null,
  values: ProfileProposal,
  cleared: readonly FieldKey[],
): ProfileProposal {
  if (current === null) return values;
  return FIELD_KEYS.reduce((merged, key) => {
    const field = FIELDS[key];
    const clearing = canClear(key) && cleared.includes(key);
    return field.isEmpty(values) && !field.isEmpty(current) && !clearing
      ? field.copy(merged, current)
      : merged;
  }, values);
}

export interface MergeSummary {
  changed: FieldKey[];
  kept: FieldKey[];
  cleared: FieldKey[];
}

export function summarizeMerge(
  current: ProfileProposal | null,
  merged: ProfileProposal,
): MergeSummary {
  const summary: MergeSummary = { changed: [], kept: [], cleared: [] };
  for (const key of FIELD_KEYS) {
    const field = FIELDS[key];
    const before = current ?? EMPTY_PROFILE;
    if (sameField(key, before, merged)) summary.kept.push(key);
    else if (field.isEmpty(merged)) summary.cleared.push(key);
    else summary.changed.push(key);
  }
  return summary;
}
