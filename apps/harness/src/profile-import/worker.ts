import type { CvRole, Prisma, ProfileProposal, RoleCvSet } from '@jobs-finder/database';
import { CV_ROLE_LABELS, CV_ROLES, mentions, prisma, profileColumns } from '@jobs-finder/database';
import { sleep } from '../lib/http';
import { type Logger, logger } from '../lib/logger';
import { QuotaExhaustedError } from '../scoring/types';
import { type ProfileExtractor, toProposal } from './extraction';
import { LocalProfileExtractor } from './local-extractor';

/** Longer than one local CLI call, so a live call never loses its row. */
export const IMPORT_LEASE_MS = 15 * 60_000;
export const IMPORT_MAX_ATTEMPTS = 2;
const IMPORT_POLL_MS = 5_000;
const IMPORT_QUOTA_COOLDOWN_MS = 15 * 60_000;
const EXTRACTOR_RETRY_MS = 5 * 60_000;

export interface ImportRow {
  id: string;
  text: string;
  attempts: number;
  roles: readonly CvRole[];
  skills?: readonly { id: string; name: string }[];
}

export interface CheckedSkill {
  id: string;
  covered: boolean;
}

/** The worker's view of ProfileImport; injectable so the worker is testable without a database. */
export interface ProfileImportStore {
  /** Leases the oldest QUEUED row (or an IN_PROGRESS one whose lease expired); never the same row twice. */
  claim(leaseMs: number): Promise<ImportRow | null>;
  propose(
    id: string,
    proposal: ProfileProposal,
    model: string,
    promptVersion: string,
    roleCvs: RoleCvSet | null,
    checked: readonly CheckedSkill[],
  ): Promise<void>;
  /** Back to QUEUED with the attempt counted. */
  retry(id: string, error: string, attempts: number): Promise<void>;
  fail(id: string, error: string, attempts: number): Promise<void>;
  /** Back to QUEUED without counting an attempt. */
  release(id: string): Promise<void>;
}

export type ImportOutcome = 'idle' | 'proposed' | 'retry' | 'failed' | 'released' | 'quota';

async function checkSkills(
  row: ImportRow,
  extractor: ProfileExtractor,
  signal: AbortSignal | undefined,
  log: Logger,
): Promise<CheckedSkill[]> {
  const skills = row.skills ?? [];
  if (skills.length === 0) return [];
  const names = skills.map((skill) => skill.name);
  let covered = names.map((name) => mentions(row.text, name));
  try {
    covered = (await extractor.coveredSkills?.(row.text, names, signal)) ?? covered;
  } catch (error) {
    if (signal?.aborted || error instanceof QuotaExhaustedError) throw error;
    log.warn('skill check failed; comparing by name', { importId: row.id, error });
  }
  return skills.map(({ id }, index) => ({ id, covered: covered[index] === true }));
}

/**
 * Claims one import, extracts and validates its proposal.
 */
export async function processNextImport(
  store: ProfileImportStore,
  extractor: ProfileExtractor,
  signal?: AbortSignal,
  log: Logger = logger,
): Promise<ImportOutcome> {
  if (signal?.aborted) return 'idle';
  const row = await store.claim(IMPORT_LEASE_MS);
  if (!row) return 'idle';

  try {
    const [output, roleCvs, checked] = await Promise.all([
      extractor.extract(row.text, signal),
      extractor.buildRoleCvs?.(row.text, row.roles, signal) ?? null,
      checkSkills(row, extractor, signal, log),
    ]);
    const proposal = toProposal(output);
    if (!proposal.ok) throw new Error(`the extraction did not match the schema: ${proposal.error}`);
    await store.propose(
      row.id,
      proposal.value,
      extractor.model,
      extractor.promptVersion,
      roleCvs,
      checked,
    );
    log.info('CV import proposed', { importId: row.id });
    return 'proposed';
  } catch (error) {
    if (signal?.aborted) {
      await store.release(row.id);
      return 'released';
    }
    // Running out of quota says nothing about the CV, so it costs no attempt.
    if (error instanceof QuotaExhaustedError) {
      await store.release(row.id);
      log.warn('CV import paused: provider quota exhausted', { importId: row.id });
      return 'quota';
    }

    const message = error instanceof Error ? error.message : String(error);
    const attempts = row.attempts + 1;
    if (attempts >= IMPORT_MAX_ATTEMPTS) {
      await store.fail(row.id, message, attempts);
      log.warn('CV import failed for good', { importId: row.id, attempts, error: message });
      return 'failed';
    }
    await store.retry(row.id, message, attempts);
    log.warn('CV import failed, will retry', { importId: row.id, attempts, error: message });
    return 'retry';
  }
}

function claimable(now: Date): Prisma.ProfileImportWhereInput {
  return {
    OR: [
      { status: 'QUEUED' },
      { status: 'IN_PROGRESS', OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
    ],
  };
}

async function skillsToCheck(userId: string, row: { id: string; text: string }) {
  const previous = await prisma.profileImport.findFirst({
    where: {
      userId,
      id: { not: row.id },
      status: { in: ['PROPOSED', 'ACCEPTED', 'DISCARDED'] },
    },
    orderBy: { createdAt: 'desc' },
    select: { text: true },
  });
  if (previous?.text === row.text) return [];
  return prisma.savedSkill.findMany({ where: { userId }, select: { id: true, name: true } });
}

export const prismaProfileImports: ProfileImportStore = {
  async claim(leaseMs) {
    const now = new Date();
    const candidates = await prisma.profileImport.findMany({
      where: claimable(now),
      orderBy: { createdAt: 'asc' },
      take: 3,
      select: {
        id: true,
        text: true,
        attempts: true,
        userId: true,
        user: { select: { settings: { select: { targetRoles: true } } } },
      },
    });
    // The claim predicate is repeated in the conditional update, so a row another worker
    // took between the read and the write matches zero rows.
    for (const candidate of candidates) {
      const claimed = await prisma.profileImport.updateMany({
        where: { id: candidate.id, ...claimable(now) },
        data: { status: 'IN_PROGRESS', leaseUntil: new Date(now.getTime() + leaseMs) },
      });
      if (claimed.count === 1) {
        const { user, userId, ...row } = candidate;
        const chosen = user?.settings?.targetRoles ?? [];
        return {
          ...row,
          roles: chosen.length > 0 ? chosen : CV_ROLES,
          skills: userId ? await skillsToCheck(userId, row) : [],
        };
      }
    }
    return null;
  },

  async propose(id, proposal, model, promptVersion, roleCvs, checked) {
    await prisma.$transaction(async (tx) => {
      const { userId, sourceFileName } = await tx.profileImport.update({
        where: { id },
        data: {
          status: 'PROPOSED',
          proposal: proposal as unknown as Prisma.InputJsonValue,
          model,
          promptVersion,
          error: null,
          leaseUntil: null,
          ...(roleCvs ? { roleNotes: roleCvs.notes as unknown as Prisma.InputJsonValue } : {}),
        },
      });
      for (const covered of [true, false]) {
        const ids = checked.filter((skill) => skill.covered === covered).map((skill) => skill.id);
        if (ids.length === 0) continue;
        await tx.savedSkill.updateMany({
          where: { id: { in: ids } },
          data: { status: covered ? 'COVERED' : 'ASK' },
        });
      }
      if (!roleCvs || !userId) return;

      await tx.roleCv.deleteMany({
        where: { userId, role: { notIn: roleCvs.cvs.map((cv) => cv.role) } },
      });
      for (const [rank, { role, blocks, text, omitted }] of roleCvs.cvs.entries()) {
        const data = {
          rank,
          sourceFileName,
          blocks: blocks as unknown as Prisma.InputJsonValue,
          text,
          omitted,
        };
        await tx.roleCv.upsert({
          where: { userId_role: { userId, role } },
          create: { ...data, userId, role },
          update: data,
        });
      }

      if ((await tx.candidateProfile.count({ where: { userId, isActive: true } })) > 0) return;
      const settings = await tx.userSettings.findUnique({
        where: { userId },
        select: { targetRoles: true },
      });
      const chosen = settings?.targetRoles ?? [];
      const stated = chosen.length > 0 ? [] : proposal.preferredRoles;
      const roles = chosen.length > 0 ? chosen : roleCvs.cvs.map((cv) => cv.role);
      const profile = await tx.candidateProfile.create({
        data: {
          ...profileColumns(proposal),
          preferredRoles: stated.length > 0 ? stated : roles.map((role) => CV_ROLE_LABELS[role]),
          name: proposal.name ?? 'Candidate',
          userId,
          isActive: true,
        },
      });
      await tx.profileImport.update({
        where: { id },
        data: { status: 'ACCEPTED', profileId: profile.id },
      });
    });
  },

  async retry(id, error, attempts) {
    await prisma.profileImport.update({
      where: { id },
      data: { status: 'QUEUED', error, attempts, leaseUntil: null },
    });
  },

  async fail(id, error, attempts) {
    await prisma.profileImport.update({
      where: { id },
      data: { status: 'FAILED', error, attempts, leaseUntil: null },
    });
  },

  async release(id) {
    await prisma.profileImport.updateMany({
      where: { id, status: 'IN_PROGRESS' },
      data: { status: 'QUEUED', leaseUntil: null },
    });
  },
};

/**
 * Processes imports one at a time until the signal aborts. The extractor is built lazily.
 */
export async function runProfileImportWorker(
  signal: AbortSignal,
  store: ProfileImportStore = prismaProfileImports,
  createExtractor: () => ProfileExtractor = () => new LocalProfileExtractor(),
): Promise<void> {
  const log = logger.child({ worker: 'profile-import' });
  let extractor: ProfileExtractor | null = null;

  while (!signal.aborted) {
    let wait = IMPORT_POLL_MS;
    try {
      extractor ??= createExtractor();
      const outcome = await processNextImport(store, extractor, signal, log);
      if (outcome === 'quota') wait = IMPORT_QUOTA_COOLDOWN_MS;
      else if (outcome !== 'idle') wait = 0;
    } catch (error) {
      log.error('profile import cycle failed, continuing', { error });
      if (!extractor) wait = EXTRACTOR_RETRY_MS;
    }
    if (wait === 0) continue;
    try {
      await sleep(wait, signal);
    } catch {
      return;
    }
  }
}
