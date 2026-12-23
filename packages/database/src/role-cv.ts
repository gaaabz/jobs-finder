import { CvRole } from './generated/enums';

export const CV_ROLES = Object.values(CvRole);

export const CV_ROLE_LABELS: Record<CvRole, string> = {
  FRONTEND: 'Frontend Engineer',
  FULLSTACK: 'Full Stack Engineer',
  BACKEND: 'Backend Engineer',
  MOBILE: 'Mobile Engineer',
  AI: 'AI Engineer',
  DATA: 'Data Engineer',
  DEVOPS: 'DevOps Engineer',
  QA: 'QA Engineer',
};

export interface RoleCvBlock {
  kind: 'h1' | 'h2' | 'h3' | 'h4' | 'p' | 'li';
  runs: { text: string; bold?: boolean }[];
}

export interface RoleCvDraft {
  role: CvRole;
  blocks: RoleCvBlock[];
  text: string;
  omitted: string[];
}

export interface RoleNote {
  role: CvRole;
  supported: boolean;
  reason: string;
}

export interface RoleCvSet {
  cvs: RoleCvDraft[];
  notes: RoleNote[];
}

export function isCvRole(value: unknown): value is CvRole {
  return CV_ROLES.some((role) => role === value);
}

export function parseRoleNotes(value: unknown): RoleNote[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const note = entry as Partial<RoleNote> | null;
    return note && isCvRole(note.role) && typeof note.reason === 'string'
      ? [{ role: note.role, supported: note.supported === true, reason: note.reason }]
      : [];
  });
}
