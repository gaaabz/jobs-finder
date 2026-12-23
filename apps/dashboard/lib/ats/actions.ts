'use server';

import { Prisma } from '@jobs-finder/database';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import type { ActionResult } from '@/lib/jobs/actions';
import { requireUser } from '@/lib/session';
import {
  ATS_PROVIDERS,
  type AtsCompanyInput,
  type AtsCompanyRow,
  type AtsSelectionRow,
} from './types';

const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const NAME_MAX = 80;
const PROBE_TIMEOUT_MS = 10_000;

/** Must stay in step with the harness board URLs (`apps/harness/src/sources/ats`). */
const BOARD_URLS: Record<AtsCompanyInput['provider'], (slug: string) => string> = {
  GREENHOUSE: (slug) =>
    `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs`,
  LEVER: (slug) => `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`,
  ASHBY: (slug) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`,
};

export type AddAtsCompanyResult =
  | { ok: true; company: AtsCompanyRow }
  | { ok: false; message: string };

const SELECT = {
  id: true,
  provider: true,
  slug: true,
  name: true,
  enabled: true,
  lastError: true,
} as const;

export async function listAtsCompanies(): Promise<AtsCompanyRow[]> {
  await requireUser();
  return prisma.atsCompany.findMany({
    orderBy: [{ name: 'asc' }, { provider: 'asc' }],
    select: SELECT,
  });
}

/** The globally enabled catalog with the caller's own selection; companies are selected by default. */
export async function listAtsSelection(): Promise<AtsSelectionRow[]> {
  const user = await requireUser();
  const companies = await prisma.atsCompany.findMany({
    where: { enabled: true },
    orderBy: [{ name: 'asc' }, { provider: 'asc' }],
    select: { id: true, provider: true, slug: true, name: true },
  });
  const excluded = await prisma.userAtsCompanyExclusion.findMany({
    where: { userId: user.id },
    select: { atsCompanyId: true },
  });
  const excludedIds = new Set(excluded.map((row) => row.atsCompanyId));
  return companies.map((company) => ({ ...company, selected: !excludedIds.has(company.id) }));
}

/** Only the caller's own selection changes; the catalog and other users are untouched. */
export async function setAtsCompanySelected(id: string, selected: boolean): Promise<ActionResult> {
  const user = await requireUser();
  try {
    const company = await prisma.atsCompany.findFirst({
      where: { id, enabled: true },
      select: { id: true },
    });
    if (company === null) return { ok: false, message: 'That company is not in the catalog.' };

    const key = { userId: user.id, atsCompanyId: id };
    if (selected) {
      await prisma.userAtsCompanyExclusion.deleteMany({ where: key });
    } else {
      await prisma.userAtsCompanyExclusion.upsert({
        where: { userId_atsCompanyId: key },
        create: key,
        update: {},
      });
    }
    return { ok: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `Could not update the company: ${detail}.` };
  }
}

async function boardExists(provider: AtsCompanyInput['provider'], slug: string): Promise<boolean> {
  try {
    const response = await fetch(BOARD_URLS[provider](slug), {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (response.status !== 200) return false;
    await response.json();
    return true;
  } catch {
    return false;
  }
}

/** Adds a company only when its public board answers 200, so a typo never reaches a run. */
export async function addAtsCompany(input: AtsCompanyInput): Promise<AddAtsCompanyResult> {
  await requireUser();
  const slug = input.slug.trim();
  const name = input.name.trim();
  if (!ATS_PROVIDERS.some((provider) => provider.value === input.provider)) {
    return { ok: false, message: 'Pick Greenhouse, Lever or Ashby.' };
  }
  if (!SLUG_PATTERN.test(slug)) {
    return {
      ok: false,
      message: 'The board slug may only hold letters, digits, dots, dashes and underscores.',
    };
  }
  if (name.length === 0 || name.length > NAME_MAX) {
    return { ok: false, message: `Give the company a name of up to ${NAME_MAX} characters.` };
  }

  if (!(await boardExists(input.provider, slug))) {
    return {
      ok: false,
      message: `No public ${input.provider.toLowerCase()} board answered for "${slug}". Check the slug and the provider.`,
    };
  }

  try {
    const company = await prisma.atsCompany.create({
      data: { provider: input.provider, slug, name },
      select: SELECT,
    });
    revalidatePath('/');
    return { ok: true, company };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return { ok: false, message: `${name} is already on the list for that provider.` };
    }
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `Could not add the company: ${detail}.` };
  }
}

export async function setAtsCompanyEnabled(id: string, enabled: boolean): Promise<ActionResult> {
  await requireUser();
  try {
    await prisma.atsCompany.update({ where: { id }, data: { enabled } });
    return { ok: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `Could not update the company: ${detail}.` };
  }
}

export async function removeAtsCompany(id: string): Promise<ActionResult> {
  await requireUser();
  try {
    await prisma.atsCompany.delete({ where: { id } });
    return { ok: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `Could not remove the company: ${detail}.` };
  }
}
