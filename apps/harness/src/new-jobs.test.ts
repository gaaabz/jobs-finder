import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findNewJobs, isStillWorking, type NewJobsDb } from './new-jobs';
import { fakeTable } from './test-fake-table';

const since = new Date('2026-12-25T10:00:00Z');
const later = new Date('2026-12-25T10:05:00Z');

const good = (id: string, score: number, extra: Record<string, unknown> = {}) => ({
  id,
  status: 'PASSED',
  score,
  deletedAt: null,
  viewedAt: null,
  job: { title: `Role ${id}`, company: 'Acme', closedAt: null },
  currentScore: { createdAt: later },
  ...extra,
});

const waiting = {
  status: 'DISCOVERED',
  deletedAt: null,
  scoringLeaseUntil: null,
  job: { closedAt: null },
  user: { candidateProfiles: [{ isActive: true }] },
};

function database(tables: Record<string, Record<string, unknown>[]> = {}) {
  return {
    userSettings: fakeTable(tables.userSettings ?? []),
    userJob: fakeTable(tables.userJob ?? []),
    executionRun: fakeTable(tables.executionRun ?? []),
    scrapeQueue: fakeTable(tables.scrapeQueue ?? []),
  } as unknown as NewJobsDb;
}

test('counts the unseen good jobs scored since the last look and names the best', async () => {
  const db = database({
    userJob: [
      good('a', 81),
      good('b', 93),
      good('seen', 99, { viewedAt: later }),
      good('old', 98, { currentScore: { createdAt: since } }),
      good('closed', 97, { job: { title: 'x', company: 'y', closedAt: later } }),
      good('rejected', 40, { status: 'REJECTED' }),
    ],
  });
  assert.deepEqual(await findNewJobs(db, since), {
    type: 'jobs-finder:new-jobs',
    count: 2,
    best: 'Role b, Acme (93%)',
  });
});

test('says nothing without new jobs or when the user turned it off', async () => {
  assert.equal(await findNewJobs(database(), since), null);
  const muted = { userJob: [good('a', 81)], userSettings: [{ notifyNewJobs: false }] };
  assert.equal(await findNewJobs(database(muted), since), null);
});

test('waits for the search, the details and the scoring, but not for scoring on hold', async () => {
  const ready = { isAccepting: () => true, isWorking: () => false };
  const hold = { isAccepting: () => false, isWorking: () => false };
  const busy = { isAccepting: () => true, isWorking: () => true };
  const working = (tables: Parameters<typeof database>[0], scoring = ready) =>
    isStillWorking(database(tables), scoring, later);

  assert.equal(await working({}), false);
  assert.equal(await working({}, busy), true);
  assert.equal(await working({ executionRun: [{ status: 'RUNNING' }] }), true);
  assert.equal(await working({ scrapeQueue: [{ status: 'PENDING' }] }), true);
  const paused = [{ searchPaused: true }];
  assert.equal(
    await working({ scrapeQueue: [{ status: 'PENDING' }], userSettings: paused }),
    false,
    'a paused search leaves its cards waiting',
  );
  assert.equal(await working({ userJob: [waiting] }), true);
  assert.equal(await working({ userJob: [waiting] }, hold), false);
});
