'use server';

import type { SourceName } from '@jobs-finder/database';
import { isSafeDesktopModel } from '@jobs-finder/database/desktop-ai';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import { isDesktopMode } from '@/lib/desktop-session-core';
import { SCORING_CONCURRENCY_MAX } from '@/lib/factory/types';
import type { ActionResult } from '@/lib/jobs/actions';
import { applySearchPause } from '@/lib/runs/user-runs';
import { requireUser } from '@/lib/session';
import {
  addDesktopProvider as addStoredDesktopProvider,
  removeDesktopProvider as removeStoredDesktopProvider,
  writeDesktopAiSettings,
  writeDesktopProvider,
} from './desktop-settings';
import { saveSystemSettings, saveUserSettings } from './user-settings';

const MAX_FAVORITE_MODELS = 100;
const SOURCES: SourceName[] = ['LINKEDIN', 'SOMEWHERE', 'GETONBOARD', 'ATS', 'HOWDY', 'STRIDER'];

function revalidateDesktopAiPaths(): void {
  revalidatePath('/');
  revalidatePath('/settings');
}

export async function updateMinimumScore(value: number): Promise<ActionResult> {
  const user = await requireUser();
  if (!Number.isInteger(value) || value < 0 || value > 100) {
    return {
      ok: false,
      message: `The threshold must be a whole number from 0 to 100, got ${value}.`,
    };
  }

  try {
    await saveUserSettings(prisma, user.id, { minimumScore: value });
    revalidatePath('/');
    revalidatePath('/settings');
    return { ok: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `Could not change the threshold: ${detail}.` };
  }
}

export async function setUserScoringPaused(paused: boolean): Promise<ActionResult> {
  const user = await requireUser();
  if (typeof paused !== 'boolean') {
    return { ok: false, message: 'Scoring can only be paused or running.' };
  }

  try {
    await saveUserSettings(prisma, user.id, { scoringPaused: paused });
    revalidatePath('/');
    return { ok: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      message: `Could not ${paused ? 'pause' : 'resume'} scoring: ${detail}.`,
    };
  }
}

export async function setUserSearchPaused(paused: boolean): Promise<ActionResult> {
  const user = await requireUser();
  if (typeof paused !== 'boolean') {
    return { ok: false, message: 'Search can only be paused or running.' };
  }
  try {
    await prisma.$transaction((tx) => applySearchPause(tx, user.id, paused, new Date()));
    revalidatePath('/');
    revalidatePath('/runs');
    return { ok: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      message: `Could not ${paused ? 'pause' : 'resume'} search: ${detail}.`,
    };
  }
}

export async function updateNotifyNewJobs(notify: boolean): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await saveUserSettings(prisma, user.id, { notifyNewJobs: notify });
    revalidatePath('/searches');
    return { ok: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `Could not save the notification setting: ${detail}.` };
  }
}

export async function updateFavoriteModels(models: string[]): Promise<ActionResult> {
  await requireUser();
  if (models.length > MAX_FAVORITE_MODELS || !models.every(isSafeDesktopModel))
    return { ok: false, message: 'Could not save the favorites.' };
  try {
    await saveSystemSettings(prisma, { favoriteModels: [...new Set(models)] });
    revalidateDesktopAiPaths();
    return { ok: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `Could not save the favorites: ${detail}.` };
  }
}

export async function updateScoringConcurrency(value: number): Promise<ActionResult> {
  await requireUser();
  if (!Number.isInteger(value) || value < 1 || value > SCORING_CONCURRENCY_MAX) {
    return {
      ok: false,
      message: `Scoring machines must be a whole number from 1 to ${SCORING_CONCURRENCY_MAX}, got ${value}.`,
    };
  }

  try {
    await saveSystemSettings(prisma, { scoringConcurrency: value });
    revalidatePath('/');
    revalidatePath('/settings');
    return { ok: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `Could not change the scoring machines: ${detail}.` };
  }
}

export async function updateEnabledSources(sources: SourceName[]): Promise<ActionResult> {
  const user = await requireUser();
  const unique = SOURCES.filter((source) => sources.includes(source));
  if (unique.length === 0) {
    return { ok: false, message: 'Keep at least one source enabled.' };
  }
  const unknown = sources.filter((source) => !SOURCES.includes(source));
  if (unknown.length > 0) {
    return { ok: false, message: `Unknown source: ${unknown.join(', ')}.` };
  }

  try {
    await saveUserSettings(prisma, user.id, { enabledSources: unique });
    revalidatePath('/');
    revalidatePath('/settings');
    return { ok: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `Could not change the enabled sources: ${detail}.` };
  }
}

export async function updateDesktopAiSettings(value: unknown): Promise<ActionResult> {
  await requireUser();
  if (!isDesktopMode(process.env)) {
    return { ok: false, message: 'Local AI settings are only available in the desktop app.' };
  }
  const result = await writeDesktopAiSettings(process.env, value);
  if (!result.ok) return result;
  revalidateDesktopAiPaths();
  return { ok: true };
}

export async function updateDesktopProvider(value: string): Promise<ActionResult> {
  await requireUser();
  if (!isDesktopMode(process.env)) {
    return { ok: false, message: 'Local scoring providers are only available in the desktop app.' };
  }
  const result = await writeDesktopProvider(process.env, value);
  if (!result.ok) return result;
  revalidatePath('/settings');
  return { ok: true };
}

export async function addDesktopProvider(input: unknown): Promise<ActionResult> {
  await requireUser();
  if (!isDesktopMode(process.env)) {
    return { ok: false, message: 'Local providers are only available in the desktop app.' };
  }
  const result = await addStoredDesktopProvider(process.env, input);
  if (!result.ok) return result;
  revalidateDesktopAiPaths();
  return { ok: true };
}

export async function removeDesktopProvider(id: string): Promise<ActionResult> {
  await requireUser();
  if (!isDesktopMode(process.env)) {
    return { ok: false, message: 'Local providers are only available in the desktop app.' };
  }
  const result = await removeStoredDesktopProvider(process.env, id);
  if (!result.ok) return result;
  revalidateDesktopAiPaths();
  return { ok: true };
}
