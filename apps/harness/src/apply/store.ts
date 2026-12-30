import { readFile } from 'node:fs/promises';
import {
  type CvRole,
  isUniqueViolation,
  type Prisma,
  prisma,
  type RoleCv,
  withSkills,
} from '@jobs-finder/database';
import type { AttemptField, GivenAnswers } from '@jobs-finder/database/apply-browser';
import { postingKeysFor } from '../pipeline/events';
import { isEasyApply } from './company-link';

const WAITING_LIMIT = 5;
const MAX_NOTES_CHARS = 120_000;

const attemptSelect = {
  id: true,
  userId: true,
  jobId: true,
  status: true,
  automatic: true,
  applyUrl: true,
  fields: true,
  submitClickedAt: true,
  job: {
    select: {
      title: true,
      company: true,
      location: true,
      description: true,
      postings: {
        orderBy: { isPrimary: 'desc' },
        select: { sourceUrl: true, applicationUrl: true },
      },
    },
  },
} satisfies Prisma.ApplicationAttemptSelect;

export type AttemptRow = Prisma.ApplicationAttemptGetPayload<{ select: typeof attemptSelect }>;
export type AttemptChange = Pick<
  Prisma.ApplicationAttemptUncheckedUpdateManyInput,
  'status' | 'browserOpen' | 'readyToSend' | 'applyUrl' | 'message' | 'submitClickedAt'
> & { fields?: AttemptField[] };

export class AttemptStopped extends Error {}

export interface ApplyStore {
  recover(): Promise<void>;
  queueAutomatic(): Promise<void>;
  claim(except?: readonly string[], easyApply?: boolean): Promise<AttemptRow | null>;
  status(id: string): Promise<AttemptRow['status'] | null>;
  given(id: string): Promise<GivenAnswers>;
  change(id: string, change: AttemptChange, from?: AttemptRow['status'][]): Promise<void>;
  blocked(row: AttemptRow): Promise<string | null>;
  submitted(row: AttemptRow, text: string): Promise<void>;
  cv(row: AttemptRow): Promise<{ role: CvRole; text: string; name: string } | null>;
  notes(userId: string): Promise<string | null>;
  memory(
    userId: string,
    site: string,
  ): Promise<{
    recipe: { clicks: string[]; blanks: string[] } | null;
    answers: { key: string; question: string; answer: string }[];
  }>;
  remember(
    userId: string,
    answers: readonly { key: string; question: string; answer: string }[],
    recipe: { sites: readonly string[]; clicks: string[]; blanks: string[] } | null,
  ): Promise<void>;
}

async function appliedElsewhere(userId: string, jobId: string): Promise<boolean> {
  const job = await prisma.job.findUnique({
    where: { id: jobId },
    select: { potentialDuplicateOfId: true, potentialDuplicates: { select: { id: true } } },
  });
  const related = [
    job?.potentialDuplicateOfId,
    ...(job?.potentialDuplicates.map((entry) => entry.id) ?? []),
  ].filter((id): id is string => typeof id === 'string');
  if (related.length === 0) return false;
  const [applied, sent] = await Promise.all([
    prisma.userJob.count({ where: { userId, jobId: { in: related }, status: 'APPLIED' } }),
    prisma.applicationAttempt.count({
      where: { userId, jobId: { in: related }, submitClickedAt: { not: null } },
    }),
  ]);
  return applied + sent > 0;
}

const EASY_APPLY = {
  applyUrl: { startsWith: 'https://www.linkedin.com/jobs/' },
} satisfies Prisma.ApplicationAttemptWhereInput;

export const prismaApplyStore: ApplyStore = {
  async recover() {
    await prisma.applicationAttempt.updateMany({
      where: { status: { in: ['FILLING', 'NEEDS_LINK', 'NEEDS_REVIEW', 'APPROVED'] } },
      data: { status: 'QUEUED', message: null },
    });
    await prisma.applicationAttempt.updateMany({
      where: { status: 'SUBMITTING' },
      data: {
        status: 'UNCERTAIN',
        message: 'The app closed while this application was being sent.',
      },
    });
    await prisma.applicationAttempt.updateMany({
      where: { browserOpen: true },
      data: { browserOpen: false },
    });
  },

  async queueAutomatic() {
    const users = await prisma.userSettings.findMany({
      where: { autoApply: true },
      select: { userId: true },
    });
    for (const { userId } of users) {
      const busy = await prisma.applicationAttempt.findMany({
        where: {
          userId,
          OR: [
            { status: { in: ['QUEUED', 'FILLING', 'NEEDS_LINK', 'NEEDS_REVIEW', 'UNCERTAIN'] } },
            { status: 'FAILED', automatic: true },
          ],
        },
        select: { status: true, applyUrl: true },
      });
      if (
        busy.some(
          ({ status, applyUrl }) =>
            status === 'FILLING' || (status === 'QUEUED' && !isEasyApply(applyUrl)),
        )
      )
        continue;
      if (busy.length >= WAITING_LIMIT) continue;
      const next = await prisma.userJob.findFirst({
        where: {
          userId,
          status: 'PASSED',
          deletedAt: null,
          job: { closedAt: null, applications: { none: { userId } } },
        },
        orderBy: { score: { sort: 'desc', nulls: 'last' } },
        select: { jobId: true },
      });
      if (!next) continue;
      try {
        await prisma.applicationAttempt.create({
          data: { userId, jobId: next.jobId, automatic: true },
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
  },

  async claim(except = [], easyApply = true) {
    const row = await prisma.applicationAttempt.findFirst({
      where: {
        status: 'QUEUED',
        id: { notIn: [...except] },
        ...(easyApply ? {} : { OR: [{ applyUrl: null }, { NOT: EASY_APPLY }] }),
      },
      orderBy: [{ automatic: 'asc' }, { updatedAt: 'asc' }],
      select: attemptSelect,
    });
    if (!row) return null;
    const claimed = await prisma.applicationAttempt.updateMany({
      where: { id: row.id, status: 'QUEUED' },
      data: { status: 'FILLING', message: null, browserOpen: false, answers: {} },
    });
    return claimed.count === 1 ? row : null;
  },

  async status(id) {
    const row = await prisma.applicationAttempt.findUnique({
      where: { id },
      select: { status: true },
    });
    return row?.status ?? null;
  },

  async given(id) {
    const row = await prisma.applicationAttempt.findUnique({
      where: { id },
      select: { answers: true },
    });
    return (row?.answers ?? {}) as unknown as GivenAnswers;
  },

  async change(id, { fields, ...change }, from) {
    const changed = await prisma.applicationAttempt.updateMany({
      where: { id, status: from ? { in: from } : { notIn: ['CANCELLED', 'SUBMITTED'] } },
      data: {
        ...change,
        ...(fields ? { fields: fields as unknown as Prisma.InputJsonValue } : {}),
      },
    });
    if (changed.count === 0) throw new AttemptStopped('The application was stopped');
  },

  async blocked({ userId, jobId }) {
    const row = await prisma.userJob.findUnique({
      where: { userId_jobId: { userId, jobId } },
      select: { status: true, deletedAt: true, job: { select: { closedAt: true } } },
    });
    if (!row || row.deletedAt || row.status === 'DISMISSED')
      return 'This job is no longer in your list.';
    if (row.status === 'APPLIED') return 'You already applied to this job.';
    if (row.job.closedAt) return 'This job is closed.';
    if (await appliedElsewhere(userId, jobId))
      return 'You already applied to this same job from another site.';
    return null;
  },

  async submitted({ id, userId, jobId }, text) {
    const now = new Date();
    const keys = await postingKeysFor([jobId]);
    await prisma.$transaction(async (tx) => {
      await tx.applicationAttempt.update({
        where: { id },
        data: {
          status: 'SUBMITTED',
          submittedAt: now,
          submitClickedAt: now,
          confirmation: text,
          message: null,
        },
      });
      const where = { userId_jobId: { userId, jobId } };
      const before = await tx.userJob.findUnique({
        where,
        select: { status: true, viewedAt: true },
      });
      if (!before || before.status === 'APPLIED') return;
      await tx.userJob.update({
        where,
        data: { status: 'APPLIED', appliedAt: now, viewedAt: before.viewedAt ?? now },
      });
      await tx.pipelineEvent.create({
        data: {
          userId,
          jobId,
          type: before.status === 'REJECTED' ? 'RESCUED' : 'APPLIED',
          postingKey: keys.get(jobId) ?? `job:${jobId}`,
          payload: { from: before.status },
        },
      });
    });
  },

  async cv({ userId, jobId }) {
    const [cvs, userJob, settings, profile, skills] = await Promise.all([
      prisma.roleCv.findMany({ where: { userId }, orderBy: { rank: 'asc' } }),
      prisma.userJob.findUnique({
        where: { userId_jobId: { userId, jobId } },
        select: { cvRole: true, currentScore: { select: { cvRole: true } } },
      }),
      prisma.userSettings.findUnique({ where: { userId }, select: { scoringCvRole: true } }),
      prisma.candidateProfile.findFirst({
        where: { userId, isActive: true },
        select: { name: true },
      }),
      prisma.savedSkill.findMany({
        where: { userId, status: 'IN_CV' },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    const wanted = [userJob?.cvRole, settings?.scoringCvRole, userJob?.currentScore?.cvRole];
    const cv = wanted
      .map((role): RoleCv | undefined => cvs.find((entry) => entry.role === role))
      .concat(cvs[0])
      .find((entry) => entry !== undefined);
    return cv
      ? { role: cv.role, text: withSkills(cv, skills).text, name: profile?.name ?? 'Candidate' }
      : null;
  },

  async notes(userId) {
    const settings = await prisma.userSettings.findUnique({
      where: { userId },
      select: { answersFile: true },
    });
    if (!settings?.answersFile) return null;
    try {
      return (await readFile(settings.answersFile, 'utf8')).slice(0, MAX_NOTES_CHARS);
    } catch {
      throw new Error('I could not read your answers file. Choose it again.');
    }
  },

  async memory(userId, site) {
    const [recipe, answers] = await Promise.all([
      prisma.applyRecipe.findUnique({
        where: { userId_site: { userId, site } },
        select: { clicks: true, blanks: true },
      }),
      prisma.approvedAnswer.findMany({
        where: { userId },
        orderBy: { updatedAt: 'desc' },
        select: { key: true, question: true, answer: true },
      }),
    ]);
    return { recipe, answers };
  },

  async remember(userId, answers, recipe) {
    await prisma.$transaction(async (tx) => {
      for (const site of recipe?.sites ?? []) {
        const where = { userId_site: { userId, site } };
        const known = await tx.applyRecipe.findUnique({ where, select: { blanks: true } });
        const data = {
          ...(recipe && recipe.clicks.length > 0 ? { clicks: recipe.clicks } : {}),
          blanks: [...new Set([...(known?.blanks ?? []), ...(recipe?.blanks ?? [])])],
        };
        await tx.applyRecipe.upsert({ where, create: { userId, site, ...data }, update: data });
      }
      for (const answer of answers) {
        await tx.approvedAnswer.upsert({
          where: { userId_key: { userId, key: answer.key } },
          create: { userId, ...answer },
          update: { answer: answer.answer, question: answer.question },
        });
      }
    });
  },
};
