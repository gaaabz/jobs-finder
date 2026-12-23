import 'server-only';
import {
  type CandidateProfile,
  type ProfileImport,
  type ProfileProposal,
  validateDistilledProfile,
  validateProfileProposal,
} from '@jobs-finder/database';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/session';
import type { ActiveProfile, ImportView } from './types';

const EMPTY_DISTILLED: ProfileProposal['distilled'] = {
  skills: [],
  highlights: [],
  fundamentals: [],
  domains: [],
  seniority: null,
  leadership: null,
};

export function toImportView(row: ProfileImport): ImportView {
  let proposal: ProfileProposal | null = null;
  let proposalError: string | null = null;
  if (row.status === 'PROPOSED') {
    const result = validateProfileProposal(row.proposal);
    if (result.ok) proposal = result.value;
    else proposalError = result.error;
  }
  return {
    id: row.id,
    status: row.status,
    sourceFileName: row.sourceFileName,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    proposal,
    proposalError,
  };
}

export async function getLatestImport(): Promise<ImportView | null> {
  const user = await requireUser();
  const row = await prisma.profileImport.findFirst({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
  });
  return row === null ? null : toImportView(row);
}

/** The active profile in the proposal's shape, so the review can compare field by field. */
export function toProposalShape(profile: CandidateProfile): ProfileProposal {
  const skills = validateProfileProposal({ skills: profile.skills });
  const distilled = validateDistilledProfile(profile.distilled ?? {});
  return {
    name: profile.name,
    summary: profile.summary,
    yearsExperience: profile.yearsExperience,
    preferredRoles: profile.preferredRoles,
    preferredLocations: profile.preferredLocations,
    workModes: profile.workModes,
    languages: profile.languages,
    skills: skills.ok ? skills.value.skills : {},
    salaryMin: profile.salaryMin,
    salaryCurrency: profile.salaryCurrency,
    distilled: distilled.ok ? distilled.value : EMPTY_DISTILLED,
  };
}

export async function getActiveProfile(): Promise<ActiveProfile | null> {
  const user = await requireUser();
  const profile = await prisma.candidateProfile.findFirst({
    where: { userId: user.id, isActive: true },
    orderBy: { updatedAt: 'desc' },
  });
  if (profile === null) return null;
  return {
    id: profile.id,
    updatedAt: profile.updatedAt.toISOString(),
    profile: {
      ...toProposalShape(profile),
      excludedRoles: profile.excludedRoles,
      excludedTechnologies: profile.excludedTechnologies,
      excludedCompanies: profile.excludedCompanies,
      excludedLocations: profile.excludedLocations,
    },
  };
}
