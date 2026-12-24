import { CvRole, type SavedSkillStatus } from './generated/enums';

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

export interface CvSkill {
  name: string;
  status: SavedSkillStatus;
  roles: CvRole[];
  entry: string | null;
  detail: string | null;
}

const SKILLS_HEADING =
  /skill|technolog|\bstack\b|\btools\b|habilidad|tecnolog|competenc|conocimiento|herramienta|aptitud/i;

export function blockText(block: RoleCvBlock): string {
  return block.runs.map((run) => run.text).join('');
}

export function mentions(text: string, name: string): boolean {
  const escaped = name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(
    text.toLowerCase(),
  );
}

function sectionEnd(blocks: readonly RoleCvBlock[], from: number, stops: string[]): number {
  const length = blocks.slice(from + 1).findIndex((block) => stops.includes(block.kind));
  return length < 0 ? blocks.length : from + 1 + length;
}

export function withSkills<T extends { role: CvRole; blocks: unknown; text: string }>(
  cv: T,
  skills: readonly CvSkill[],
): T {
  const added = skills.filter((skill) => skill.status === 'IN_CV' && skill.roles.includes(cv.role));
  if (added.length === 0) return cv;
  const blocks = [...(cv.blocks as RoleCvBlock[])];

  for (const { entry, detail } of added) {
    if (!entry || !detail) continue;
    const at = blocks.findIndex((block) => block.kind === 'h3' && blockText(block) === entry);
    if (at < 0) continue;
    const end = sectionEnd(blocks, at, ['h1', 'h2', 'h3', 'h4']);
    const last = blocks.slice(at, end).findLastIndex((block) => block.kind === 'li');
    blocks.splice(last < 0 ? end : at + last + 1, 0, {
      kind: 'li',
      runs: [{ text: detail }],
    });
  }

  const names = added.map((skill) => skill.name).filter((name) => !mentions(cv.text, name));
  if (names.length > 0) {
    const line: RoleCvBlock = { kind: 'p', runs: [{ text: names.join(', ') }] };
    const at = blocks.findIndex(
      (block) => block.kind === 'h2' && SKILLS_HEADING.test(blockText(block)),
    );
    if (at < 0) blocks.push({ kind: 'h2', runs: [{ text: 'Skills' }] }, line);
    else blocks.splice(sectionEnd(blocks, at, ['h1', 'h2']), 0, line);
  }
  return { ...cv, blocks, text: blocks.map(blockText).join('\n') };
}
