import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { mock, test } from 'node:test';
import * as real from '@jobs-finder/database';
import { fakeTable } from '../test-fake-table';
import { FakeCardSource, fakeQuery } from './test-fakes';

process.env.HARNESS_REQUEST_DELAY_MS = '0';

const world: { prisma: Record<string, unknown> } = { prisma: {} };
const livenessSource = { name: 'LINKEDIN', checkLiveness: async () => 'closed' };

mock.module('@jobs-finder/database', {
  namedExports: {
    ...real,
    prisma: new Proxy({}, { get: (_target, key) => world.prisma[key as string] }),
  },
});
mock.module('../sources/registry', { namedExports: { SOURCES: [livenessSource] } });

const { prismaScoringStore } = await import('./scoring-worker');
const { persistScoreResult } = await import('./score');
const { sweepLiveness } = await import('./liveness');
const { buildEventRows } = await import('./events');
const { reconcileMatches } = await import('./reconcile');
const { prismaDetailDeps } = await import('./detail-worker');

function install(tables: Record<string, ReturnType<typeof fakeTable>>) {
  const db: Record<string, unknown> = {
    ...tables,
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  world.prisma = db;
}

const claimRow = (id: string, userId: string, second: number, hasProfile = true) => ({
  id,
  userId,
  jobId: `job-${id}`,
  status: 'DISCOVERED',
  deletedAt: null,
  scoringLeaseUntil: null,
  createdAt: new Date(Date.UTC(2026, 9, 8, 12, 0, second)),
  job: { id: `job-${id}`, title: id, company: 'Acme', closedAt: null },
  user: { candidateProfiles: hasProfile ? [{ isActive: true }] : [] },
});

test('the scoring claim rotates across users, serves each their own UserJob and skips users without a profile', async () => {
  const userJob = fakeTable([
    claimRow('a1', 'u1', 1),
    claimRow('a2', 'u1', 2),
    claimRow('b1', 'u2', 3),
    claimRow('c1', 'u3', 0, false),
  ]);
  install({ userJob });

  const claimed = [];
  for (let i = 0; i < 4; i++) claimed.push(await prismaScoringStore.claim(60_000));

  assert.deepEqual(
    claimed.map((job) => job && `${job.userId}:${job.userJobId}`),
    ['u1:a1', 'u2:b1', 'u1:a2', null],
  );
  assert.equal(claimed[1]?.id, 'job-b1', 'the scorer reads the shared Job of the claimed UserJob');
  const lease = (id: string) => userJob.rows.find((row) => row.id === id)?.scoringLeaseUntil;
  assert.equal(lease('c1'), null, 'a user without an active profile is never leased');
  assert.notEqual(lease('a1'), null);
});

test('a verdict is written only on the target UserJob', async () => {
  const userJob = fakeTable([
    { id: 'uj-a', userId: 'a', jobId: 'j1', status: 'DISCOVERED', currentScoreId: null },
    { id: 'uj-b', userId: 'b', jobId: 'j1', status: 'DISCOVERED', currentScoreId: null },
  ]);
  const jobScore = fakeTable([]);
  install({ userJob, jobScore });

  const passed = await persistScoreResult(
    { jobId: 'j1', score: 90, decision: 'PASS', reason: 'fits', reasonCategory: null },
    'profile-a',
    { provider: 'p', model: 'm', promptVersion: 'v' } as never,
    70,
    'uj-a',
  );

  assert.equal(passed, true);
  assert.equal(jobScore.rows.length, 1);
  assert.equal(jobScore.rows[0]?.userJobId, 'uj-a');
  const [a, b] = userJob.rows;
  assert.deepEqual(
    { status: a?.status, score: a?.score, currentScoreId: a?.currentScoreId },
    { status: 'PASSED', score: 90, currentScoreId: jobScore.rows[0]?.id },
  );
  assert.deepEqual(b, {
    id: 'uj-b',
    userId: 'b',
    jobId: 'j1',
    status: 'DISCOVERED',
    currentScoreId: null,
  });
});

test('shared-step events go to the matched users only, and to nobody without matches', () => {
  const shared = [{ type: 'DETAIL_FETCHED' as const, postingKey: 'LINKEDIN:1' }];
  const matched = new Map([['LINKEDIN:1', ['a', 'b']]]);

  const rows = buildEventRows('run-a', 'a', shared, matched);
  assert.deepEqual(
    rows.map((row) => [row.userId, row.runId]),
    [
      ['a', 'run-a'],
      ['b', null],
    ],
  );
  assert.deepEqual(buildEventRows('run-a', 'a', shared, new Map()), []);
  assert.deepEqual(
    buildEventRows('run-a', 'a', [{ ...shared[0], userId: 'b' } as never], matched).map((r) => [
      r.userId,
      r.runId,
    ]),
    [['b', null]],
  );
});

test('a new match never resurrects a burned UserJob while the other user gets their own', async () => {
  const burned = new Date('2026-10-01T00:00:00Z');
  const userJob = fakeTable([{ userId: 'a', jobId: 'j1', status: 'REJECTED', deletedAt: burned }], {
    unique: ['userId', 'jobId'],
  });
  install({ userJob });

  await prismaDetailDeps.linkUserJobs('j1', ['a', 'b']);

  assert.equal(userJob.rows.length, 2);
  assert.deepEqual(userJob.rows[0], {
    userId: 'a',
    jobId: 'j1',
    status: 'REJECTED',
    deletedAt: burned,
  });
  assert.equal(userJob.rows[1]?.userId, 'b');
  assert.equal(userJob.rows[1]?.deletedAt, undefined);
});

test('closing a Job through the liveness sweep changes no UserJob', async () => {
  const userJobs = [
    { id: 'uj-a', userId: 'a', jobId: 'j1', status: 'PASSED', dismissedAt: null, deletedAt: null },
    { id: 'uj-b', userId: 'b', jobId: 'j1', status: 'APPLIED', dismissedAt: null, deletedAt: null },
  ];
  const job = fakeTable([
    {
      id: 'j1',
      closedAt: null,
      livenessCheckedAt: null,
      userJobs,
      postings: [{ source: 'LINKEDIN', externalJobId: 'x', isPrimary: true }],
    },
  ]);
  const userJob = fakeTable(userJobs);
  install({ job, userJob });
  const before = JSON.stringify(userJob.rows);

  const counts = await sweepLiveness();

  assert.equal(counts.closed, 1);
  assert.notEqual(job.rows[0]?.closedAt, null);
  assert.equal(JSON.stringify(userJob.rows), before);
});

test('reconciliation gives a late match its UserJob and is idempotent', async () => {
  const linked = new Set<string>();
  const filtered: string[] = [];
  const orphan = (userId: string, seniority: 'DIRECTOR' | 'MID_SENIOR' | null) => ({
    userId,
    postingKey: 'LINKEDIN:1',
    searchQueryId: `q-${userId}`,
    source: 'LINKEDIN' as const,
    jobId: 'j1',
    seniority,
    employmentType: null,
  });
  const orphans = [orphan('late', null), orphan('picky', 'DIRECTOR')];
  const queries = {
    'q-late': fakeQuery({ id: 'q-late' }),
    'q-picky': fakeQuery({ id: 'q-picky', seniorities: ['MID_SENIOR'] }),
  } as Record<string, ReturnType<typeof fakeQuery>>;
  const db = {
    findOrphans: async () =>
      orphans.filter((o) => !linked.has(o.userId) && !filtered.includes(o.userId)),
    loadQuery: async (id: string) => queries[id] ?? null,
    createUserJob: async (userId: string) => {
      linked.add(userId);
    },
    markFiltered: async (userId: string) => {
      filtered.push(userId);
    },
  };
  const sources = [new FakeCardSource([])];

  assert.equal(await reconcileMatches(db, sources), 1);
  assert.deepEqual([...linked], ['late']);
  assert.deepEqual(filtered, ['picky']);
  assert.equal(await reconcileMatches(db, sources), 0);
  assert.deepEqual([...linked], ['late']);
});

test('the database allows one queued or running run per user', () => {
  const root = new URL('../../../../packages/database/prisma/migrations/', import.meta.url);
  const sql = readdirSync(root)
    .filter((name) => !name.includes('.'))
    .map((name) => readFileSync(new URL(`${name}/migration.sql`, root), 'utf8'))
    .join('\n');
  assert.match(sql, /CREATE UNIQUE INDEX[\s\S]*"ExecutionRun"\s*\("userId"\)/);
  assert.match(sql, /WHERE\s+"status"\s+IN\s+\('QUEUED',\s*'RUNNING'\)/);
});

test('discarding soft-deletes the waiting UserJob, so a later match never brings it back', async () => {
  const userJob = fakeTable(
    [
      { id: 'uj-a', userId: 'a', jobId: 'j1', status: 'DISCOVERED', deletedAt: null },
      { id: 'uj-b', userId: 'b', jobId: 'j1', status: 'APPLIED', deletedAt: null },
    ],
    { unique: ['userId', 'jobId'] },
  );
  install({ userJob });

  await prismaScoringStore.discard('uj-a');
  await prismaScoringStore.discard('uj-b');
  await prismaDetailDeps.linkUserJobs('j1', ['a']);

  assert.equal(userJob.rows.length, 2);
  assert.notEqual(userJob.rows[0]?.deletedAt, null);
  assert.equal(userJob.rows[1]?.deletedAt, null, 'an applied job is never discarded');
});
