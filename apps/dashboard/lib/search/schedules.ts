import type { Prisma, SourceName } from '@jobs-finder/database';
import {
  ALL_DAYS,
  MAX_SCHEDULES,
  nextSlot,
  parseSchedule,
  type SearchSchedule,
} from '@jobs-finder/database/schedule';
import { readUserSettings, type SettingsDb } from '@/lib/settings/user-settings';

export interface ScheduleInput extends SearchSchedule {
  enabled: boolean;
  source: SourceName | null;
  catchUp: boolean;
}

export interface SavedSchedule extends ScheduleInput {
  id: string;
}

export type SchedulesDb = Pick<Prisma.TransactionClient, 'searchSchedule'>;

const FIELDS = {
  id: true,
  enabled: true,
  source: true,
  times: true,
  days: true,
  catchUp: true,
} as const;

export function readSchedules(db: SchedulesDb, userId: string): Promise<SavedSchedule[]> {
  return db.searchSchedule.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    select: FIELDS,
  });
}

export async function readReadySources(
  db: SettingsDb & Pick<Prisma.TransactionClient, 'searchQuery'>,
  userId: string,
): Promise<SourceName[]> {
  const { enabledSources } = await readUserSettings(db, userId);
  const queries = await db.searchQuery.findMany({
    where: { userId, enabled: true, source: { in: enabledSources } },
    select: { source: true },
  });
  return [...new Set(queries.map((query) => query.source))];
}

export async function addSchedule(
  db: SchedulesDb,
  userId: string,
  now: Date,
): Promise<SavedSchedule | null> {
  if ((await db.searchSchedule.count({ where: { userId } })) >= MAX_SCHEDULES) return null;
  return db.searchSchedule.create({
    data: { userId, times: ['08:00'], days: ALL_DAYS, since: now },
    select: FIELDS,
  });
}

export async function saveSchedule(
  db: SchedulesDb,
  userId: string,
  { id, enabled, source, catchUp, ...rest }: SavedSchedule,
  now: Date,
): Promise<boolean> {
  const schedule = parseSchedule(rest.times, rest.days);
  if (!schedule || typeof enabled !== 'boolean' || typeof catchUp !== 'boolean') return false;
  const before = await db.searchSchedule.findFirst({ where: { id, userId }, select: FIELDS });
  if (!before) return false;
  const moved =
    before.enabled !== enabled ||
    before.source !== source ||
    before.times.join() !== schedule.times.join() ||
    before.days.join() !== schedule.days.join();
  await db.searchSchedule.updateMany({
    where: { id, userId },
    data: { enabled, source, catchUp, ...schedule, ...(moved ? { since: now } : {}) },
  });
  return true;
}

export async function removeSchedule(db: SchedulesDb, userId: string, id: string): Promise<void> {
  await db.searchSchedule.deleteMany({ where: { id, userId } });
}

export function nextSearch(
  { enabled, source, ...schedule }: ScheduleInput,
  ready: readonly SourceName[],
  now: Date,
): Date | null {
  if (!enabled) return null;
  if (source === null ? ready.length === 0 : !ready.includes(source)) return null;
  return nextSlot(schedule, now);
}

export function nextSearchOf(
  schedules: readonly ScheduleInput[],
  ready: readonly SourceName[],
  now: Date,
): Date | null {
  const slots = schedules.flatMap((schedule) => nextSearch(schedule, ready, now) ?? []);
  return slots.length > 0 ? new Date(Math.min(...slots.map(Number))) : null;
}
