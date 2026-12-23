import type { Prisma } from './generated/client';
import { WorkMode } from './generated/enums';

/**
 * What a CV import proposes for a CandidateProfile. Column fields keep the column's name
 * and type; `distilled` holds what the scorer needs and no column can. Unknown is null or
 * an empty list, never a guess.
 */
export const SKILL_LEVELS = ['expert', 'strong', 'working', 'familiar'] as const;
export type SkillLevel = (typeof SKILL_LEVELS)[number];
export const MAX_HIGHLIGHTS = 5;
/** The candidate's career level. Job.seniority keeps LinkedIn's posting taxonomy instead. */
export const CANDIDATE_LEVELS = ['JUNIOR', 'SEMI_SENIOR', 'SENIOR', 'STAFF', 'LEAD'] as const;
export type CandidateLevel = (typeof CANDIDATE_LEVELS)[number];

export interface DistilledSkill {
  name: string;
  years: number | null;
  level: SkillLevel;
}

export interface DistilledProfile {
  skills: DistilledSkill[];
  highlights: string[];
  fundamentals: string[];
  domains: string[];
  seniority: CandidateLevel | null;
  leadership: string | null;
}

export interface ProfileProposal {
  name: string | null;
  summary: string | null;
  yearsExperience: number | null;
  preferredRoles: string[];
  preferredLocations: string[];
  workModes: WorkMode[];
  languages: string[];
  /** Same shape as CandidateProfile.skills: category -> skill names. */
  skills: Record<string, string[]>;
  salaryMin: number | null;
  salaryCurrency: string | null;
  distilled: DistilledProfile;
}

export function profileColumns(proposal: ProfileProposal) {
  return {
    summary: proposal.summary,
    yearsExperience: proposal.yearsExperience,
    preferredRoles: proposal.preferredRoles,
    preferredLocations: proposal.preferredLocations,
    workModes: proposal.workModes,
    languages: proposal.languages,
    skills: proposal.skills as Prisma.InputJsonObject,
    salaryMin: proposal.salaryMin,
    salaryCurrency: proposal.salaryCurrency,
    distilled: proposal.distilled as unknown as Prisma.InputJsonObject,
  };
}

export type Validated<T> = { ok: true; value: T } | { ok: false; error: string };

class Invalid extends Error {}

function fail(path: string, expected: string): never {
  throw new Invalid(`${path}: expected ${expected}`);
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(path, 'an object');
  return value as Record<string, unknown>;
}

function optionalText(value: unknown, path: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') fail(path, 'a string or null');
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function texts(value: unknown, path: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(path, 'an array of strings');
  const items = value.map((item, index) => {
    if (typeof item !== 'string') fail(`${path}[${index}]`, 'a string');
    return item.trim();
  });
  return [...new Set(items.filter((item) => item.length > 0))];
}

function optionalCount(value: unknown, path: string): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    fail(path, 'a non-negative integer or null');
  }
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], path: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    fail(path, `one of ${allowed.join(', ')}`);
  }
  return value as T;
}

const WORK_MODES = Object.values(WorkMode);

function distilledFrom(value: unknown, path: string): DistilledProfile {
  const raw = record(value, path);
  if (raw.skills !== undefined && !Array.isArray(raw.skills)) fail(`${path}.skills`, 'an array');
  const skills = ((raw.skills as unknown[] | undefined) ?? []).map((entry, index) => {
    const skillPath = `${path}.skills[${index}]`;
    const skill = record(entry, skillPath);
    const name =
      optionalText(skill.name, `${skillPath}.name`) ?? fail(`${skillPath}.name`, 'a name');
    return {
      name,
      years: optionalCount(skill.years, `${skillPath}.years`),
      level: oneOf(skill.level, SKILL_LEVELS, `${skillPath}.level`),
    };
  });

  return {
    skills,
    highlights: texts(raw.highlights, `${path}.highlights`).slice(0, MAX_HIGHLIGHTS),
    fundamentals: texts(raw.fundamentals, `${path}.fundamentals`),
    domains: texts(raw.domains, `${path}.domains`),
    seniority:
      raw.seniority === null || raw.seniority === undefined
        ? null
        : oneOf(raw.seniority, CANDIDATE_LEVELS, `${path}.seniority`),
    leadership: optionalText(raw.leadership, `${path}.leadership`),
  };
}

function guard<T>(build: () => T): Validated<T> {
  try {
    return { ok: true, value: build() };
  } catch (error) {
    if (error instanceof Invalid) return { ok: false, error: error.message };
    throw error;
  }
}

/** Checks every field's type and normalizes text (trimmed, deduped, blanks dropped). */
export function validateDistilledProfile(value: unknown): Validated<DistilledProfile> {
  return guard(() => distilledFrom(value, 'distilled'));
}

export function validateProfileProposal(value: unknown): Validated<ProfileProposal> {
  return guard(() => {
    const raw = record(value, 'proposal');
    const skills: Record<string, string[]> = {};
    for (const [category, names] of Object.entries(record(raw.skills ?? {}, 'skills'))) {
      const key = category.trim();
      const list = texts(names, `skills.${category}`);
      if (key.length > 0 && list.length > 0) skills[key] = list;
    }
    const workModes = texts(raw.workModes, 'workModes').map((mode, index) =>
      oneOf(mode, WORK_MODES, `workModes[${index}]`),
    );

    return {
      name: optionalText(raw.name, 'name'),
      summary: optionalText(raw.summary, 'summary'),
      yearsExperience: optionalCount(raw.yearsExperience, 'yearsExperience'),
      preferredRoles: texts(raw.preferredRoles, 'preferredRoles'),
      preferredLocations: texts(raw.preferredLocations, 'preferredLocations'),
      workModes,
      languages: texts(raw.languages, 'languages'),
      skills,
      salaryMin: optionalCount(raw.salaryMin, 'salaryMin'),
      salaryCurrency: optionalText(raw.salaryCurrency, 'salaryCurrency'),
      distilled: distilledFrom(raw.distilled ?? {}, 'distilled'),
    };
  });
}
