import 'server-only';
import type { RoleCvBlock } from '@jobs-finder/database';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/session';
import type { SkillsData } from './types';

export async function readSkillsData(): Promise<SkillsData> {
  const { id: userId } = await requireUser();
  const [cvs, skills] = await Promise.all([
    prisma.roleCv.findMany({
      where: { userId },
      orderBy: { rank: 'asc' },
      select: { role: true, blocks: true, text: true },
    }),
    prisma.savedSkill.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, status: true, roles: true, entry: true, detail: true },
    }),
  ]);
  return {
    cvs: cvs.map((cv) => ({ ...cv, blocks: cv.blocks as unknown as RoleCvBlock[] })),
    skills,
  };
}
