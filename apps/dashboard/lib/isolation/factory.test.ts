import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { fakeTable } from '../fake-table';
import { signIn, world } from '../test-support';

const { REPLAY_LIMIT, readEventsAfter, toFactoryEvent } = await import('../factory/events');
const { readDescription, readFactoryJobsById, readFactorySettings, readFactorySnapshot } =
  await import('../factory/snapshot');
const { GET } = await import('../../app/api/factory/stream/route');

const at = (second: number) => new Date(Date.UTC(2026, 9, 8, 12, 0, second));

function userJob(userId: string, jobId: string, status: string) {
  return {
    id: `uj-${userId}-${jobId}`,
    userId,
    jobId,
    status,
    deletedAt: null,
    score: 80,
    createdAt: new Date(),
    updatedAt: new Date(),
    appliedAt: null,
    job: {
      id: jobId,
      title: `Job ${jobId}`,
      company: 'Acme',
      location: null,
      workMode: null,
      seniority: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      closedAt: null,
      postings: [],
    },
    currentScore: null,
  };
}

function event(id: string, userId: string | null, second: number) {
  return {
    id,
    createdAt: at(second),
    runId: null,
    jobId: null,
    userId,
    postingKey: `LINKEDIN:${id}`,
    type: 'CARD_FOUND',
    payload: null,
  };
}

const queueRow = (postingKey: string, status: string, second: number) => ({
  postingKey,
  source: 'LINKEDIN',
  status,
  card: { job: { title: postingKey } },
  createdAt: at(second),
});

function seed(extraEvents: ReturnType<typeof event>[] = []) {
  const db = {
    candidateProfile: fakeTable([{ userId: 'b', isActive: true }]),
    searchQuery: fakeTable([{ userId: 'a', enabled: true, source: 'LINKEDIN' }]),
    searchSchedule: fakeTable([]),
    userJob: fakeTable([
      userJob('a', 'j-a1', 'PASSED'),
      userJob('a', 'j-a2', 'REJECTED'),
      userJob('b', 'j-b1', 'PASSED'),
      userJob('b', 'j-b2', 'APPLIED'),
      userJob('b', 'j-b3', 'DISCOVERED'),
    ]),
    jobScore: fakeTable([
      { score: 90, createdAt: new Date(), userJob: { userId: 'a', deletedAt: null } },
      { score: 10, createdAt: new Date(), userJob: { userId: 'b', deletedAt: null } },
    ]),
    pipelineEvent: fakeTable([
      event('e-a', 'a', 1),
      event('e-b', 'b', 2),
      event('e-null', null, 3),
      ...extraEvents,
    ]),
    scrapeQueue: fakeTable([
      queueRow('LINKEDIN:qa', 'PENDING', 1),
      queueRow('LINKEDIN:qb', 'PENDING', 2),
      queueRow('LINKEDIN:fa', 'FAILED', 3),
      queueRow('LINKEDIN:fb', 'FAILED', 4),
    ]),
    postingMatch: fakeTable([
      { userId: 'a', postingKey: 'LINKEDIN:qa' },
      { userId: 'a', postingKey: 'LINKEDIN:fa' },
      { userId: 'b', postingKey: 'LINKEDIN:qb' },
      { userId: 'b', postingKey: 'LINKEDIN:fb' },
    ]),
    executionRun: fakeTable([
      { id: 'run-b', userId: 'b', status: 'RUNNING', createdAt: new Date() },
    ]),
    systemSettings: fakeTable([{ id: 'singleton', scoringPaused: false, scoringConcurrency: 3 }]),
    userSettings: fakeTable([]),
  };
  world.prisma = db;
  return db;
}

describe('the factory snapshot is scoped to the signed-in user', () => {
  beforeEach(() => {
    seed();
    signIn('a');
  });

  it('contains none of the other user jobs, counters, events, queue cards or failures', async () => {
    const snap = await readFactorySnapshot();

    const ids = Object.values(snap.jobs).flatMap((list) => list.map((job) => job.id));
    assert.deepEqual(ids.sort(), ['j-a1', 'j-a2']);
    assert.deepEqual(
      {
        good: snap.counters.good,
        rejected: snap.counters.rejected,
        applied: snap.counters.applied,
        backlog: snap.counters.backlog,
        analyzed: snap.counters.analyzedToday,
        avg: snap.counters.avgScoreToday,
        pending: snap.counters.cardsPending,
        failed: snap.counters.cardsFailed,
      },
      { good: 1, rejected: 1, applied: 0, backlog: 0, analyzed: 1, avg: 90, pending: 1, failed: 1 },
    );
    assert.deepEqual(
      snap.queueCards.map((card) => card.postingKey),
      ['LINKEDIN:qa'],
    );
    assert.deepEqual(
      snap.recentEvents.map((e) => e.id),
      ['e-a'],
    );
    assert.equal(snap.activeRun, null, 'the running run belongs to b');
  });

  it('lists the discarded jobs apart from the floor', async () => {
    const db = seed();
    db.userJob.rows.push(userJob('a', 'j-a3', 'DISMISSED'), userJob('b', 'j-b4', 'DISMISSED'));
    const snap = await readFactorySnapshot();
    assert.deepEqual(
      snap.discarded.map((job) => job.id),
      ['j-a3'],
    );
  });

  it('reads the description of an own job only', async () => {
    const db = seed();
    for (const row of db.userJob.rows) Object.assign(row.job as object, { description: 'Text' });
    assert.equal(await readDescription('j-a1'), 'Text');
    assert.equal(await readDescription('j-b1'), null);
  });

  it('reports the scoring hold until it ends and the next automatic search', async () => {
    const db = seed();
    const until = new Date(Date.now() + 60_000);
    Object.assign(db.systemSettings.rows[0] as object, {
      scoringHoldUntil: until,
      scoringHoldReason: 'QUOTA',
    });
    const daily = { enabled: true, source: null, times: ['08:00'], days: [0, 1, 2, 3, 4, 5, 6] };
    db.searchSchedule.rows.push({ userId: 'a', ...daily });
    const settings = await readFactorySettings();
    assert.deepEqual(settings.scoringHold, { until: until.toISOString(), reason: 'QUOTA' });
    assert.ok(Date.parse(settings.nextSearchAt ?? '') > Date.now());

    Object.assign(db.systemSettings.rows[0] as object, { scoringHoldUntil: new Date(0) });
    db.userSettings.rows.push({ userId: 'a', enabledSources: ['HOWDY'] });
    const ended = await readFactorySettings();
    assert.deepEqual([ended.scoringHold, ended.nextSearchAt], [null, null]);
    signIn('b');
    assert.equal((await readFactorySettings()).nextSearchAt, null);
  });

  it('reports a missing profile even when another user has an active one', async () => {
    assert.equal((await readFactorySnapshot()).settings.profile, 'missing');
    signIn('b');
    assert.equal((await readFactorySnapshot()).settings.profile, 'active');
  });

  it('readFactoryJobsById with the other user ids returns nothing', async () => {
    assert.deepEqual(await readFactoryJobsById(['j-b1', 'j-b2', 'j-b3']), []);
    assert.deepEqual(
      (await readFactoryJobsById(['j-a1', 'j-b1'])).map((job) => job.id),
      ['j-a1'],
    );
  });
});

describe('event replay is scoped to the signed-in user', () => {
  it('returns only the user events after a cursor on someone else event', async () => {
    seed();
    const replay = await readEventsAfter('e-b', 'a');
    assert.deepEqual(replay.ok && replay.events.map((e) => e.id), []);
    const fromStart = await readEventsAfter('e-a', 'b');
    assert.deepEqual(fromStart.ok && fromStart.events.map((e) => e.id), ['e-b']);
  });

  it('other users events do not consume the replay limit', async () => {
    const flood = Array.from({ length: REPLAY_LIMIT + 50 }, (_, i) =>
      event(`flood-${String(i).padStart(4, '0')}`, 'b', 10 + i),
    );
    seed([...flood, event('late-a', 'a', 10 + flood.length)]);
    const replay = await readEventsAfter('e-null', 'a');
    assert.equal(replay.ok, true);
    assert.deepEqual(replay.ok && replay.events.map((e) => e.id), ['late-a']);
  });
});

describe('the SSE stream only carries the signed-in user events', () => {
  it('drops other users and unowned events from a listener batch', async () => {
    seed();
    signIn('a');
    const abort = new AbortController();
    const response = await GET(
      new Request('http://localhost/api/factory/stream', { signal: abort.signal }),
    );
    assert.equal(response.status, 200);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    assert.match(decoder.decode((await reader.read()).value), /connected/);

    const batch = (rows: ReturnType<typeof event>[]) =>
      (world.listener.onEvents as (events: unknown[]) => void)(
        rows.map((row) => toFactoryEvent(row as never)),
      );
    batch([event('x-b', 'b', 50), event('x-null', null, 51)]);

    const next = reader.read();
    const nothing = await Promise.race([
      next,
      new Promise((resolve) => setTimeout(() => resolve('timeout'), 80)),
    ]);
    assert.equal(nothing, 'timeout');

    batch([event('x-a', 'a', 52)]);
    const sent = decoder.decode(((await next) as { value: Uint8Array }).value);
    assert.match(sent, /id: x-a/);
    assert.doesNotMatch(sent, /x-b|x-null/);
    abort.abort();
    await reader.cancel();
  });

  it('answers 401 without a session', async () => {
    world.user = null;
    assert.equal((await GET(new Request('http://localhost/api/factory/stream'))).status, 401);
  });
});
