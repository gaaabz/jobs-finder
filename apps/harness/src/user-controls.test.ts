import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import * as real from '@jobs-finder/database';
import { fakeTable } from './test-fake-table';

const world: { prisma: Record<string, unknown> } = { prisma: {} };

mock.module('@jobs-finder/database', {
  namedExports: {
    ...real,
    prisma: new Proxy({}, { get: (_target, key) => world.prisma[key as string] }),
  },
});
mock.module('./sources/registry', { namedExports: { SOURCES: [] } });

const { claimQueuedRun } = await import('./run-claim');
const { prismaScoringStore } = await import('./pipeline/scoring-worker');
const { prismaScrapeQueue } = await import('./pipeline/scrape-queue');
const { prismaAtsStore } = await import('./sources/ats/index');

function install(tables: Record<string, ReturnType<typeof fakeTable>>) {
  world.prisma = { ...tables };
}

type Settings = { searchPaused?: boolean; scoringPaused?: boolean } | undefined;

const runRow = (id: string, userId: string, second: number, settings?: Settings) => ({
  id,
  userId,
  status: 'QUEUED',
  createdAt: new Date(Date.UTC(2026, 9, 8, 12, 0, second)),
  user: { executionRuns: [], settings },
});

test('the run claim never takes a search-paused user run and keeps it queued until resumed', async () => {
  const executionRun = fakeTable([
    runRow('a1', 'a', 1, { searchPaused: true }),
    runRow('b1', 'b', 2, { searchPaused: false }),
  ]);
  install({ executionRun });

  assert.equal(await claimQueuedRun(), 'b1');
  assert.equal(await claimQueuedRun(), null);
  assert.equal(executionRun.rows[0]?.status, 'QUEUED');

  (executionRun.rows[0]?.user as { settings: Settings }).settings = { searchPaused: false };
  assert.equal(await claimQueuedRun(), 'a1');
});

test('the run claim treats a user without a settings row as not paused', async () => {
  install({ executionRun: fakeTable([runRow('c1', 'c', 1)]) });

  assert.equal(await claimQueuedRun(), 'c1');
});

const jobRow = (id: string, userId: string, second: number, settings?: Settings) => ({
  id,
  userId,
  jobId: `job-${id}`,
  status: 'DISCOVERED',
  deletedAt: null,
  scoringLeaseUntil: null,
  createdAt: new Date(Date.UTC(2026, 9, 8, 12, 0, second)),
  job: { id: `job-${id}`, title: id, company: 'Acme', closedAt: null },
  user: { candidateProfiles: [{ isActive: true }], settings },
});

test('the scoring claim skips a user who paused scoring and still serves the others', async () => {
  const userJob = fakeTable([
    jobRow('a1', 'a', 1, { scoringPaused: true }),
    jobRow('b1', 'b', 2, { scoringPaused: false }),
    jobRow('c1', 'c', 3),
  ]);
  install({ userJob });

  const claimed = [];
  for (let i = 0; i < 3; i++) claimed.push(await prismaScoringStore.claim(60_000));

  assert.deepEqual(
    claimed.map((job) => job?.userId ?? null),
    ['b', 'c', null],
  );
  assert.equal(userJob.rows[0]?.scoringLeaseUntil, null, 'the paused user is never leased');
});

const queueRow = (postingKey: string, second: number) => ({
  id: `q-${postingKey}`,
  postingKey,
  source: 'LINKEDIN',
  searchQueryId: null,
  runId: null,
  card: {},
  attempts: 0,
  status: 'PENDING',
  leaseUntil: null,
  createdAt: new Date(Date.UTC(2026, 9, 8, 12, 0, second)),
});

const matchRow = (
  userId: string,
  postingKey: string,
  settings: Settings,
  filteredReason = null,
) => ({
  userId,
  postingKey,
  filteredReason,
  user: { settings },
});

test('the detail queue skips cards only paused users want, and shared cards still hydrate', async () => {
  const scrapeQueue = fakeTable([
    queueRow('L:only-paused', 1),
    queueRow('L:shared', 2),
    queueRow('L:paused-filtered-active', 3),
    queueRow('L:other-user', 4),
  ]);
  const postingMatch = fakeTable([
    matchRow('a', 'L:only-paused', { searchPaused: true }),
    matchRow('a', 'L:shared', { searchPaused: true }),
    matchRow('b', 'L:shared', { searchPaused: false }),
    matchRow('a', 'L:paused-filtered-active', { searchPaused: true }),
    matchRow('b', 'L:paused-filtered-active', undefined, 'seniority' as never),
    matchRow('b', 'L:other-user', undefined),
  ]);
  install({ scrapeQueue, postingMatch });

  const order = [];
  for (let i = 0; i < 4; i++) order.push((await prismaScrapeQueue.claim(60_000))?.postingKey);

  assert.deepEqual(order, ['L:shared', 'L:other-user', undefined, undefined]);
  const status = (key: string) => scrapeQueue.rows.find((r) => r.postingKey === key)?.status;
  assert.equal(status('L:only-paused'), 'PENDING', 'left untouched, not FILTERED or FAILED');

  for (const match of postingMatch.rows.filter((m) => m.userId === 'a')) {
    (match.user as { settings: Settings }).settings = { searchPaused: false };
  }
  assert.equal((await prismaScrapeQueue.claim(60_000))?.postingKey, 'L:only-paused');
});

test('the ATS board list is the run user selection: enabled companies minus their exclusions', async () => {
  const atsCompany = fakeTable([
    {
      id: 'c1',
      provider: 'GREENHOUSE',
      slug: 'one',
      name: 'One',
      enabled: true,
      userExclusions: [{ userId: 'a' }],
    },
    {
      id: 'c2',
      provider: 'GREENHOUSE',
      slug: 'two',
      name: 'Two',
      enabled: true,
      userExclusions: [],
    },
    { id: 'c3', provider: 'LEVER', slug: 'off', name: 'Off', enabled: false, userExclusions: [] },
  ]);
  install({ atsCompany });

  const ids = async (userId: string) =>
    (await prismaAtsStore.listEnabled(userId)).map((company) => company.id);

  assert.deepEqual(await ids('a'), ['c2']);
  assert.deepEqual(await ids('b'), ['c1', 'c2']);
});
