import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ALL_DAYS, MAX_SCHEDULES } from '@jobs-finder/database/schedule';
import { fakeTable } from '../fake-table';
import {
  addSchedule,
  nextSearchOf,
  readReadySources,
  readSchedules,
  removeSchedule,
  type SavedSchedule,
  type ScheduleInput,
  type SchedulesDb,
  saveSchedule,
} from './schedules';

const first = new Date(2026, 11, 25, 9);
const later = new Date(2026, 11, 25, 10);

function setup() {
  const base = { enabled: true, source: null, times: ['08:00'], days: ALL_DAYS, catchUp: true };
  const searchSchedule = fakeTable([
    { ...base, id: 'mine', userId: 'u1', since: first },
    { ...base, id: 'other', userId: 'u2', since: first },
  ]);
  const db = { searchSchedule } as unknown as SchedulesDb;
  return { db, rows: searchSchedule.rows, mine: { ...base, id: 'mine' } as SavedSchedule };
}

it('counts from now again only when what or when it searches changes', async () => {
  const { db, rows, mine } = setup();
  assert.equal(await saveSchedule(db, 'u1', { ...mine, catchUp: false }, later), true);
  assert.deepEqual([rows[0]?.catchUp, rows[0]?.since], [false, first]);

  assert.equal(await saveSchedule(db, 'u1', { ...mine, times: ['18:00', '08:00'] }, later), true);
  assert.deepEqual([rows[0]?.times, rows[0]?.since], [['08:00', '18:00'], later]);
});

it('refuses a schedule without days, with a bad time or of another user', async () => {
  const { db, rows, mine } = setup();
  const before = structuredClone(rows);
  assert.equal(await saveSchedule(db, 'u1', { ...mine, days: [] }, later), false);
  assert.equal(await saveSchedule(db, 'u1', { ...mine, times: ['25:00'] }, later), false);
  assert.equal(await saveSchedule(db, 'u1', { ...mine, id: 'other' }, later), false);
  await removeSchedule(db, 'u1', 'other');
  assert.deepEqual(rows, before);
  assert.deepEqual(
    (await readSchedules(db, 'u1')).map((schedule) => schedule.id),
    ['mine'],
  );
});

it('stops at the limit of schedules', async () => {
  const { db, rows } = setup();
  for (let index = 1; index < MAX_SCHEDULES; index++) await addSchedule(db, 'u1', first);
  assert.equal(await addSchedule(db, 'u1', first), null);
  assert.equal(rows.length, MAX_SCHEDULES + 1);
});

it('the next search is the earliest of the schedules that can search', async () => {
  const schedule = (patch: Partial<ScheduleInput>): ScheduleInput => ({
    enabled: true,
    source: null,
    times: ['20:00'],
    days: ALL_DAYS,
    catchUp: true,
    ...patch,
  });
  const all = [
    schedule({}),
    schedule({ source: 'LINKEDIN', times: ['18:00'] }),
    schedule({ source: 'HOWDY', times: ['12:00'] }),
    schedule({ enabled: false, times: ['11:00'] }),
  ];
  assert.deepEqual(nextSearchOf(all, ['LINKEDIN'], first), new Date(2026, 11, 25, 18));
  assert.equal(nextSearchOf(all, [], first), null);
  assert.equal(nextSearchOf([], ['LINKEDIN'], first), null);
});

it('a source is ready with a saved search and its switch on', async () => {
  const db = {
    userSettings: fakeTable([{ userId: 'u1', enabledSources: ['LINKEDIN', 'ATS'] }]),
    searchQuery: fakeTable([
      { userId: 'u1', enabled: true, source: 'LINKEDIN' },
      { userId: 'u1', enabled: true, source: 'HOWDY' },
      { userId: 'u2', enabled: true, source: 'ATS' },
    ]),
  } as unknown as Parameters<typeof readReadySources>[0];
  assert.deepEqual(await readReadySources(db, 'u1'), ['LINKEDIN']);
});
