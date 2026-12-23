import type {
  CandidateLevel,
  ProfileImportStatus,
  ProfileProposal,
  SkillLevel,
  WorkMode,
} from '@jobs-finder/database';

export const MAX_CV_CHARS = 60_000;
export const IMPORT_POLL_INTERVAL_MS = 2_000;

/** What the page needs about an import; the extracted text stays on the server. */
export interface ImportView {
  id: string;
  status: ProfileImportStatus;
  sourceFileName: string;
  error: string | null;
  createdAt: string;
  proposal: ProfileProposal | null;
  /** Set when a PROPOSED row holds a proposal that fails validation. */
  proposalError: string | null;
}

export function isImportInFlight(status: ProfileImportStatus): boolean {
  return status === 'QUEUED' || status === 'IN_PROGRESS';
}

// The database package's only entry pulls in Prisma, so client code gets its own lists.
// Records keep them exhaustive: a new enum value fails the typecheck here.
const WORK_MODE_SET: Record<WorkMode, true> = { ONSITE: true, REMOTE: true, HYBRID: true };
export const CANDIDATE_LEVEL_LABELS: Record<CandidateLevel, string> = {
  JUNIOR: 'Junior',
  SEMI_SENIOR: 'Semi-senior',
  SENIOR: 'Senior',
  STAFF: 'Staff',
  LEAD: 'Lead',
};
const SKILL_LEVEL_SET: Record<SkillLevel, true> = {
  expert: true,
  strong: true,
  working: true,
  familiar: true,
};
export const WORK_MODE_OPTIONS = Object.keys(WORK_MODE_SET) as WorkMode[];
export const CANDIDATE_LEVEL_OPTIONS = Object.keys(CANDIDATE_LEVEL_LABELS) as CandidateLevel[];
export const SKILL_LEVEL_OPTIONS = Object.keys(SKILL_LEVEL_SET) as SkillLevel[];

export const EXCLUSION_KEYS = [
  'excludedRoles',
  'excludedTechnologies',
  'excludedCompanies',
  'excludedLocations',
] as const;
export type ExclusionKey = (typeof EXCLUSION_KEYS)[number];

/** The active profile as the editor sees it: the proposal's fields plus the exclusions. */
export type EditableProfile = ProfileProposal & Record<ExclusionKey, string[]>;

export interface ActiveProfile {
  id: string;
  updatedAt: string;
  profile: EditableProfile;
}
