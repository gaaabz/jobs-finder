import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fakeTable } from '../fake-table';
import { burnAllRejected, burnOne, type JobsDb, markApplied, markViewed } from './user-jobs';

function setup() {
  const userJob = fakeTable([
    { userId: 'a', jobId: 'j1', status: 'REJECTED', viewedAt: null, deletedAt: null },
    { userId: 'b', jobId: 'j1', status: 'REJECTED', viewedAt: null, deletedAt: null },
    { userId: 'b', jobId: 'j2', status: 'REJECTED', viewedAt: null, deletedAt: null },
  ]);
  const pipelineEvent = fakeTable([]);
  const db = {
    userJob,
    pipelineEvent,
    jobPosting: fakeTable([]),
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  } as unknown as JobsDb;
  return { db, userJob, pipelineEvent };
}

const rowOf = (table: ReturnType<typeof fakeTable>, userId: string, jobId: string) =>
  table.rows.find((row) => row.userId === userId && row.jobId === jobId);

describe('job actions', () => {
  it('marks only the caller row as viewed', async () => {
    const { db, userJob } = setup();
    await markViewed(db, 'a', 'j1', new Date());
    assert.notEqual(rowOf(userJob, 'a', 'j1')?.viewedAt, null);
    assert.equal(rowOf(userJob, 'b', 'j1')?.viewedAt, null);
  });

  it('applies to the caller row only', async () => {
    const { db, userJob } = setup();
    const from = await markApplied(db, 'a', 'j1', new Date());
    assert.equal(from, 'REJECTED');
    assert.equal(rowOf(userJob, 'a', 'j1')?.status, 'APPLIED');
    assert.equal(rowOf(userJob, 'b', 'j1')?.status, 'REJECTED');
  });

  it('cannot apply to a job the caller does not have', async () => {
    const { db } = setup();
    await assert.rejects(markApplied(db, 'a', 'j2', new Date()));
  });

  it('burns the caller row and tags the event with the caller', async () => {
    const { db, userJob, pipelineEvent } = setup();
    assert.equal(await burnOne(db, 'a', 'j1'), true);
    assert.notEqual(rowOf(userJob, 'a', 'j1')?.deletedAt, null);
    assert.equal(rowOf(userJob, 'b', 'j1')?.deletedAt, null);
    assert.deepEqual(
      pipelineEvent.rows.map((event) => event.userId),
      ['a'],
    );
  });

  it('refuses to burn another user job', async () => {
    const { db, userJob } = setup();
    assert.equal(await burnOne(db, 'a', 'j2'), false);
    assert.equal(rowOf(userJob, 'b', 'j2')?.deletedAt, null);
  });

  it('burns every rejected job of the caller and none of anyone else', async () => {
    const { db, userJob } = setup();
    assert.deepEqual(await burnAllRejected(db, 'b'), ['j1', 'j2']);
    assert.equal(rowOf(userJob, 'a', 'j1')?.deletedAt, null);
  });
});
