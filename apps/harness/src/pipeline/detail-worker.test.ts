import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SourceName } from '@jobs-finder/database';
import type { JobSource } from '../sources/types';
import {
  DETAIL_MAX_ATTEMPTS,
  type DetailWorkerDeps,
  detailRetryDelayMs,
  processNextCard,
} from './detail-worker';
import { PipelineEvents } from './events';
import { discoverSource } from './ingest';
import type { PersistResult } from './persist';
import {
  eventRecorder,
  FakeCardSource,
  fakeQuery,
  listingSource,
  memoryQueue,
  rawCard,
  silentLog,
} from './test-fakes';

function setup(sources: JobSource[], options: { persist?: () => Promise<PersistResult> } = {}) {
  let clock = Date.parse('2026-09-30T12:00:00Z');
  const queue = memoryQueue(() => clock);
  const rec = eventRecorder();
  const persisted: string[] = [];
  const deps: DetailWorkerDeps = {
    store: queue.store,
    sourceFor: (name: SourceName) => sources.find((source) => source.name === name),
    loadQuery: async (id) => fakeQuery({ id, seniorities: ['MID_SENIOR'] }),
    matchersFor: async () => [{ userId: 'user-1', searchQueryId: 'query-1' }],
    markFiltered: async () => undefined,
    linkUserJobs: async () => undefined,
    persist: async (job) => {
      if (options.persist) return options.persist();
      persisted.push(job.externalJobId);
      return { result: 'created', jobId: `job-${job.externalJobId}` };
    },
    eventsFor: (runId) => new PipelineEvents(runId, rec.writer),
    pace: async () => undefined,
    now: () => new Date(clock),
    log: silentLog,
  };
  const enqueueAll = (source: JobSource) =>
    discoverSource(source, fakeQuery({ source: source.name }), {
      enqueue: (entries) => queue.enqueue(entries),
      events: eventRecorder().sink,
    });
  return {
    queue,
    rec,
    deps,
    persisted,
    enqueueAll,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const rowsByKey = (queue: ReturnType<typeof memoryQueue>) =>
  Object.fromEntries([...queue.rows.values()].map((row) => [row.postingKey, row]));

test('the detail worker fetches, persists and marks the row DONE, emitting events in order', async () => {
  const source = new FakeCardSource([rawCard('1')]);
  const { queue, rec, deps, enqueueAll } = setup([source]);
  await enqueueAll(source);

  assert.equal(await processNextCard(deps), true);

  assert.deepEqual(
    rec.events.map((event) => event.type),
    ['DETAIL_FETCHING', 'DETAIL_FETCHED', 'PERSISTED'],
  );
  assert.ok(rec.events.every((event) => event.postingKey === 'LINKEDIN:1'));
  assert.equal(rec.events[2]?.jobId, 'job-1');
  const row = rowsByKey(queue)['LINKEDIN:1'];
  assert.equal(row?.status, 'DONE');
  assert.equal(row?.jobId, 'job-1');
  assert.equal(await processNextCard(deps), false, 'nothing left to claim');
});

test('a posting the criteria drop is marked FILTERED and never persisted', async () => {
  const source = new FakeCardSource([rawCard('1')], { seniority: 'DIRECTOR' });
  const { queue, rec, deps, persisted, enqueueAll } = setup([source]);
  await enqueueAll(source);

  await processNextCard(deps);

  assert.equal(rowsByKey(queue)['LINKEDIN:1']?.status, 'FILTERED');
  assert.deepEqual(persisted, []);
  assert.deepEqual(rec.events.at(-1)?.payload, { reason: 'seniority' });
});

test('a listing-only posting skips the detail fetch', async () => {
  const source = listingSource(['a']);
  const { queue, rec, deps, enqueueAll } = setup([source]);
  await enqueueAll(source);

  await processNextCard(deps);

  assert.deepEqual(
    rec.events.map((event) => event.type),
    ['PERSISTED'],
  );
  assert.equal(rowsByKey(queue)['SOMEWHERE:a']?.status, 'DONE');
});

test('a failing card is retried with backoff and marked FAILED after 3 attempts', async () => {
  const source = new FakeCardSource([rawCard('1')]);
  source.detailError = () => new Error('HTTP 429');
  const { queue, rec, deps, enqueueAll, advance } = setup([source]);
  await enqueueAll(source);

  await processNextCard(deps);
  let row = rowsByKey(queue)['LINKEDIN:1'];
  assert.equal(row?.status, 'PENDING');
  assert.equal(row?.attempts, 1);
  assert.match(row?.lastError ?? '', /HTTP 429/);
  assert.equal(await processNextCard(deps), false, 'not claimable during its backoff');

  for (let attempt = 1; attempt < DETAIL_MAX_ATTEMPTS; attempt++) {
    advance(detailRetryDelayMs(attempt) + 1);
    assert.equal(await processNextCard(deps), true);
  }

  row = rowsByKey(queue)['LINKEDIN:1'];
  assert.equal(row?.status, 'FAILED');
  assert.equal(row?.attempts, DETAIL_MAX_ATTEMPTS);
  assert.deepEqual(source.fetched, ['1', '1', '1']);
  assert.deepEqual(rec.events.at(-1), {
    type: 'FILTERED_OUT',
    postingKey: 'LINKEDIN:1',
    payload: { reason: 'failed' },
    runId: 'run-1',
  });
});

test('a failed persist counts as an attempt instead of dropping the card', async () => {
  const source = new FakeCardSource([rawCard('1')]);
  const { queue, deps, enqueueAll } = setup([source], {
    persist: async () => ({ result: 'failed' }),
  });
  await enqueueAll(source);

  await processNextCard(deps);

  const row = rowsByKey(queue)['LINKEDIN:1'];
  assert.equal(row?.status, 'PENDING');
  assert.equal(row?.attempts, 1);
});

test('two workers draining at once never take the same row', async () => {
  const source = new FakeCardSource(['1', '2', '3', '4', '5'].map(rawCard));
  const { queue, deps, persisted, enqueueAll } = setup([source]);
  await enqueueAll(source);

  const drain = async () => {
    while (await processNextCard(deps)) {}
  };
  await Promise.all([drain(), drain()]);

  assert.deepEqual([...persisted].sort(), ['1', '2', '3', '4', '5']);
  assert.deepEqual([...source.fetched].sort(), ['1', '2', '3', '4', '5']);
  assert.ok([...queue.rows.values()].every((row) => row.status === 'DONE'));
});

test('a stopped search leaves its queued cards for the worker to drain', async () => {
  const controller = new AbortController();
  const source = new FakeCardSource(['1', '2', '3'].map(rawCard), {
    beforeCard: (index) => {
      if (index === 2) controller.abort();
    },
  });
  const { queue, deps } = setup([source]);

  await assert.rejects(
    discoverSource(
      source,
      fakeQuery(),
      { enqueue: (entries) => queue.enqueue(entries), events: eventRecorder().sink },
      { signal: controller.signal },
    ),
  );
  assert.equal(queue.rows.size, 2);
  assert.ok([...queue.rows.values()].every((row) => row.status === 'PENDING'));

  while (await processNextCard(deps)) {}
  assert.ok([...queue.rows.values()].every((row) => row.status === 'DONE'));
});

test('shutdown mid-fetch hands the row back without counting an attempt', async () => {
  const controller = new AbortController();
  const source = new FakeCardSource([rawCard('1')], {
    detailGate: (signal) =>
      new Promise((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true })),
  });
  const { queue, deps, enqueueAll } = setup([source]);
  await enqueueAll(source);

  const processing = processNextCard(deps, controller.signal);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(rowsByKey(queue)['LINKEDIN:1']?.status, 'IN_PROGRESS');
  controller.abort();
  await processing;

  const row = rowsByKey(queue)['LINKEDIN:1'];
  assert.equal(row?.status, 'PENDING');
  assert.equal(row?.leaseUntil, null);
  assert.equal(row?.attempts, 0);
});

test('the politeness pause overlaps persisting but still ends before the next claim', async () => {
  const source = new FakeCardSource([rawCard('1')]);
  const { queue, deps, enqueueAll } = setup([source]);
  await enqueueAll(source);
  let endPause: () => void = () => undefined;
  deps.pace = () =>
    new Promise<void>((resolve) => {
      endPause = resolve;
    });

  let settled = false;
  const processing = processNextCard(deps).then(() => {
    settled = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(rowsByKey(queue)['LINKEDIN:1']?.status, 'DONE', 'persisted during the pause');
  assert.equal(settled, false, 'the worker still waits for the pause');
  endPause();
  await processing;
  assert.equal(settled, true);
});
