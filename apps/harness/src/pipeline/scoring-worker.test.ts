import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CandidateProfile } from '@jobs-finder/database';
import type { DesktopScoringProvider } from '../scoring/desktop-provider';
import { FakeScorer } from '../scoring/fake';
import type { JobScorer, ScorableJob, ScoreResult } from '../scoring/types';
import { PipelineEvents } from './events';
import {
  type ClaimedJob,
  claimableUserJob,
  clampConcurrency,
  createScoringWorker,
  FAILED_JOB_RETRY_MS,
  QUOTA_COOLDOWN_MS,
  roundRobinOrder,
  type ScoringHold,
  type ScoringSettings,
  type ScoringStore,
  ScoringWorker,
  scoringView,
} from './scoring-worker';
import { eventRecorder, silentLog } from './test-fakes';

function job(id: string, title = 'Frontend Engineer'): ScorableJob {
  return {
    id,
    title,
    company: 'Acme',
    location: null,
    description: null,
    workMode: null,
    seniority: null,
    employmentType: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
  };
}

const profile = {
  id: 'profile-1',
  excludedRoles: ['manager'],
  excludedTechnologies: [],
  excludedCompanies: [],
  excludedLocations: [],
  workModes: [],
} as unknown as CandidateProfile;

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** Jobs in memory with the same lease rule as the Prisma store. */
function memoryJobs(jobs: ScorableJob[], clock: () => number) {
  const rows = new Map(
    jobs.map((entry) => [
      entry.id,
      { job: entry, status: 'DISCOVERED', leaseUntil: null as number | null },
    ]),
  );
  const scored: string[] = [];
  const released: { id: string; retryAt: number | null }[] = [];
  const settings: ScoringSettings = {
    paused: false,
    concurrency: 1,
    provider: 'CLAUDE',
    minimumScore: 70,
    prefilterEnabled: true,
  };

  const holds: (ScoringHold | null)[] = [];

  const store: ScoringStore = {
    readSystemSettings: async () => ({ ...settings }),
    saveHold: async (hold) => void holds.push(hold),
    readUserSettings: async () => ({ ...settings }),
    loadProfile: async () => profile,
    claim: async (leaseMs) => {
      const now = clock();
      for (const row of rows.values()) {
        const scorable = row.status === 'DISCOVERED' || row.status === 'SCORING_PENDING';
        if (scorable && (row.leaseUntil === null || row.leaseUntil < now)) {
          row.leaseUntil = now + leaseMs;
          return { ...row.job, userJobId: row.job.id, userId: 'user-1' };
        }
      }
      return null;
    },
    release: async (id, retryAt) => {
      const row = rows.get(id);
      if (!row || (row.status !== 'DISCOVERED' && row.status !== 'SCORING_PENDING')) return;
      row.status = 'SCORING_PENDING';
      row.leaseUntil = retryAt?.getTime() ?? null;
      released.push({ id, retryAt: row.leaseUntil });
    },
    persistScore: async (result: ScoreResult) => {
      const row = rows.get(result.jobId);
      if (row)
        Object.assign(row, {
          status: result.decision === 'PASS' ? 'PASSED' : 'REJECTED',
          leaseUntil: null,
        });
      scored.push(result.jobId);
      return result.decision === 'PASS';
    },
    persistPrefilter: async (rejection) => {
      const row = rows.get(rejection.jobId);
      if (row) Object.assign(row, { status: 'REJECTED', leaseUntil: null });
    },
    discard: async (id) => {
      rows.delete(id);
    },
    postingKey: async (jobId) => `LINKEDIN:${jobId}`,
  };
  return { rows, scored, released, settings, holds, store };
}

/** Calls finish only when the test releases them; an abort rejects the pending ones. */
function manualScorer() {
  const pending = new Map<string, () => void>();
  const scorer: JobScorer = {
    provider: 'manual',
    model: 'manual',
    promptVersion: 'manual',
    scoreBatch: (jobs, _profile, options = {}) => {
      const id = (jobs[0] as ScorableJob).id;
      return new Promise<ScoreResult[]>((resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
          once: true,
        });
        pending.set(id, () =>
          resolve([
            { jobId: id, score: 90, decision: 'PASS', reason: 'fit', reasonCategory: null },
          ]),
        );
      });
    },
  };
  const release = async (id: string) => {
    pending.get(id)?.();
    pending.delete(id);
    await flush();
  };
  return { scorer, release, started: () => [...pending.keys()] };
}

function setup(ids: string[], scorer: () => JobScorer = () => new FakeScorer({ fixedScore: 90 })) {
  let clock = Date.parse('2026-09-30T12:00:00Z');
  const db = memoryJobs(
    ids.map((id) => job(id)),
    () => clock,
  );
  const rec = eventRecorder(null);
  const providers: DesktopScoringProvider[] = [];
  const worker = new ScoringWorker({
    store: db.store,
    createScorer: (provider) => {
      providers.push(provider);
      return scorer();
    },
    events: new PipelineEvents(null, rec.writer),
    now: () => new Date(clock),
    log: silentLog,
  });
  return {
    db,
    rec,
    worker,
    providers,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

test('clampConcurrency keeps the pool between 1 and 8', () => {
  assert.equal(clampConcurrency(0), 1);
  assert.equal(clampConcurrency(3), 3);
  assert.equal(clampConcurrency(20), 8);
  assert.equal(clampConcurrency(Number.NaN), 1);
});

test('nothing is dispatched while scoring is paused', async () => {
  const { db, worker } = setup(['a', 'b']);
  db.settings.paused = true;

  assert.equal(await worker.tick(), 0);
  await worker.drain();
  assert.deepEqual(db.scored, []);
  assert.ok([...db.rows.values()].every((row) => row.leaseUntil === null));

  db.settings.paused = false;
  await worker.tick();
  await worker.drain();
  assert.deepEqual(db.scored, ['a']);
});

test('pausing lets in-flight calls finish', async () => {
  const manual = manualScorer();
  const { db, worker } = setup(['a', 'b'], () => manual.scorer);

  await worker.tick();
  await flush();
  db.settings.paused = true;
  assert.equal(await worker.tick(), 0);
  await manual.release('a');

  assert.deepEqual(db.scored, ['a']);
  assert.equal(db.rows.get('a')?.status, 'PASSED');
  assert.equal(db.rows.get('b')?.leaseUntil, null, 'nothing new was claimed');
  assert.deepEqual(manual.started(), []);
});

test('the pool follows concurrency changes as slots free up', async () => {
  const manual = manualScorer();
  const { db, worker } = setup(['a', 'b', 'c', 'd', 'e'], () => manual.scorer);
  db.settings.concurrency = 2;

  assert.equal(await worker.tick(), 2);
  await flush();
  assert.deepEqual(manual.started(), ['a', 'b']);

  db.settings.concurrency = 3;
  assert.equal(await worker.tick(), 1);
  assert.deepEqual(worker.busySlots.sort(), [0, 1, 2]);

  db.settings.concurrency = 1;
  await manual.release('b');
  assert.equal(await worker.tick(), 0, 'two calls still run above the new size');
  await manual.release('a');
  assert.equal(await worker.tick(), 0);
  await manual.release('c');
  assert.equal(await worker.tick(), 1);
  assert.deepEqual(worker.busySlots, [0]);
});

test('SCORING_STARTED and SCORED carry a slot within the pool size', async () => {
  const { db, rec, worker } = setup(['a', 'b', 'c', 'd']);
  db.settings.concurrency = 3;

  while ((await worker.tick()) > 0) await worker.drain();

  const slotted = rec.events.filter(
    (event) => event.type === 'SCORING_STARTED' || event.type === 'SCORED',
  );
  assert.equal(slotted.length, 8);
  for (const event of slotted) {
    const { slot } = event.payload as { slot: number };
    assert.ok(Number.isInteger(slot) && slot >= 0 && slot < 3, `slot ${slot} out of range`);
  }
  assert.deepEqual(rec.events.find((event) => event.type === 'SCORED')?.payload, {
    score: 90,
    decision: 'PASS',
    status: 'PASSED',
    slot: 0,
  });
  assert.ok(rec.events.every((event) => event.runId === null));
});

test('the lease keeps two workers from scoring the same job', async () => {
  const a = setup(['a', 'b', 'c', 'd']);
  a.db.settings.concurrency = 2;
  const second = new ScoringWorker({
    store: a.db.store,
    createScorer: () => new FakeScorer({ fixedScore: 90 }),
    events: new PipelineEvents(null, async () => undefined),
    log: silentLog,
  });

  await Promise.all([a.worker.tick(), second.tick()]);
  await Promise.all([a.worker.drain(), second.drain()]);

  assert.deepEqual([...a.db.scored].sort(), ['a', 'b', 'c', 'd']);
});

test('a job leased by a crashed worker is claimable only once its lease expires', async () => {
  const { db, worker, advance } = setup(['a']);
  const row = db.rows.get('a');
  assert.ok(row);
  row.leaseUntil = Date.parse('2026-09-30T12:10:00Z');

  assert.equal(await worker.tick(), 0);
  advance(10 * 60_000 + 1);
  assert.equal(await worker.tick(), 1);
  await worker.drain();
  assert.deepEqual(db.scored, ['a']);
});

test('the prefilter rejects before any call is spent', async () => {
  const clock = Date.parse('2026-09-30T12:00:00Z');
  const db = memoryJobs([job('m', 'Engineering Manager'), job('a')], () => clock);
  const rec = eventRecorder(null);
  const worker = new ScoringWorker({
    store: db.store,
    createScorer: () => new FakeScorer({ fixedScore: 90 }),
    events: new PipelineEvents(null, rec.writer),
    now: () => new Date(clock),
    log: silentLog,
  });

  await worker.tick();
  await worker.drain();

  assert.equal(db.rows.get('m')?.status, 'REJECTED');
  assert.deepEqual(db.scored, ['a']);
  assert.deepEqual(
    rec.events.map((event) => `${event.type}:${event.jobId}`),
    ['PREFILTERED:m', 'SCORING_STARTED:a', 'SCORED:a'],
  );
});

test('a waiting job of an excluded company is discarded, not rejected, even with the prefilter off', async () => {
  const { db, rec, worker } = setup(['a', 'b']);
  db.settings.prefilterEnabled = false;
  db.store.loadProfile = async () => ({ ...profile, excludedCompanies: ['ORBI'] });
  const row = db.rows.get('a');
  assert.ok(row);
  row.job = { ...job('a', 'Engineering Manager'), company: 'ORBI Staffing' };

  await worker.tick();
  await worker.drain();

  assert.equal(db.rows.has('a'), false);
  assert.deepEqual(db.scored, ['b']);
  assert.deepEqual(
    rec.events.map((event) => `${event.type}:${event.jobId}`),
    ['FILTERED_OUT:a', 'SCORING_STARTED:b', 'SCORED:b'],
  );
});

test('quota exhaustion fails the started job and stops dispatch for the cooldown', async () => {
  const { db, rec, worker, advance } = setup(
    ['a', 'b'],
    () => new FakeScorer({ fixedScore: 90, exhaustQuotaAtJobNumber: 1 }),
  );

  await worker.tick();
  await worker.drain();

  assert.deepEqual(db.released, [{ id: 'a', retryAt: null }]);
  assert.deepEqual(rec.events.at(-1)?.payload, { reason: 'quota_exhausted', slot: 0 });
  assert.equal(await worker.tick(), 0, 'cooling down');
  assert.deepEqual(db.holds, [{ until: new Date('2026-09-30T12:15:00Z'), reason: 'QUOTA' }]);

  advance(QUOTA_COOLDOWN_MS + 1);
  assert.equal(await worker.tick(), 1);
});

test('choosing another model ends the hold at once', async () => {
  const scorers = [
    new FakeScorer({ fixedScore: 90, exhaustQuotaAtJobNumber: 1 }),
    new FakeScorer({ fixedScore: 90 }),
  ];
  const { db, worker } = setup(['a', 'b'], () => scorers.shift() as JobScorer);

  await worker.tick();
  await worker.drain();
  assert.equal(await worker.tick(), 0, 'same model, still on hold');

  db.settings.options = { model: 'another' };
  assert.equal(await worker.tick(), 1);
  await worker.drain();
  assert.equal(db.holds.at(-1), null);
  assert.deepEqual(db.scored, ['a']);
});

test('three failures in a row hold scoring and say so', async () => {
  const broken: JobScorer = {
    provider: 'broken',
    model: 'broken',
    promptVersion: 'broken',
    scoreBatch: async () => {
      throw new Error('binary not found');
    },
  };
  const { db, worker } = setup(['a', 'b', 'c', 'd'], () => broken);

  for (let i = 0; i < 4; i++) {
    await worker.tick();
    await worker.drain();
  }

  assert.equal(db.released.length, 3);
  assert.deepEqual(db.holds, [{ until: new Date('2026-09-30T12:05:00Z'), reason: 'FAILURE' }]);
});

test('a failed call puts the job back with a retry delay', async () => {
  const broken: JobScorer = {
    provider: 'broken',
    model: 'broken',
    promptVersion: 'broken',
    scoreBatch: async () => {
      throw new Error('binary not found');
    },
  };
  const { db, rec, worker } = setup(['a'], () => broken);

  await worker.tick();
  await worker.drain();

  assert.equal(db.rows.get('a')?.status, 'SCORING_PENDING');
  assert.equal(db.released[0]?.retryAt, Date.parse('2026-09-30T12:00:00Z') + FAILED_JOB_RETRY_MS);
  assert.deepEqual(rec.events.at(-1)?.payload, { reason: 'error', slot: 0 });
  assert.equal(await worker.tick(), 0, 'not retried before its delay');
});

test('a provider switch takes effect on the next cycle without a restart', async () => {
  const { db, worker, providers } = setup(['a', 'b']);

  await worker.tick();
  await worker.drain();
  db.settings.provider = 'JEV';
  await worker.tick();
  await worker.drain();

  assert.deepEqual(providers, ['CLAUDE', 'JEV']);
});

test('shutdown kills in-flight calls and releases their leases', async () => {
  const manual = manualScorer();
  const controller = new AbortController();
  const { db, rec, worker } = setup(['a', 'b', 'c'], () => manual.scorer);
  db.settings.concurrency = 2;

  await worker.tick(controller.signal);
  await flush();
  controller.abort();
  await worker.drain();

  assert.deepEqual(
    db.released.map((entry) => entry).sort((x, y) => x.id.localeCompare(y.id)),
    [
      { id: 'a', retryAt: null },
      { id: 'b', retryAt: null },
    ],
  );
  assert.ok([...db.rows.values()].every((row) => row.leaseUntil === null));
  assert.equal(await worker.tick(controller.signal), 0);
  assert.deepEqual(
    rec.events
      .filter((event) => event.type === 'SCORING_FAILED')
      .map((event) => (event.payload as { reason: string }).reason),
    ['interrupted', 'interrupted'],
  );
});

function pauseScenario() {
  const clock = Date.parse('2026-09-30T12:00:00Z');
  const db = memoryJobs(
    [
      job('m1', 'Engineering Manager'),
      job('m2', 'Product Manager'),
      job('m3', 'QA Manager'),
      job('a'),
    ],
    () => clock,
  );
  let claims = 0;
  const claim = db.store.claim;
  db.store.claim = (leaseMs) => {
    claims += 1;
    return claim(leaseMs);
  };
  const rec = eventRecorder(null);
  const worker = new ScoringWorker({
    store: db.store,
    createScorer: () => new FakeScorer({ fixedScore: 90 }),
    events: new PipelineEvents(null, rec.writer),
    now: () => new Date(clock),
    log: silentLog,
  });
  return { db, rec, worker, claims: () => claims };
}

test('a pause mid-cycle stops the very next claim, prefilter included', async () => {
  const { db, rec, worker, claims } = pauseScenario();
  const persistPrefilter = db.store.persistPrefilter;
  db.store.persistPrefilter = async (rejection, profileId) => {
    await persistPrefilter(rejection, profileId);
    db.settings.paused = true;
  };

  assert.equal(await worker.tick(), 0);
  await worker.drain();

  assert.equal(claims(), 1);
  assert.deepEqual(
    rec.events.map((event) => `${event.type}:${event.jobId}`),
    ['PREFILTERED:m1'],
  );
  for (const id of ['m2', 'm3', 'a']) {
    assert.equal(db.rows.get(id)?.status, 'DISCOVERED');
    assert.equal(db.rows.get(id)?.leaseUntil, null);
  }
});

test('while paused neither the prefilter nor the scorer claims anything', async () => {
  const { db, rec, worker, claims } = pauseScenario();
  db.settings.paused = true;

  assert.equal(await worker.tick(), 0);
  await worker.drain();

  assert.equal(claims(), 0);
  assert.deepEqual(rec.events, []);
});

test('resuming restarts both the prefilter and dispatch', async () => {
  const { db, rec, worker } = pauseScenario();
  db.settings.paused = true;
  await worker.tick();

  db.settings.paused = false;
  await worker.tick();
  await worker.drain();

  assert.deepEqual(
    rec.events.map((event) => `${event.type}:${event.jobId}`),
    ['PREFILTERED:m1', 'PREFILTERED:m2', 'PREFILTERED:m3', 'SCORING_STARTED:a', 'SCORED:a'],
  );
  assert.equal(db.scored.length, 1);
});

test('the claim predicate never selects a burned job', () => {
  const where = claimableUserJob(new Date());

  assert.equal(where.deletedAt, null);
});

test('the claim predicate only serves users that have an active profile', () => {
  const where = claimableUserJob(new Date());

  assert.deepEqual(where.user.candidateProfiles, { some: { isActive: true } });
});

test('round robin serves the user after the last one, wrapping around', () => {
  assert.deepEqual(roundRobinOrder(['b', 'a', 'c'], null), ['a', 'b', 'c']);
  assert.deepEqual(roundRobinOrder(['b', 'a', 'c'], 'a'), ['b', 'c', 'a']);
  assert.deepEqual(roundRobinOrder(['b', 'a', 'c'], 'c'), ['a', 'b', 'c']);
  assert.deepEqual(roundRobinOrder(['a'], 'a'), ['a']);
  assert.deepEqual(roundRobinOrder([], 'a'), []);
});

/** Two users with their own backlog and profile, served in turns by a rotating claim. */
function twoUsers(backlog: Record<string, string[]>) {
  const queues = new Map(Object.entries(backlog).map(([user, ids]) => [user, [...ids]]));
  const claimed: string[] = [];
  const profilesSeen: string[] = [];
  let last: string | null = null;

  const store: ScoringStore = {
    readSystemSettings: async () => ({ paused: false, concurrency: 1, provider: 'CLAUDE' }),
    saveHold: async () => undefined,
    readUserSettings: async (userId) => ({
      minimumScore: userId === 'user-a' ? 70 : 90,
      prefilterEnabled: false,
    }),
    loadProfile: async (userId) => {
      profilesSeen.push(userId);
      return { ...profile, id: `profile-${userId}` } as CandidateProfile;
    },
    claim: async () => {
      const waiting = [...queues].filter(([, ids]) => ids.length > 0).map(([user]) => user);
      const [userId] = roundRobinOrder(waiting, last);
      if (!userId) return null;
      last = userId;
      const id = queues.get(userId)?.shift() as string;
      claimed.push(id);
      return { ...job(id), userJobId: `uj-${id}`, userId } satisfies ClaimedJob;
    },
    release: async () => undefined,
    persistScore: async () => true,
    persistPrefilter: async () => undefined,
    discard: async () => undefined,
    postingKey: async (jobId) => `LINKEDIN:${jobId}`,
  };
  return { store, claimed, profilesSeen };
}

test('one user backlog does not starve another: claims alternate between users', async () => {
  const db = twoUsers({ 'user-a': ['a1', 'a2', 'a3'], 'user-b': ['b1'] });
  const worker = new ScoringWorker({
    store: db.store,
    createScorer: () => new FakeScorer({ fixedScore: 90 }),
    events: eventRecorder(null).sink,
    log: silentLog,
    pollMs: 1,
  });

  for (let i = 0; i < 4; i++) {
    await worker.tick();
    await worker.drain();
  }

  assert.deepEqual(db.claimed, ['a1', 'b1', 'a2', 'a3']);
});

test('each job is scored with its own user profile and minimum score', async () => {
  const db = twoUsers({ 'user-a': ['a1'], 'user-b': ['b1'] });
  const persisted: { profileId: string; minimumScore: number; userJobId: string }[] = [];
  db.store.persistScore = async (_result, profileId, _scorer, minimumScore, userJobId) => {
    persisted.push({ profileId, minimumScore, userJobId });
    return true;
  };
  const worker = new ScoringWorker({
    store: db.store,
    createScorer: () => new FakeScorer({ fixedScore: 90 }),
    events: eventRecorder(null).sink,
    log: silentLog,
  });

  for (let i = 0; i < 2; i++) {
    await worker.tick();
    await worker.drain();
  }

  assert.deepEqual(persisted, [
    { profileId: 'profile-user-a', minimumScore: 70, userJobId: 'uj-a1' },
    { profileId: 'profile-user-b', minimumScore: 90, userJobId: 'uj-b1' },
  ]);
});

test('with no worker registered the shared view reports not accepting and nothing busy', () => {
  assert.equal(scoringView.isAccepting(), false);
  assert.equal(scoringView.isBusy('a'), false);
});

test('a job is busy from the moment it is claimed, before its profile is loaded', async () => {
  const { db, worker } = setup(['a']);
  const seen: boolean[] = [];
  db.store.loadProfile = async () => {
    seen.push(worker.isBusy('a'));
    return profile;
  };

  assert.equal(worker.isBusy('a'), false);
  await worker.tick();
  await worker.drain();

  assert.deepEqual(seen, [true]);
  assert.equal(worker.isBusy('a'), false);
});

test('a job stays busy while its call runs and is cleared once it is scored', async () => {
  const manual = manualScorer();
  const { db, worker } = setup(['a', 'b'], () => manual.scorer);

  await worker.tick();
  await flush();
  assert.equal(worker.isBusy('a'), true);
  assert.equal(worker.isBusy('b'), false, 'not claimed yet');

  await manual.release('a');
  await worker.drain();
  assert.equal(worker.isBusy('a'), false);
  assert.equal(db.rows.get('a')?.status, 'PASSED');
});

test('a failed call is busy until its release, then not busy and not claimable before the retry', async () => {
  const broken: JobScorer = {
    provider: 'broken',
    model: 'broken',
    promptVersion: 'broken',
    scoreBatch: async () => {
      throw new Error('binary not found');
    },
  };
  const { db, worker } = setup(['a'], () => broken);
  let busyAtRelease: boolean | null = null;
  const release = db.store.release;
  db.store.release = async (id, retryAt) => {
    busyAtRelease = worker.isBusy(id);
    await release(id, retryAt);
  };

  await worker.tick();
  await worker.drain();

  assert.equal(busyAtRelease, true);
  assert.equal(worker.isBusy('a'), false);
  assert.ok((db.rows.get('a')?.leaseUntil ?? 0) > Date.parse('2026-09-30T12:00:00Z'));
});

test('a prefiltered job is not busy once the rejection is persisted', async () => {
  const db = memoryJobs([job('m1', 'Engineering Manager')], () =>
    Date.parse('2026-09-30T12:00:00Z'),
  );
  const worker = new ScoringWorker({
    store: db.store,
    createScorer: () => new FakeScorer({ fixedScore: 90 }),
    events: eventRecorder(null).sink,
    log: silentLog,
  });
  let busyWhilePersisting: boolean | null = null;
  const persistPrefilter = db.store.persistPrefilter;
  db.store.persistPrefilter = async (rejection, profileId) => {
    busyWhilePersisting = worker.isBusy('m1');
    await persistPrefilter(rejection, profileId);
  };

  await worker.tick();

  assert.equal(busyWhilePersisting, true);
  assert.equal(worker.isBusy('m1'), false);
});

test('a claimed job is not left busy when the cycle throws after the claim', async () => {
  const { db, worker } = setup(['a']);
  db.store.loadProfile = async () => {
    throw new Error('database unreachable');
  };

  await assert.rejects(worker.tick(), /database unreachable/);
  assert.equal(worker.isBusy('a'), false);
});

test('a job released for lack of a profile is not busy afterwards', async () => {
  const { db, worker } = setup(['a']);
  db.store.loadProfile = async () => null;

  await worker.tick();

  assert.equal(worker.isBusy('a'), false);
  assert.ok(db.released[0]);
});

test('the worker accepts work until paused or cooling down', async () => {
  const { db, worker, advance } = setup(
    ['a', 'b'],
    () => new FakeScorer({ fixedScore: 90, exhaustQuotaAtJobNumber: 1 }),
  );
  assert.equal(worker.isAccepting(), true);

  await worker.tick();
  await worker.drain();
  assert.equal(worker.isAccepting(), false, 'quota cooldown');

  advance(QUOTA_COOLDOWN_MS + 1);
  assert.equal(worker.isAccepting(), true);

  db.settings.paused = true;
  await worker.tick();
  assert.equal(worker.isAccepting(), false, 'paused');

  db.settings.paused = false;
  await worker.tick();
  await worker.drain();
  assert.equal(worker.isAccepting(), true);
});

test('createScoringWorker registers the worker as the shared view', () => {
  const worker = createScoringWorker();
  assert.equal(scoringView.isAccepting(), worker.isAccepting());
  assert.equal(scoringView.isAccepting(), true);
  assert.equal(scoringView.isBusy('unknown'), false);
});

test('a claim is in progress from before the store call until the job is busy', async () => {
  const { db, worker } = setup(['a']);
  const seen: { claiming: boolean; busy: boolean }[] = [];
  const claim = db.store.claim;
  db.store.claim = async (leaseMs) => {
    seen.push({ claiming: worker.isClaiming(), busy: worker.isBusy('a') });
    const claimed = await claim(leaseMs);
    seen.push({ claiming: worker.isClaiming(), busy: worker.isBusy('a') });
    return claimed;
  };

  assert.equal(worker.isClaiming(), false);
  await worker.tick();
  await worker.drain();

  assert.deepEqual(seen[0], { claiming: true, busy: false });
  assert.deepEqual(seen[1], { claiming: true, busy: false }, 'leased but not yet busy');
  assert.equal(worker.isClaiming(), false);
});

test('a claim that finds nothing, or throws, does not stay in progress', async () => {
  const { db, worker } = setup([]);
  await worker.tick();
  assert.equal(worker.isClaiming(), false);

  db.store.claim = async () => {
    throw new Error('database unreachable');
  };
  await assert.rejects(worker.tick(), /database unreachable/);
  assert.equal(worker.isClaiming(), false);
});
