import type { SearchSchedule } from '@jobs-finder/database/schedule';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const GROUPS: Record<string, string> = {
  '1,2,3,4,5,6,0': 'Every day',
  '1,2,3,4,5': 'Weekdays',
  '6,0': 'Weekends',
};
const SHOWN_TIMES = 4;

export function everyHours(hours: number, first: string): string[] {
  const [start = 0, minutes = 0] = first.split(':').map(Number);
  return Array.from({ length: Math.floor(24 / hours) }, (_, index) => {
    const hour = (start + index * hours) % 24;
    return `${String(hour).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  }).sort();
}

export function describeSchedule({ days, times }: SearchSchedule): string {
  const ordered = WEEK.filter((day) => days.includes(day));
  const when = GROUPS[ordered.join()] ?? ordered.map((day) => DAY_NAMES[day]).join(', ');
  const at =
    times.length > SHOWN_TIMES
      ? `${times.length} times, ${times[0]} to ${times.at(-1)}`
      : times.join(', ');
  return `${when} · ${at}`;
}
