import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { fakeTable } from '../fake-table';
import { signIn, world } from '../test-support';

const jobs = await import('../jobs/actions');
const runs = await import('../runs/actions');

function seed() {
  const userJob = fakeTable([
    { userId: 'a', jobId: 'j1', status: 'REJECTED', viewedAt: null, deletedAt: null },
    { userId: 'b', jobId: 'j1', status: 'REJECTED', viewedAt: null, deletedAt: null },
    { userId: 'b', jobId: 'j2', status: 'REJECTED', viewedAt: null, deletedAt: null },
  ]);
  const executionRun = fakeTable([
    { id: 'run-a', userId: 'a', status: 'RUNNING', cancelRequestedAt: null },
    { id: 'run-b', userId: 'b', status: 'RUNNING', cancelRequestedAt: null, createdAt: new Date() },
  ]);
  const db = {
    userJob,
    executionRun,
    pipelineEvent: fakeTable([]),
    jobPosting: fakeTable([]),
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  world.prisma = db;
  return { userJob, executionRun, pipelineEvent: db.pipelineEvent };
}

const rowOf = (table: { rows: Record<string, unknown>[] }, userId: string, jobId: string) =>
  table.rows.find((row) => row.userId === userId && row.jobId === jobId);

describe('job actions never reach another user', () => {
  let db: ReturnType<typeof seed>;
  beforeEach(() => {
    db = seed();
    signIn('a');
  });

  it('markJobViewed touches only the caller UserJob', async () => {
    await jobs.markJobViewed('j1');
    assert.notEqual(rowOf(db.userJob, 'a', 'j1')?.viewedAt, null);
    assert.equal(rowOf(db.userJob, 'b', 'j1')?.viewedAt, null);
  });

  it('markJobApplied and dismissJob leave the other UserJob for the same job alone', async () => {
    await jobs.markJobApplied('j1');
    assert.equal(rowOf(db.userJob, 'a', 'j1')?.status, 'APPLIED');
    await jobs.dismissJob('j1');
    assert.equal(rowOf(db.userJob, 'a', 'j1')?.status, 'DISMISSED');
    assert.equal(rowOf(db.userJob, 'b', 'j1')?.status, 'REJECTED');
    assert.equal(rowOf(db.userJob, 'b', 'j1')?.viewedAt, null);
    assert.ok(db.pipelineEvent.rows.every((event) => event.userId === 'a'));
  });

  it('a job the caller has no UserJob for is not found and nothing is written', async () => {
    const before = JSON.stringify(db.userJob.rows);
    await jobs.markJobViewed('j2');
    assert.equal((await jobs.markJobApplied('j2')).ok, false);
    assert.equal((await jobs.dismissJob('j2')).ok, false);
    assert.equal((await jobs.burnJob('j2')).ok, false);
    assert.equal(JSON.stringify(db.userJob.rows), before);
    assert.equal(db.pipelineEvent.rows.length, 0);
  });

  it('burnJob and burnRejected soft-delete the caller rows only', async () => {
    assert.equal((await jobs.burnJob('j1')).ok, true);
    assert.notEqual(rowOf(db.userJob, 'a', 'j1')?.deletedAt, null);
    assert.equal(rowOf(db.userJob, 'b', 'j1')?.deletedAt, null);

    signIn('b');
    const burned = await jobs.burnRejected();
    assert.deepEqual(burned.ok && burned.ids.sort(), ['j1', 'j2']);
    assert.notEqual(rowOf(db.userJob, 'a', 'j1')?.deletedAt, null, 'untouched by b');

    db = seed();
    signIn('a');
    const own = await jobs.burnRejected();
    assert.deepEqual(own.ok && own.ids, ['j1']);
    assert.equal(rowOf(db.userJob, 'b', 'j1')?.deletedAt, null);
    assert.equal(rowOf(db.userJob, 'b', 'j2')?.deletedAt, null);
  });
});

describe('run actions never reach another user', () => {
  let db: ReturnType<typeof seed>;
  beforeEach(() => {
    db = seed();
    signIn('a');
  });

  it('stopRun on another user run is not found and the run is unchanged', async () => {
    const result = await runs.stopRun('run-b');
    assert.equal(result.ok, false);
    assert.equal(db.executionRun.rows.find((r) => r.id === 'run-b')?.cancelRequestedAt, null);
  });

  it('readRunProgress on another user run reads nothing', async () => {
    assert.equal(await runs.readRunProgress('run-b'), null);
  });

  it('stopRun on the caller own run works', async () => {
    assert.equal((await runs.stopRun('run-a')).ok, true);
    assert.notEqual(db.executionRun.rows.find((r) => r.id === 'run-a')?.cancelRequestedAt, null);
  });
});

describe('one active run per user', () => {
  it('a unique violation on insert reads as a run already in progress', async () => {
    const { Prisma } = await import('@jobs-finder/database');
    world.prisma = {
      searchQuery: fakeTable([{ userId: 'a', enabled: true, source: 'LINKEDIN' }]),
      systemSettings: fakeTable([]),
      userSettings: fakeTable([]),
      executionRun: {
        ...fakeTable([]),
        create: async () => {
          throw new Prisma.PrismaClientKnownRequestError('unique', {
            code: 'P2002',
            clientVersion: 'test',
          });
        },
      },
    };
    signIn('a');

    const result = await runs.queueRun();

    assert.deepEqual(result, {
      ok: false,
      message: 'A run is already in progress. Wait for it to finish before starting another.',
    });
  });

  it('a user with a run in flight cannot queue another, a different user can', async () => {
    const executionRun = fakeTable([{ id: 'run-a', userId: 'a', status: 'QUEUED' }]);
    world.prisma = {
      searchQuery: fakeTable([
        { userId: 'a', enabled: true, source: 'LINKEDIN' },
        { userId: 'b', enabled: true, source: 'LINKEDIN' },
      ]),
      systemSettings: fakeTable([]),
      userSettings: fakeTable([]),
      executionRun,
    };

    signIn('a');
    assert.equal((await runs.queueRun()).ok, false);
    signIn('b');
    assert.equal((await runs.queueRun()).ok, true);
    assert.equal(executionRun.rows.filter((row) => row.userId === 'a').length, 1);
  });
});
