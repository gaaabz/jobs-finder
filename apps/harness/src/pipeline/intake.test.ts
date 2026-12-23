import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SearchQuery } from '@jobs-finder/database';
import { PipelineEvents } from './events';
import { type Matcher, type SettleDeps, settlePosting, toQueueCard } from './ingest';
import { criteriaVerdict } from './normalize';
import { type EnqueueDb, enqueueCards, type PostingMatchRow } from './scrape-queue';
import { eventRecorder, FakeCardSource, fakeQuery, rawCard } from './test-fakes';

/** Shared state behind every user's intake, mirroring the unique keys of the real tables. */
function sharedDb(hydrated: Record<string, string> = {}) {
  const matches = new Map<string, PostingMatchRow & { filteredReason: string | null }>();
  const queue = new Map<string, 'PENDING' | 'FILTERED'>();
  const userJobs = new Set<string>();
  const db: EnqueueDb = {
    recordMatches: async (rows) => {
      const created: string[] = [];
      for (const row of rows) {
        const id = `${row.userId}|${row.postingKey}`;
        if (matches.has(id)) continue;
        matches.set(id, { ...row, filteredReason: null });
        created.push(row.postingKey);
      }
      return created;
    },
    findKnownPostings: async (pairs) =>
      pairs
        .filter((pair) => hydrated[`${pair.source}:${pair.externalJobId}`])
        .map((pair) => ({
          ...pair,
          jobId: hydrated[`${pair.source}:${pair.externalJobId}`] ?? '',
          seniority: 'DIRECTOR' as const,
          employmentType: null,
        })),
    linkUserJobs: async (userId, jobIds) => {
      for (const jobId of jobIds) userJobs.add(`${userId}|${jobId}`);
    },
    markFiltered: async (userId, postingKey, reason) => {
      const match = matches.get(`${userId}|${postingKey}`);
      if (match) match.filteredReason = reason;
    },
    reopenFiltered: async (keys) => {
      for (const key of keys) if (queue.get(key) === 'FILTERED') queue.set(key, 'PENDING');
    },
    insertSkippingDuplicates: async (rows) => {
      const fresh = rows.filter((row) => !queue.has(row.postingKey));
      for (const row of fresh) queue.set(row.postingKey, 'PENDING');
      return fresh.map((row) => ({ postingKey: row.postingKey }));
    },
  };
  return { db, matches, queue, userJobs };
}

const entry = (id: string, searchQueryId: string) => ({
  postingKey: `LINKEDIN:${id}`,
  source: 'LINKEDIN' as const,
  externalJobId: id,
  searchQueryId,
  card: toQueueCard(rawCard(id), 'card-only'),
});

const source = new FakeCardSource([]);
const wantsMid = fakeQuery({ id: 'q-a', seniorities: ['MID_SENIOR'] });
const wantsAny = fakeQuery({ id: 'q-b' });

/** Settles one hydrated posting against the matches in `shared`, recording every side effect. */
function settleWith(shared: ReturnType<typeof sharedDb>, queries: SearchQuery[]) {
  const persisted: (string | null)[] = [];
  const linked: string[] = [];
  const rec = eventRecorder();
  const deps: SettleDeps = {
    persist: async (job, searchQueryId) => {
      persisted.push(searchQueryId);
      return { result: 'created', jobId: `job-${job.externalJobId}` };
    },
    matchers: async (): Promise<Matcher[]> =>
      [...shared.matches.values()]
        .filter((m) => m.postingKey === 'LINKEDIN:1')
        .map((m) => ({ userId: m.userId, searchQueryId: m.searchQueryId })),
    loadQuery: async (id) => queries.find((query) => query.id === id) ?? null,
    markFiltered: (userId, reason) => shared.db.markFiltered(userId, 'LINKEDIN:1', reason),
    linkUsers: async (jobId, userIds) => {
      for (const userId of userIds) linked.push(`${userId}|${jobId}`);
    },
    events: rec.sink,
  };
  const outcome = settlePosting({ ...rawCard('1'), seniority: 'DIRECTOR' }, source, deps);
  return { outcome, persisted, linked, rec };
}

test('two users finding the same posting share one queue row and keep their own matches', async () => {
  const shared = sharedDb();

  const first = await enqueueCards([entry('1', 'q-a')], 'run-a', 'user-a', shared.db);
  const second = await enqueueCards([entry('1', 'q-b')], 'run-b', 'user-b', shared.db);

  assert.deepEqual([...first], ['LINKEDIN:1']);
  assert.equal(second.size, 0, 'the queue row exists, so it is not announced again');
  assert.equal(shared.queue.size, 1);
  assert.deepEqual([...shared.matches.keys()].sort(), ['user-a|LINKEDIN:1', 'user-b|LINKEDIN:1']);
});

test('A filters the posting and B wants it: hydrated once, only B gets a UserJob', async () => {
  const shared = sharedDb();
  await enqueueCards([entry('1', 'q-a')], 'run-a', 'user-a', shared.db);
  await enqueueCards([entry('1', 'q-b')], 'run-b', 'user-b', shared.db);

  const run = settleWith(shared, [wantsMid, wantsAny]);

  assert.deepEqual(await run.outcome, { status: 'persisted', jobId: 'job-1' });
  assert.deepEqual(run.persisted, ['q-b']);
  assert.deepEqual(run.linked, ['user-b|job-1']);
  assert.equal(shared.matches.get('user-a|LINKEDIN:1')?.filteredReason, 'seniority');
  assert.equal(shared.matches.get('user-b|LINKEDIN:1')?.filteredReason, null);
  const events = run.rec.events.map((e) => `${e.type}:${e.userId}`);
  assert.deepEqual(events, ['FILTERED_OUT:user-a', 'PERSISTED:user-b']);
});

test('every matcher filtering the posting leaves it FILTERED and unpersisted', async () => {
  const shared = sharedDb();
  const alsoMid = fakeQuery({ id: 'q-c', seniorities: ['MID_SENIOR'] });
  await enqueueCards([entry('1', 'q-a')], 'run-a', 'user-a', shared.db);
  await enqueueCards([entry('1', 'q-c')], 'run-c', 'user-c', shared.db);

  const run = settleWith(shared, [wantsMid, alsoMid]);

  assert.deepEqual(await run.outcome, { status: 'filtered', reason: 'seniority' });
  assert.deepEqual(run.persisted, []);
  assert.deepEqual(run.linked, []);
  assert.deepEqual(run.rec.events.map((e) => `${e.type}:${e.userId}`).sort(), [
    'FILTERED_OUT:user-a',
    'FILTERED_OUT:user-c',
  ]);
});

test('a new matcher reopens a row the others filtered, and gets the UserJob once hydrated', async () => {
  const shared = sharedDb();
  await enqueueCards([entry('1', 'q-a')], 'run-a', 'user-a', shared.db);
  await settleWith(shared, [wantsMid, wantsAny]).outcome;
  shared.queue.set('LINKEDIN:1', 'FILTERED');

  await enqueueCards([entry('1', 'q-b')], 'run-b', 'user-b', shared.db);
  assert.equal(shared.queue.get('LINKEDIN:1'), 'PENDING');

  const run = settleWith(shared, [wantsMid, wantsAny]);
  assert.equal((await run.outcome).status, 'persisted');
  assert.deepEqual(run.linked, ['user-b|job-1']);
});

test('a user rerunning a search never reopens a row their own criteria filtered', async () => {
  const shared = sharedDb();
  await enqueueCards([entry('1', 'q-a')], 'run-a', 'user-a', shared.db);
  shared.queue.set('LINKEDIN:1', 'FILTERED');

  await enqueueCards([entry('1', 'q-a')], 'run-a2', 'user-a', shared.db);

  assert.equal(shared.queue.get('LINKEDIN:1'), 'FILTERED');
});

test('a user matching an already hydrated Job is judged on its stored fields', async () => {
  const shared = sharedDb({ 'LINKEDIN:1': 'job-1' });
  const check = (query: SearchQuery) => (job: Parameters<typeof criteriaVerdict>[0]) =>
    criteriaVerdict(job, query, source);

  await enqueueCards([entry('1', 'q-b')], 'run-b', 'user-b', shared.db, check(wantsAny));
  await enqueueCards([entry('1', 'q-a')], 'run-a', 'user-a', shared.db, check(wantsMid));

  assert.deepEqual([...shared.userJobs], ['user-b|job-1']);
  assert.equal(shared.queue.size, 0, 'no new queue row, no refetch');
  assert.equal(shared.matches.get('user-a|LINKEDIN:1')?.filteredReason, 'seniority');
});

test('run-scoped events carry the run user, shared ones stay unowned', async () => {
  const seen: (string | null | undefined)[] = [];
  const write = async (_runId: string | null, batch: { userId?: string | null }[]) => {
    for (const event of batch) seen.push(event.userId);
  };

  await new PipelineEvents('run-a', write, 'user-a').emit({
    type: 'CARD_FOUND',
    postingKey: 'LINKEDIN:1',
  });
  await new PipelineEvents('run-a', write).emit({
    type: 'DETAIL_FETCHED',
    postingKey: 'LINKEDIN:1',
  });

  assert.deepEqual(seen, ['user-a', undefined]);
});
