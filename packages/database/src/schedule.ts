export interface SearchSchedule {
  times: string[];
  days: number[];
}

export const MAX_SCHEDULE_TIMES = 24;
export const MAX_SCHEDULES = 20;
export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const isList = (value: unknown): value is unknown[] => Array.isArray(value) && value.length > 0;

export function parseSchedule(times: unknown, days: unknown): SearchSchedule | null {
  if (!isList(times) || !isList(days)) return null;
  if (!times.every((time): time is string => typeof time === 'string' && TIME.test(time)))
    return null;
  if (!days.every((day): day is number => ALL_DAYS.includes(day as number))) return null;
  const uniqueTimes = [...new Set(times)].sort();
  if (uniqueTimes.length > MAX_SCHEDULE_TIMES) return null;
  return { times: uniqueTimes, days: [...new Set(days)].sort() };
}

function slotsAround(schedule: SearchSchedule, now: Date): Date[] {
  const slots: Date[] = [];
  for (let offset = -7; offset <= 7; offset++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    if (!schedule.days.includes(day.getDay())) continue;
    for (const time of schedule.times) {
      const [hours = 0, minutes = 0] = time.split(':').map(Number);
      slots.push(new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes));
    }
  }
  return slots.sort((a, b) => a.getTime() - b.getTime());
}

export function nextSlot(schedule: SearchSchedule, now: Date): Date | null {
  return slotsAround(schedule, now).find((slot) => slot > now) ?? null;
}

export function dueSlot(schedule: SearchSchedule & { since: Date }, now: Date): Date | null {
  const slot = slotsAround(schedule, now).findLast((candidate) => candidate <= now);
  return slot && slot > schedule.since ? slot : null;
}
