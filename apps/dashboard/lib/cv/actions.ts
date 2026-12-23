'use server';

import { CV_ROLE_LABELS, type CvRole, isCvRole, parseRoleNotes } from '@jobs-finder/database';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import type { ActionResult } from '@/lib/jobs/actions';
import { isImportInFlight, MAX_CV_CHARS } from '@/lib/profile/types';
import { requireUser } from '@/lib/session';
import { saveUserSettings } from '@/lib/settings/user-settings';
import { readVersion, saveVersion } from './library';
import { CvError } from './types';

export type UseVersionResult = { ok: true; importId: string | null } | { ok: false; error: string };

const NO_ROLES = { ok: false, error: 'Choose at least one position.' } as const;

function readRoles(value: unknown): CvRole[] | null {
  return Array.isArray(value) && value.length > 0 && value.every(isCvRole)
    ? [...new Set(value)]
    : null;
}

async function applyTargetRoles(userId: string, roles: CvRole[]): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const [settings, cvs, profile] = await Promise.all([
      tx.userSettings.findUnique({
        where: { userId },
        select: { targetRoles: true, scoringCvRole: true },
      }),
      tx.roleCv.findMany({ where: { userId }, select: { role: true } }),
      tx.candidateProfile.findFirst({
        where: { userId, isActive: true },
        orderBy: { updatedAt: 'desc' },
        select: { id: true, preferredRoles: true },
      }),
    ]);
    const before = settings?.targetRoles.length ? settings.targetRoles : cvs.map((cv) => cv.role);
    const removed = before.filter((role) => !roles.includes(role));
    const added = roles.filter((role) => !before.includes(role));
    const pinned = settings?.scoringCvRole;

    await saveUserSettings(tx, userId, {
      targetRoles: roles,
      ...(pinned && !roles.includes(pinned) ? { scoringCvRole: null } : {}),
    });
    await tx.roleCv.deleteMany({ where: { userId, role: { notIn: roles } } });
    if (profile && removed.length + added.length > 0) {
      const dropped = removed.map((role) => CV_ROLE_LABELS[role]);
      const kept = profile.preferredRoles.filter((label) => !dropped.includes(label));
      const labels = added.map((role) => CV_ROLE_LABELS[role]);
      await tx.candidateProfile.update({
        where: { id: profile.id },
        data: { preferredRoles: [...new Set([...kept, ...labels])] },
      });
    }
  });
}

export async function saveTargetRoles(value: unknown): Promise<UseVersionResult> {
  const user = await requireUser();
  const roles = readRoles(value);
  if (!roles) return NO_ROLES;
  try {
    const latest = await prisma.profileImport.findFirst({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
      select: { status: true, sourceFileName: true, text: true, roleNotes: true },
    });
    if (latest && isImportInFlight(latest.status)) {
      return { ok: false, error: 'Your CV is being read. Try again when it finishes.' };
    }
    await applyTargetRoles(user.id, roles);
    const built = await prisma.roleCv.findMany({
      where: { userId: user.id },
      select: { role: true },
    });
    const settled = [
      ...built.map((cv) => cv.role),
      ...parseRoleNotes(latest?.roleNotes)
        .filter((note) => !note.supported)
        .map((note) => note.role),
    ];
    const queued =
      latest && roles.some((role) => !settled.includes(role))
        ? await prisma.profileImport.create({
            data: { userId: user.id, sourceFileName: latest.sourceFileName, text: latest.text },
            select: { id: true },
          })
        : null;
    revalidatePath('/profile');
    return { ok: true, importId: queued?.id ?? null };
  } catch {
    return { ok: false, error: 'Could not save your positions. Try again.' };
  }
}

export async function uploadVersion(data: FormData, roles: unknown): Promise<UseVersionResult> {
  await requireUser();
  if (!readRoles(roles)) return NO_ROLES;
  let id: string;
  try {
    id = await saveVersion(data);
  } catch (error) {
    const message = error instanceof CvError ? error.message : 'Cannot write to the CV library.';
    return { ok: false, error: message };
  }
  return processVersion(id, roles);
}

export async function processVersion(id: string, value: unknown): Promise<UseVersionResult> {
  const user = await requireUser();
  const roles = readRoles(value);
  if (!roles) return NO_ROLES;
  try {
    const version = await readVersion(id);
    if (!version) return { ok: false, error: 'That CV is no longer in the library.' };
    if (version.text.length > MAX_CV_CHARS) {
      return { ok: false, error: 'The CV is too long. Upload just the CV.' };
    }
    await applyTargetRoles(user.id, roles);
    const queued = await prisma.profileImport.create({
      data: { userId: user.id, sourceFileName: version.name, text: version.text },
      select: { id: true },
    });
    revalidatePath('/profile');
    return { ok: true, importId: queued.id };
  } catch {
    return { ok: false, error: 'Could not start reading the CV. Try again.' };
  }
}

export async function previewVersion(id: string) {
  await requireUser();
  try {
    return (await readVersion(id))?.text ?? null;
  } catch {
    return null;
  }
}

async function ownsRoleCv(userId: string, role: unknown): Promise<boolean> {
  return isCvRole(role) && (await prisma.roleCv.count({ where: { userId, role } })) > 0;
}

export async function setScoringCvRole(role: string | null): Promise<ActionResult> {
  const user = await requireUser();
  try {
    if (role !== null && !(await ownsRoleCv(user.id, role))) {
      return { ok: false, message: 'You have no CV for that position.' };
    }
    await saveUserSettings(prisma, user.id, { scoringCvRole: isCvRole(role) ? role : null });
    revalidatePath('/profile');
    return { ok: true };
  } catch {
    return { ok: false, message: 'Could not change the CV used for scoring. Try again.' };
  }
}

export async function rescoreWithCv(jobId: string, role: string | null): Promise<ActionResult> {
  const user = await requireUser();
  try {
    if (role !== null && !(await ownsRoleCv(user.id, role))) {
      return { ok: false, message: 'You have no CV for that position.' };
    }
    const queued = await prisma.userJob.updateMany({
      where: {
        userId: user.id,
        jobId,
        deletedAt: null,
        status: { in: ['PASSED', 'REJECTED'] },
      },
      data: {
        cvRole: isCvRole(role) ? role : null,
        status: 'DISCOVERED',
        scoringLeaseUntil: null,
      },
    });
    if (queued.count !== 1) {
      return { ok: false, message: 'Only a job that is already scored can be scored again.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, message: 'Could not queue the job for scoring. Try again.' };
  }
}
