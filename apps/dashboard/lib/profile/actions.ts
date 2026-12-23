'use server';

import { validateProfileProposal } from '@jobs-finder/database';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import type { ActionResult } from '@/lib/jobs/actions';
import { requireUser } from '@/lib/session';
import { applyImport, ImportNotPending } from './apply';
import { isFieldKey } from './merge';
import { toImportView } from './queries';
import type { ImportView } from './types';
import { validatePatch, writeProfile } from './update';

function failed(verb: string, error: unknown): { ok: false; message: string } {
  const detail = error instanceof Error ? error.message : String(error);
  return { ok: false, message: `Could not ${verb}: ${detail}.` };
}

/** Queues the same text again as a new import; the failed one stays as it was. */
export async function retryImport(importId: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    const previous = await prisma.profileImport.findFirst({
      where: { id: importId, userId: user.id },
    });
    if (previous === null) return { ok: false, message: 'That import no longer exists.' };
    if (previous.status !== 'FAILED') {
      return { ok: false, message: 'Only a failed import can be retried.' };
    }
    await prisma.profileImport.create({
      data: { userId: user.id, sourceFileName: previous.sourceFileName, text: previous.text },
    });
    revalidatePath('/profile');
    return { ok: true };
  } catch (error) {
    return failed('retry the import', error);
  }
}

/** Validates the reviewed values and writes them onto the active profile. */
export async function acceptImport(
  importId: string,
  values: unknown,
  cleared: unknown,
): Promise<ActionResult> {
  const user = await requireUser();
  const validated = validateProfileProposal(values);
  if (!validated.ok) {
    return { ok: false, message: `The profile has an invalid field (${validated.error}).` };
  }
  if (!Array.isArray(cleared) || !cleared.every(isFieldKey)) {
    return { ok: false, message: 'Unknown field in the list of fields to clear.' };
  }

  try {
    const active = await prisma.candidateProfile.findFirst({
      where: { userId: user.id, isActive: true },
      orderBy: { updatedAt: 'desc' },
      select: { id: true },
    });
    if (active === null && validated.value.name === null) {
      return { ok: false, message: 'Add a name before accepting: there is no profile yet.' };
    }
    await applyImport(user.id, importId, validated.value, cleared, active?.id ?? null);
    revalidatePath('/profile');
    return { ok: true };
  } catch (error) {
    if (error instanceof ImportNotPending) {
      return { ok: false, message: 'This import was already accepted or discarded.' };
    }
    return failed('accept the profile', error);
  }
}

export async function discardImport(importId: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    const discarded = await prisma.profileImport.updateMany({
      where: { id: importId, userId: user.id, status: 'PROPOSED' },
      data: { status: 'DISCARDED' },
    });
    if (discarded.count !== 1) {
      return { ok: false, message: 'This import was already accepted or discarded.' };
    }
    revalidatePath('/profile');
    return { ok: true };
  } catch (error) {
    return failed('discard the import', error);
  }
}

/**
 * Writes only the fields in `patch` onto the active profile, or creates it when there is
 * none. `profileId` is the profile the editor loaded, so a stale page cannot write elsewhere.
 */
export async function updateProfile(
  profileId: string | null,
  patch: unknown,
): Promise<ActionResult> {
  const user = await requireUser();
  const validated = validatePatch(patch);
  if (!validated.ok) return { ok: false, message: `Invalid field (${validated.error}).` };

  try {
    const active = await prisma.candidateProfile.findFirst({
      where: { userId: user.id, isActive: true },
      orderBy: { updatedAt: 'desc' },
      select: { id: true },
    });
    if ((active?.id ?? null) !== profileId) {
      return { ok: false, message: 'The profile changed since this page loaded. Reload it.' };
    }
    if (active === null && validated.value.name === undefined) {
      return { ok: false, message: 'Add a name to create the profile.' };
    }
    await writeProfile(user.id, validated.value, active?.id ?? null);
    revalidatePath('/profile');
    revalidatePath('/');
    return { ok: true };
  } catch (error) {
    return failed('save the profile', error);
  }
}

export async function readImport(importId: string): Promise<ImportView | null> {
  const user = await requireUser();
  const row = await prisma.profileImport.findFirst({ where: { id: importId, userId: user.id } });
  return row === null ? null : toImportView(row);
}
