import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fakeTable } from '../fake-table';
import { type RunsDb, stopUserRun } from './user-runs';

function setup() {
  const executionRun = fakeTable([
    { id: 'r1', userId: 'a', status: 'QUEUED', cancelRequestedAt: null },
    { id: 'r2', userId: 'a', status: 'RUNNING', cancelRequestedAt: null },
    { id: 'r3', userId: 'b', status: 'QUEUED', cancelRequestedAt: null },
  ]);
  return { db: { executionRun } as unknown as RunsDb, executionRun };
}

describe('stopUserRun', () => {
  it('rejects a run owned by someone else and leaves it untouched', async () => {
    const { db, executionRun } = setup();
    assert.equal(await stopUserRun(db, 'a', 'r3', new Date()), 'not-found');
    assert.equal(executionRun.rows[2]?.status, 'QUEUED');
  });

  it('cancels the caller queued run', async () => {
    const { db, executionRun } = setup();
    assert.equal(await stopUserRun(db, 'a', 'r1', new Date()), 'cancelled');
    assert.equal(executionRun.rows[0]?.status, 'CANCELLED');
  });

  it('requests cancellation of the caller running run', async () => {
    const { db, executionRun } = setup();
    assert.equal(await stopUserRun(db, 'a', 'r2', new Date()), 'cancel-requested');
    assert.notEqual(executionRun.rows[1]?.cancelRequestedAt, null);
  });
});
