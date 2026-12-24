import 'server-only';
import {
  type CvRole,
  parseRoleNotes,
  type RoleCvBlock,
  type RoleNote,
  withSkills,
} from '@jobs-finder/database';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/session';

export interface RoleCvView {
  role: CvRole;
  text: string;
  omitted: string[];
  sourceFileName: string;
}

export interface RoleCvOverview {
  cvs: RoleCvView[];
  missing: RoleNote[];
  selected: CvRole | null;
  targets: CvRole[];
}

function readCvSkills(userId: string) {
  return prisma.savedSkill.findMany({
    where: { userId, status: 'IN_CV' },
    orderBy: { createdAt: 'asc' },
  });
}

export async function readRoleCvOverview(): Promise<RoleCvOverview> {
  const { id: userId } = await requireUser();
  const [cvs, imports, settings, skills] = await Promise.all([
    prisma.roleCv.findMany({
      where: { userId },
      orderBy: { rank: 'asc' },
      select: { role: true, text: true, blocks: true, omitted: true, sourceFileName: true },
    }),
    prisma.profileImport.findMany({
      where: { userId, status: { in: ['PROPOSED', 'ACCEPTED', 'DISCARDED'] } },
      orderBy: { createdAt: 'desc' },
      take: 1,
      select: { roleNotes: true },
    }),
    prisma.userSettings.findUnique({
      where: { userId },
      select: { scoringCvRole: true, targetRoles: true },
    }),
    readCvSkills(userId),
  ]);
  const selected = settings?.scoringCvRole ?? null;
  const chosen = settings?.targetRoles ?? [];
  return {
    cvs: cvs.map(({ omitted, sourceFileName, ...cv }) => ({
      role: cv.role,
      text: withSkills(cv, skills).text,
      omitted,
      sourceFileName,
    })),
    missing: parseRoleNotes(imports[0]?.roleNotes).filter(
      (note) => !note.supported && (chosen.length === 0 || chosen.includes(note.role)),
    ),
    selected: cvs.some((cv) => cv.role === selected) ? selected : null,
    targets: chosen.length > 0 ? chosen : cvs.map((cv) => cv.role),
  };
}

export async function readRoleCvBlocks(
  userId: string,
  role: CvRole,
): Promise<RoleCvBlock[] | null> {
  const [cv, skills] = await Promise.all([
    prisma.roleCv.findUnique({
      where: { userId_role: { userId, role } },
      select: { role: true, blocks: true, text: true },
    }),
    readCvSkills(userId),
  ]);
  return cv && (withSkills(cv, skills).blocks as unknown as RoleCvBlock[]);
}
