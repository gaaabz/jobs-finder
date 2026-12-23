import 'server-only';
import {
  type DistilledProfile,
  type Prisma,
  type ProfileProposal,
  type Validated,
  validateDistilledProfile,
  validateProfileProposal,
} from '@jobs-finder/database';
import { prisma } from '@/lib/db';
import { EXCLUSION_KEYS, type ExclusionKey } from './types';

const COLUMN_KEYS = [
  'name',
  'summary',
  'yearsExperience',
  'preferredRoles',
  'preferredLocations',
  'workModes',
  'languages',
  'skills',
  'salaryMin',
  'salaryCurrency',
] as const;
type ColumnKey = (typeof COLUMN_KEYS)[number];

export type ProfilePatch = Partial<Omit<Pick<ProfileProposal, ColumnKey>, 'name'>> & {
  name?: string;
  distilled?: DistilledProfile;
} & Partial<Record<ExclusionKey, string[]>>;

const KNOWN_KEYS: readonly string[] = [...COLUMN_KEYS, 'distilled', ...EXCLUSION_KEYS];

function textList(value: unknown, key: string): Validated<string[]> {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    return { ok: false, error: `${key}: expected an array of strings` };
  }
  const items = (value as string[]).map((item) => item.trim()).filter((item) => item.length > 0);
  return { ok: true, value: [...new Set(items)] };
}

/** Checks only the fields present; absent fields are left out of the patch. */
export function validatePatch(input: unknown): Validated<ProfilePatch> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, error: 'patch: expected an object' };
  }
  const raw = input as Record<string, unknown>;
  const unknown = Object.keys(raw).filter((key) => !KNOWN_KEYS.includes(key));
  if (unknown.length > 0) return { ok: false, error: `${unknown[0]}: not an editable field` };

  const patch: ProfilePatch = {};
  const columns = Object.fromEntries(
    COLUMN_KEYS.filter((key) => key in raw).map((k) => [k, raw[k]]),
  );
  const validated = validateProfileProposal(columns);
  if (!validated.ok) return validated;
  for (const key of COLUMN_KEYS) {
    if (key in raw) Object.assign(patch, { [key]: validated.value[key] });
  }
  if ('name' in raw && validated.value.name === null) {
    return { ok: false, error: 'name: expected a name' };
  }

  if ('distilled' in raw) {
    const distilled = validateDistilledProfile(raw.distilled);
    if (!distilled.ok) return distilled;
    patch.distilled = distilled.value;
  }
  for (const key of EXCLUSION_KEYS) {
    if (!(key in raw)) continue;
    const list = textList(raw[key], key);
    if (!list.ok) return list;
    patch[key] = list.value;
  }
  return { ok: true, value: patch };
}

/** Writes the patch onto `profileId`, or creates the active profile when it is null. */
export async function writeProfile(
  userId: string,
  patch: ProfilePatch,
  profileId: string | null,
): Promise<string> {
  const { skills, distilled, ...rest } = patch;
  const data = {
    ...rest,
    ...(skills === undefined ? {} : { skills: skills as Prisma.InputJsonObject }),
    ...(distilled === undefined
      ? {}
      : { distilled: distilled as unknown as Prisma.InputJsonObject }),
  };

  if (profileId !== null) {
    const updated = await prisma.candidateProfile.updateMany({
      where: { id: profileId, userId },
      data,
    });
    if (updated.count !== 1) throw new Error('profile not found');
    return profileId;
  }
  if (patch.name === undefined) throw new Error('A new profile needs a name.');
  const created = await prisma.candidateProfile.create({
    data: { ...data, userId, name: patch.name, isActive: true },
  });
  return created.id;
}
