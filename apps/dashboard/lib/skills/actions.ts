'use server';

import { blockText, isCvRole, isUniqueViolation, type RoleCvBlock } from '@jobs-finder/database';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import type { ActionResult } from '@/lib/jobs/actions';
import { requireUser } from '@/lib/session';
import { readSkillsData } from './queries';
import { MAX_DETAIL_CHARS, MAX_SKILL_CHARS, type SkillsData } from './types';

export async function loadSkills(): Promise<SkillsData> {
  return readSkillsData();
}

function line(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > 0 && text.length <= max ? text : null;
}

export async function saveSkill(value: unknown): Promise<ActionResult> {
  const { id: userId } = await requireUser();
  const input = (value ?? {}) as Record<string, unknown>;
  const name = line(input.name, MAX_SKILL_CHARS);
  if (!name) {
    return { ok: false, message: `Write a skill of up to ${MAX_SKILL_CHARS} characters.` };
  }
  const roles = Array.isArray(input.roles) ? [...new Set(input.roles)].filter(isCvRole) : [];
  const inCv = roles.length > 0;
  const entry = inCv && typeof input.entry === 'string' ? input.entry : null;
  const detail = entry === null ? null : line(input.detail, MAX_DETAIL_CHARS);
  if (entry !== null && detail === null) {
    return {
      ok: false,
      message: `Say what you did with it there, in up to ${MAX_DETAIL_CHARS} characters.`,
    };
  }

  try {
    const cvs = await prisma.roleCv.findMany({
      where: { userId, role: { in: roles } },
      select: { role: true, blocks: true },
    });
    if (cvs.length !== roles.length) {
      return { ok: false, message: 'You have no CV for one of those positions.' };
    }
    const hasEntry = cvs.every((cv) =>
      (cv.blocks as unknown as RoleCvBlock[]).some(
        (block) => block.kind === 'h3' && blockText(block) === entry,
      ),
    );
    if (entry !== null && !hasEntry) {
      return { ok: false, message: 'That job is not in your CV. Choose another one.' };
    }

    const data = { name, roles, entry, detail, status: inCv ? 'IN_CV' : 'SAVED' } as const;
    const known =
      typeof input.id === 'string'
        ? { id: input.id }
        : await prisma.savedSkill.findFirst({
            where: { userId, name: { equals: name, mode: 'insensitive' } },
            select: { id: true },
          });
    if (known) {
      const saved = await prisma.savedSkill.updateMany({ where: { id: known.id, userId }, data });
      if (saved.count !== 1) return { ok: false, message: 'That skill no longer exists.' };
    } else {
      await prisma.savedSkill.create({ data: { ...data, userId } });
    }
    revalidatePath('/profile');
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message: isUniqueViolation(error)
        ? 'You already have a skill with that name.'
        : 'Could not save the skill. Try again.',
    };
  }
}

export async function leaveSkillOut(id: string): Promise<ActionResult> {
  const { id: userId } = await requireUser();
  try {
    await prisma.savedSkill.updateMany({
      where: { id: String(id), userId },
      data: { status: 'SAVED', roles: [], entry: null, detail: null },
    });
    revalidatePath('/profile');
    return { ok: true };
  } catch {
    return { ok: false, message: 'Could not update the skill. Try again.' };
  }
}

export async function removeSkill(id: string): Promise<ActionResult> {
  const { id: userId } = await requireUser();
  try {
    await prisma.savedSkill.deleteMany({ where: { id: String(id), userId } });
    revalidatePath('/profile');
    return { ok: true };
  } catch {
    return { ok: false, message: 'Could not remove the skill. Try again.' };
  }
}
