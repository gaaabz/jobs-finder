'use server';

import { MAX_SCHEDULES } from '@jobs-finder/database/schedule';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import type { ActionResult } from '@/lib/jobs/actions';
import { requireUser } from '@/lib/session';
import { isRegisteredSearchSource } from './options';
import { addSchedule, removeSchedule, type SavedSchedule, saveSchedule } from './schedules';

function failed(what: string, error: unknown): { ok: false; message: string } {
  const detail = error instanceof Error ? error.message : String(error);
  return { ok: false, message: `Could not ${what} the schedule: ${detail}.` };
}

export async function createSchedule(): Promise<
  { ok: true; schedule: SavedSchedule } | { ok: false; message: string }
> {
  const user = await requireUser();
  try {
    const schedule = await addSchedule(prisma, user.id, new Date());
    if (!schedule) return { ok: false, message: `You can have up to ${MAX_SCHEDULES} schedules.` };
    revalidatePath('/searches');
    return { ok: true, schedule };
  } catch (error) {
    return failed('add', error);
  }
}

export async function updateSchedule(schedule: SavedSchedule): Promise<ActionResult> {
  const user = await requireUser();
  if (schedule.source !== null && !isRegisteredSearchSource(schedule.source))
    return { ok: false, message: 'Unknown source.' };
  try {
    if (!(await saveSchedule(prisma, user.id, schedule, new Date())))
      return { ok: false, message: 'Choose at least one day and one time.' };
    revalidatePath('/searches');
    return { ok: true };
  } catch (error) {
    return failed('save', error);
  }
}

export async function deleteSchedule(id: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await removeSchedule(prisma, user.id, id);
    revalidatePath('/searches');
    return { ok: true };
  } catch (error) {
    return failed('delete', error);
  }
}
