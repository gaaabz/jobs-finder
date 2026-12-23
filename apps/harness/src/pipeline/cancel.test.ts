import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isRunCancelled, RunCancelledError, watchForCancel } from './cancel';
import { closeOrphanedRuns, ORPHANED_RUN_ERROR, staleRunFilters } from './stale';

test('watchForCancel aborts the run with RunCancelledError once a cancel is requested', async () => {
  let requested = false;
  const watch = watchForCancel('run-1', undefined, {
    intervalMs: 5,
    check: async () => requested,
  });

  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(watch.signal.aborted, false);

  requested = true;
  await new Promise((resolve) => setTimeout(resolve, 30));
  watch.stop();

  assert.equal(isRunCancelled(watch.signal), true);
  assert.ok(watch.signal.reason instanceof RunCancelledError);
});

test('watchForCancel follows a process abort without calling it a cancel', () => {
  const process = new AbortController();
  const watch = watchForCancel('run-1', process.signal, { check: async () => false });

  process.abort(new Error('SIGTERM'));
  watch.stop();

  assert.equal(watch.signal.aborted, true);
  assert.equal(isRunCancelled(watch.signal), false);
});

test('a failing cancel check never aborts the run', async () => {
  const watch = watchForCancel('run-1', undefined, {
    intervalMs: 5,
    check: async () => {
      throw new Error('database unavailable');
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 20));
  watch.stop();

  assert.equal(watch.signal.aborted, false);
});

test('stale reclaim only ever matches RUNNING runs, so CANCELLED ones are left alone', () => {
  const cutoff = new Date('2026-09-30T00:00:00Z');
  const { cancelled, abandoned } = staleRunFilters(cutoff);

  assert.equal(cancelled.status, 'RUNNING');
  assert.equal(abandoned.status, 'RUNNING');
  assert.deepEqual(cancelled.startedAt, { lt: cutoff });
  assert.deepEqual(cancelled.cancelRequestedAt, { not: null });
  assert.equal(abandoned.cancelRequestedAt, null);
});

test('startup closes every RUNNING run: CANCELLED if a stop was requested, else FAILED', async () => {
  const runs = [
    { id: 'stopping', status: 'RUNNING', cancelRequestedAt: new Date(), error: null },
    { id: 'searching', status: 'RUNNING', cancelRequestedAt: null, error: null },
    { id: 'queued', status: 'QUEUED', cancelRequestedAt: null, error: null },
    { id: 'done', status: 'SUCCESS', cancelRequestedAt: null, error: null },
  ] as {
    id: string;
    status: string;
    cancelRequestedAt: Date | null;
    error: string | null;
    finishedAt?: unknown;
  }[];

  const result = await closeOrphanedRuns(async ({ where, data }) => {
    const wantsCancel = where.cancelRequestedAt !== null;
    const matched = runs.filter(
      (run) => run.status === where.status && (run.cancelRequestedAt !== null) === wantsCancel,
    );
    for (const run of matched) Object.assign(run, data);
    return { count: matched.length };
  });

  assert.deepEqual(result, { cancelled: 1, failed: 1 });
  const byId = Object.fromEntries(runs.map((run) => [run.id, run]));
  assert.equal(byId.stopping?.status, 'CANCELLED');
  assert.equal(byId.searching?.status, 'FAILED');
  assert.equal(byId.searching?.error, ORPHANED_RUN_ERROR);
  assert.ok(byId.searching?.finishedAt instanceof Date);
  assert.ok(byId.stopping?.finishedAt instanceof Date);
  assert.equal(byId.queued?.status, 'QUEUED');
  assert.equal(byId.done?.status, 'SUCCESS');
});
