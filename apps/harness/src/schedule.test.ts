import assert from 'node:assert/strict';
import { test } from 'node:test';
import { queueScheduledRuns, type ScheduleDb } from './schedule';
import { fakeTable } from './test-fake-table';

type Row = Record<string, unknown>;

const at = (hours: number, minutes = 0) => new Date(2026, 11, 25, hours, minutes);

function setup({
  schedules = [{}],
  runs = [],
  settings = { searchPaused: false, enabledSources: ['LINKEDIN', 'HOWDY'] },
}: {
  schedules?: Row[];
  runs?: Row[];
  settings?: Row | null;
} = {}) {
  const user = { settings };
  const searchSchedule = fakeTable(
    schedules.map((schedule, index) => ({
      id: `s${index}`,
      userId: 'u1',
      enabled: true,
      source: null,
      times: ['08:00'],
      days: [0, 1, 2, 3, 4, 5, 6],
      catchUp: true,
      since: at(7),
      user,
      ...schedule,
    })),
  );
  const executionRun = fakeTable(
    runs.map((run) => ({
      userId: 'u1',
      source: null,
      createdAt: at(7, 30),
      finishedAt: null,
      ...run,
    })),
  );
  const searchQuery = fakeTable([
    { userId: 'u1', enabled: true, source: 'LINKEDIN' },
    { userId: 'u1', enabled: true, source: 'HOWDY' },
  ]);
  const tables = { searchSchedule, executionRun, searchQuery };
  const db = {
    ...tables,
    $transaction: async (work: (tx: unknown) => unknown) => work(tables),
  } as unknown as ScheduleDb;
  const scheduled = () =>
    executionRun.rows.filter((run) => run.trigger === 'SCHEDULED').map((run) => run.source);
  const finish = (createdAt: Date, finishedAt: Date) =>
    Object.assign(executionRun.rows.at(-1) as Row, { status: 'SUCCESS', createdAt, finishedAt });
  return { db, user, searchQuery, scheduled, finish };
}

test('queues one search when its time comes and not again', async () => {
  const { db, scheduled, finish } = setup();
  assert.equal(await queueScheduledRuns(db, at(7, 59)), 0);
  assert.equal(await queueScheduledRuns(db, at(8)), 1);
  finish(at(8), at(8, 5));
  assert.equal(await queueScheduledRuns(db, at(8, 6)), 0);
  assert.deepEqual(scheduled(), [null]);
});

test('two schedules at the same time search one after the other, however long the first takes', async () => {
  const { db, scheduled, finish } = setup({
    schedules: [
      { source: 'LINKEDIN', catchUp: false },
      { source: 'HOWDY', catchUp: false },
    ],
  });
  assert.equal(await queueScheduledRuns(db, at(8)), 1);
  assert.equal(await queueScheduledRuns(db, at(8, 20)), 0);
  finish(at(8), at(8, 40));
  assert.equal(await queueScheduledRuns(db, at(8, 41)), 1);
  assert.deepEqual(scheduled().sort(), ['HOWDY', 'LINKEDIN']);
  finish(at(8, 41), at(9));
  assert.equal(await queueScheduledRuns(db, at(9, 1)), 0);
});

test('a search of all sources covers the ones of a single source at the same time', async () => {
  const { db, scheduled } = setup({ schedules: [{ source: 'HOWDY' }, {}] });
  assert.equal(await queueScheduledRuns(db, at(8)), 1);
  assert.equal(await queueScheduledRuns(db, at(8, 30)), 0);
  assert.deepEqual(scheduled(), [null]);
});

test('a search that ran after that time counts as the scheduled one', async () => {
  const runs = [{ status: 'SUCCESS', finishedAt: at(8, 5) }];
  const { db } = setup({ runs });
  assert.equal(await queueScheduledRuns(db, at(8, 6)), 0);
  assert.equal(await queueScheduledRuns(db, at(8, 30)), 0);
  assert.equal(
    await queueScheduledRuns(setup({ schedules: [{ source: 'HOWDY' }], runs }).db, at(9)),
    0,
  );
});

test('a failed search or an earlier one does not count', async () => {
  const { db } = setup({
    runs: [
      { status: 'FAILED', finishedAt: at(8, 5) },
      { status: 'SUCCESS', finishedAt: at(7, 40) },
    ],
  });
  assert.equal(await queueScheduledRuns(db, at(8, 6)), 1);
});

test('waits for a search of another source and then runs', async () => {
  const running = { status: 'RUNNING', source: 'HOWDY' };
  assert.equal(await queueScheduledRuns(setup({ runs: [running] }).db, at(8)), 0);
  const done = { status: 'SUCCESS', source: 'HOWDY', finishedAt: at(8, 2) };
  assert.equal(await queueScheduledRuns(setup({ runs: [done] }).db, at(8, 3)), 1);
});

test('without catch-up a missed search is skipped, unless another search held it back', async () => {
  const schedules = [{ catchUp: false }];
  const { db } = setup({ schedules });
  assert.equal(await queueScheduledRuns(db, at(11)), 0);
  assert.equal(await queueScheduledRuns(setup({ schedules }).db, at(8, 5)), 1);
  assert.equal(await queueScheduledRuns(setup().db, at(11)), 1);

  const later = { status: 'SUCCESS', source: 'HOWDY', createdAt: at(11), finishedAt: at(11, 20) };
  assert.equal(await queueScheduledRuns(setup({ schedules, runs: [later] }).db, at(11, 21)), 0);
});

test('skips the slot while search is paused, so resuming does not start one', async () => {
  const { db, user } = setup({ settings: { searchPaused: true, enabledSources: ['LINKEDIN'] } });
  assert.equal(await queueScheduledRuns(db, at(8)), 0);
  Object.assign(user.settings as Row, { searchPaused: false });
  assert.equal(await queueScheduledRuns(db, at(9)), 0);
});

test('does nothing when it is off or its saved search has no source that is on', async () => {
  const { db, searchQuery } = setup();
  searchQuery.rows.length = 0;
  assert.equal(await queueScheduledRuns(db, at(8)), 0);
  assert.equal(await queueScheduledRuns(setup({ schedules: [{ enabled: false }] }).db, at(8)), 0);
  const off = setup({
    schedules: [{ source: 'HOWDY' }],
    settings: { searchPaused: false, enabledSources: ['LINKEDIN'] },
  });
  assert.equal(await queueScheduledRuns(off.db, at(8)), 0);
  assert.equal(await queueScheduledRuns(setup({ settings: null }).db, at(8)), 1);
});
