import 'server-only';
import type { AttemptField } from '@jobs-finder/database/apply-browser';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/session';
import type { ApplicationsView } from './types';

export async function readApplicationsView(): Promise<ApplicationsView> {
  const { id: userId } = await requireUser();
  const [rows, settings, answers] = await Promise.all([
    prisma.applicationAttempt.findMany({
      where: { userId, status: { not: 'CANCELLED' } },
      orderBy: { updatedAt: 'desc' },
      take: 100,
      include: { job: { select: { title: true, company: true } } },
    }),
    prisma.userSettings.findUnique({
      where: { userId },
      select: { autoApply: true, answersFile: true },
    }),
    prisma.approvedAnswer.findMany({
      where: { userId },
      orderBy: { question: 'asc' },
      select: { id: true, question: true, answer: true },
    }),
  ]);
  return {
    autoApply: settings?.autoApply ?? false,
    answersFile: settings?.answersFile ?? null,
    answers,
    items: rows.map((row) => ({
      id: row.id,
      jobId: row.jobId,
      title: row.job.title,
      company: row.job.company,
      status: row.status,
      browserOpen: row.browserOpen,
      readyToSend: row.readyToSend,
      message: row.message,
      confirmation: row.confirmation,
      fields: row.fields as unknown as AttemptField[],
      createdAt: row.createdAt.toISOString(),
    })),
  };
}
