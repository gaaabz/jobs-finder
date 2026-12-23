import 'server-only';
import { type ProfileProposal, profileColumns } from '@jobs-finder/database';
import { prisma } from '@/lib/db';
import { type FieldKey, mergeProposal } from './merge';
import { toProposalShape } from './queries';

export class ImportNotPending extends Error {}

/**
 * Writes the reviewed values onto a profile and marks the import ACCEPTED, together.
 * `profileId` null creates the user's active profile. Exclusions and isActive are never touched:
 * the CV cannot state them. Empty values only replace current ones listed in `cleared`.
 */
export async function applyImport(
  userId: string,
  importId: string,
  values: ProfileProposal,
  cleared: readonly FieldKey[],
  profileId: string | null,
): Promise<string> {
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.profileImport.updateMany({
      where: { id: importId, userId, status: 'PROPOSED' },
      data: { status: 'ACCEPTED' },
    });
    if (claimed.count !== 1) throw new ImportNotPending();

    let profileIdWritten: string;
    if (profileId === null) {
      const created = await tx.candidateProfile.create({
        data: { ...profileColumns(values), userId, name: values.name ?? '', isActive: true },
      });
      profileIdWritten = created.id;
    } else {
      const existing = await tx.candidateProfile.findFirstOrThrow({
        where: { id: profileId, userId },
      });
      const merged = mergeProposal(toProposalShape(existing), values, cleared);
      await tx.candidateProfile.update({
        where: { id: profileId },
        data: { ...profileColumns(merged), name: merged.name ?? existing.name },
      });
      profileIdWritten = profileId;
    }

    await tx.profileImport.update({
      where: { id: importId },
      data: { profileId: profileIdWritten },
    });
    return profileIdWritten;
  });
}
