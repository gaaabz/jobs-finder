'use server';

import { DismissReason, type JobStatus } from '@jobs-finder/database';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/session';
import {
  burnAllRejected,
  burnOne,
  markApplied,
  markDismissed,
  markViewed,
  recordEvent,
  restoreDismissed,
  saveDismissReason,
} from './user-jobs';

/**
 * The three writes the list can make, all of them through Server Actions and all of them
 * followed by revalidatePath.
 *
 * Nothing here reports success before the database has it. An optimistic row that shows
 * APPLIED and silently loses the write is the one failure this product cannot afford:
 * PRODUCT.md exists because a decision you cannot remember making is a decision you have
 * to make again.
 */

export type ActionResult = { ok: true } | { ok: false; message: string };

function failed(verb: string, error: unknown): ActionResult {
  const detail = error instanceof Error ? error.message : String(error);
  return { ok: false, message: `Could not ${verb}: ${detail}. The job is unchanged — retry.` };
}

/**
 * Records that the posting was opened.
 *
 * The `viewedAt: null` filter keeps the first open as the one that counts: reopening a job
 * later must not rewrite when you first saw it. This is what drains the New tab, which is a
 * filter on this timestamp rather than a status — being unread is not a position in the
 * lifecycle.
 */
export async function markJobViewed(jobId: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await markViewed(prisma, user.id, jobId, new Date());
    revalidatePath('/');
    return { ok: true };
  } catch (error) {
    return failed('record that this job was opened', error);
  }
}

/**
 * Announces the change to every open factory view through the NOTIFY trigger. Best-effort,
 * like the harness's events: the status write already succeeded and must not be reported
 * as failed because the feed missed it.
 */
async function announce(
  userId: string,
  jobId: string,
  type: Parameters<typeof recordEvent>[3],
  from: JobStatus,
): Promise<void> {
  try {
    await recordEvent(prisma, userId, jobId, type, from);
  } catch (error) {
    console.warn(`[jobs] could not record the ${type} event for job ${jobId}`, error);
  }
}

/**
 * Also the rescue path: applying to a job the AI REJECTED keeps it honest as APPLIED
 * rather than rewriting the AI's verdict to PASSED, and is announced as RESCUED.
 */
export async function markJobApplied(jobId: string): Promise<ActionResult> {
  const user = await requireUser();
  let from: JobStatus | null;
  try {
    from = await markApplied(prisma, user.id, jobId, new Date());
  } catch (error) {
    return failed('mark this job as applied', error);
  }
  if (from === null) return { ok: true };
  await announce(user.id, jobId, from === 'REJECTED' ? 'RESCUED' : 'APPLIED', from);
  revalidatePath('/');
  return { ok: true };
}

/**
 * DISMISSED, never REJECTED.
 *
 * REJECTED is the scorer's verdict and DISMISSED is yours. Keeping them apart is what makes
 * it possible to tell a miscalibrated scorer from a user who simply changed their mind, so
 * this action must not reach for the other word however similar the outcome looks.
 */
export async function dismissJob(jobId: string): Promise<ActionResult> {
  const user = await requireUser();
  let from: JobStatus | null;
  try {
    from = await markDismissed(prisma, user.id, jobId, new Date());
  } catch (error) {
    return failed('dismiss this job', error);
  }
  if (from === null) return { ok: true };
  await announce(user.id, jobId, 'DISMISSED', from);
  revalidatePath('/');
  return { ok: true };
}

export async function restoreJob(jobId: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    if (!(await restoreDismissed(prisma, user.id, jobId)))
      return { ok: false, message: 'This job is no longer discarded.' };
  } catch (error) {
    return failed('bring this job back', error);
  }
  revalidatePath('/');
  return { ok: true };
}

export async function explainDismissal(
  jobId: string,
  reason: DismissReason,
): Promise<ActionResult> {
  const user = await requireUser();
  if (!Object.values(DismissReason).includes(reason))
    return { ok: false, message: 'Choose one of the reasons.' };
  try {
    if (!(await saveDismissReason(prisma, user.id, jobId, reason)))
      return { ok: false, message: 'This job is no longer discarded.' };
    return { ok: true };
  } catch (error) {
    return failed('save the reason', error);
  }
}

export type BurnRejectedResult =
  | { ok: true; count: number; ids: string[] }
  | { ok: false; message: string };

/**
 * Soft-deletes the caller's REJECTED or DISMISSED job and announces BURNED in the same
 * transaction, so the feed never shows a burn the database does not have. The row stays:
 * dedupe needs the posting to keep recognising it.
 */
export async function burnJob(jobId: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    if (!(await burnOne(prisma, user.id, jobId))) {
      return { ok: false, message: 'Only rejected or discarded jobs can be burned.' };
    }
  } catch (error) {
    return failed('burn this job', error);
  }
  revalidatePath('/');
  return { ok: true };
}

/** Burns every REJECTED job of the caller that is not already deleted, in one transaction. */
export async function burnRejected(): Promise<BurnRejectedResult> {
  const user = await requireUser();
  let ids: string[];
  try {
    ids = await burnAllRejected(prisma, user.id);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      message: `Could not burn the rejected jobs: ${detail}. Nothing was burned — retry.`,
    };
  }
  revalidatePath('/');
  return { ok: true, count: ids.length, ids };
}
