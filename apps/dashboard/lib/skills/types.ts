import type { CvRole, RoleCvBlock, SavedSkillStatus } from '@jobs-finder/database';

export const MAX_SKILL_CHARS = 60;
export const MAX_DETAIL_CHARS = 300;

export interface SkillInput {
  id?: string;
  name: string;
  roles: CvRole[];
  entry: string | null;
  detail: string | null;
}

export interface SavedSkillView extends SkillInput {
  id: string;
  status: SavedSkillStatus;
}

export interface SkillsData {
  cvs: { role: CvRole; blocks: RoleCvBlock[]; text: string }[];
  skills: SavedSkillView[];
}
