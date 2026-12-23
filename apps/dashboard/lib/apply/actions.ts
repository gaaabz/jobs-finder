'use server';

import { readFile } from 'node:fs/promises';
import { extname, isAbsolute } from 'node:path';
import { prisma } from '@/lib/db';
import { type ActionResult, markJobApplied } from '@/lib/jobs/actions';
import { requireUser } from '@/lib/session';
import { saveUserSettings } from '@/lib/settings/user-settings';
import { giveAnswer, moveApplication, queueApplication } from './applications';
import { readApplicationsView } from './queries';
import type { ApplicationsView } from './types';

const CHANGED = 'This application changed in the meantime. Look at it again.';

const failed = (error: unknown): ActionResult => ({
  ok: false,
  message: `Could not save the change: ${error instanceof Error ? error.message : String(error)}.`,
});

export async function readApplications(): Promise<ApplicationsView> {
  return readApplicationsView();
}

export async function startApplication(jobId: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    const message = await queueApplication(prisma, user.id, jobId);
    return message ? { ok: false, message } : { ok: true };
  } catch (error) {
    return failed(error);
  }
}

export async function approveApplication(id: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    const moved = await moveApplication(prisma, user.id, id, 'APPROVED');
    return moved ? { ok: true } : { ok: false, message: CHANGED };
  } catch (error) {
    return failed(error);
  }
}

export async function answerQuestion(
  id: string,
  fieldId: string,
  value: string,
): Promise<ActionResult> {
  const user = await requireUser();
  if (typeof value !== 'string') return { ok: false, message: 'Write an answer first.' };
  try {
    const message = await giveAnswer(prisma, user.id, id, fieldId, value);
    return message ? { ok: false, message } : { ok: true };
  } catch (error) {
    return failed(error);
  }
}

export async function cancelApplication(id: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    const moved = await moveApplication(prisma, user.id, id, 'CANCELLED');
    return moved ? { ok: true } : { ok: false, message: CHANGED };
  } catch (error) {
    return failed(error);
  }
}

export async function confirmApplication(id: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    const attempt = await prisma.applicationAttempt.findFirst({
      where: { id, userId: user.id, status: 'UNCERTAIN' },
      select: { jobId: true },
    });
    if (!attempt) return { ok: false, message: CHANGED };
    const applied = await markJobApplied(attempt.jobId);
    if (!applied.ok) return applied;
    await prisma.applicationAttempt.updateMany({
      where: { id, userId: user.id, status: 'UNCERTAIN' },
      data: {
        status: 'SUBMITTED',
        submittedAt: new Date(),
        browserOpen: false,
        message: null,
        confirmation: 'You confirmed it was sent.',
      },
    });
    return { ok: true };
  } catch (error) {
    return failed(error);
  }
}

export async function setAutoApply(autoApply: boolean): Promise<ActionResult> {
  const user = await requireUser();
  if (typeof autoApply !== 'boolean') return { ok: false, message: 'Choose on or off.' };
  try {
    await saveUserSettings(prisma, user.id, { autoApply });
    return { ok: true };
  } catch (error) {
    return failed(error);
  }
}

export async function setAnswersFile(path: string | null): Promise<ActionResult> {
  const user = await requireUser();
  if (path !== null) {
    if (typeof path !== 'string' || !isAbsolute(path) || !/^\.(?:md|txt)$/i.test(extname(path)))
      return { ok: false, message: 'Choose a .md or .txt file.' };
    try {
      if ((await readFile(path, 'utf8')).trim() === '')
        return { ok: false, message: 'That file is empty.' };
    } catch {
      return { ok: false, message: 'I could not read that file.' };
    }
  }
  try {
    await saveUserSettings(prisma, user.id, { answersFile: path });
    return { ok: true };
  } catch (error) {
    return failed(error);
  }
}

export async function forgetAnswer(id: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await prisma.approvedAnswer.deleteMany({ where: { id, userId: user.id } });
    return { ok: true };
  } catch (error) {
    return failed(error);
  }
}
