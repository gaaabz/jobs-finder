import type { Prisma, SourceName } from '@jobs-finder/database';

export type SettingsDb = Pick<Prisma.TransactionClient, 'userSettings' | 'systemSettings'>;

export const DEFAULT_MINIMUM_SCORE = 70;
export const DEFAULT_ENABLED_SOURCES: SourceName[] = ['LINKEDIN', 'SOMEWHERE'];

export type UserSettingsPatch = Partial<
  Pick<
    Prisma.UserSettingsUncheckedCreateInput,
    | 'minimumScore'
    | 'enabledSources'
    | 'prefilterEnabled'
    | 'notifyNewJobs'
    | 'scoringPaused'
    | 'searchPaused'
    | 'scoringCvRole'
    | 'targetRoles'
    | 'autoApply'
    | 'answersFile'
  >
>;

export type SystemSettingsPatch = Partial<
  Pick<
    Prisma.SystemSettingsCreateInput,
    'scoringProvider' | 'scoringPaused' | 'scoringConcurrency' | 'favoriteModels'
  >
>;

/** The row is created lazily on the first write; a user without one reads the defaults. */
export function saveUserSettings(db: SettingsDb, userId: string, patch: UserSettingsPatch) {
  return db.userSettings.upsert({
    where: { userId },
    create: { userId, ...patch },
    update: patch,
  });
}

export function saveSystemSettings(db: SettingsDb, patch: SystemSettingsPatch) {
  return db.systemSettings.upsert({
    where: { id: 'singleton' },
    create: { id: 'singleton', ...patch },
    update: patch,
  });
}

export async function readUserSettings(db: SettingsDb, userId: string) {
  const row = await db.userSettings.findUnique({
    where: { userId },
    select: { minimumScore: true, enabledSources: true },
  });
  return {
    minimumScore: row?.minimumScore ?? DEFAULT_MINIMUM_SCORE,
    enabledSources: row?.enabledSources ?? DEFAULT_ENABLED_SOURCES,
  };
}

/** The user's own pause switches; a user without a settings row has nothing paused. */
export async function readUserControls(db: SettingsDb, userId: string) {
  const row = await db.userSettings.findUnique({
    where: { userId },
    select: { scoringPaused: true, searchPaused: true },
  });
  return { scoringPaused: row?.scoringPaused ?? false, searchPaused: row?.searchPaused ?? false };
}
