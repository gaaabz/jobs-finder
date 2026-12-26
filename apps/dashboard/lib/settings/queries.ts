import 'server-only';
import { isAbsolute } from 'node:path';
import type { SourceName } from '@jobs-finder/database';
import type { DesktopAiSettings, DesktopCustomProvider } from '@jobs-finder/database/desktop-ai';
import { prisma } from '@/lib/db';
import { isDesktopMode } from '@/lib/desktop-session-core';
import { requireUser } from '@/lib/session';
import {
  DESKTOP_SETTINGS_ENV,
  type DesktopProviderValid,
  readDesktopProvider,
} from './desktop-settings';
import { readUserSettings } from './user-settings';

export interface DesktopScoringSettings {
  ai: DesktopAiSettings | null;
  error: string | null;
  writable: boolean;
  customProviders: DesktopCustomProvider[];
  favorites: string[];
}

export async function getMinimumScore(): Promise<number> {
  const user = await requireUser();
  return (await readUserSettings(prisma, user.id)).minimumScore;
}

function desktopAiChoice({
  ok,
  source,
  providers,
  ...settings
}: DesktopProviderValid): DesktopAiSettings {
  void ok;
  void source;
  void providers;
  return settings;
}

export async function getDesktopScoringSettings(): Promise<DesktopScoringSettings | null> {
  await requireUser();
  if (!isDesktopMode(process.env)) return null;
  const [stored, system] = await Promise.all([
    readDesktopProvider(process.env),
    prisma.systemSettings.findUnique({
      where: { id: 'singleton' },
      select: { favoriteModels: true },
    }),
  ]);
  return {
    ai: stored.ok ? desktopAiChoice(stored) : null,
    error: stored.ok ? null : stored.reason,
    writable: isAbsolute(process.env[DESKTOP_SETTINGS_ENV] ?? ''),
    customProviders: stored.ok ? (stored.providers ?? []) : [],
    favorites: system?.favoriteModels ?? [],
  };
}

export async function getEnabledSources(): Promise<SourceName[]> {
  const user = await requireUser();
  return (await readUserSettings(prisma, user.id)).enabledSources;
}
