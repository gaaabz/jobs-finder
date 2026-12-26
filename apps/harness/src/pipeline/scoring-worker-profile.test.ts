import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import type { CandidateProfile } from '@jobs-finder/database';
import * as real from '@jobs-finder/database';
import type { Logger } from '../lib/logger';
import type { JobScorer, ScorableJob, ScoreResult } from '../scoring/types';
import { fakeTable } from '../test-fake-table';
import { PipelineEvents } from './events';
import type { ScoringSettings, ScoringStore } from './scoring-worker';
import { eventRecorder, silentLog } from './test-fakes';

const userJob = fakeTable([]);
mock.module('@jobs-finder/database', {
  namedExports: { ...real, prisma: { userJob } },
});
const { prismaScoringStore, ScoringWorker } = await import('./scoring-worker');

const profile = {
  id: 'profile-1',
  excludedRoles: [],
  excludedTechnologies: [],
  excludedCompanies: [],
  excludedLocations: [],
  workModes: [],
} as unknown as CandidateProfile;

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

function job(id: string): ScorableJob {
  return {
    id,
    title: 'Frontend Engineer',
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

interface Row {
  job: ScorableJob;
  status: string;
  leaseUntil: number | null;
}

function gatedStore(ids: string[], concurrency: number) {
  const clock = Date.parse('2026-12-15T12:00:00Z');
  const rows = new Map<string, Row>(
    ids.map((id) => [id, { job: job(id), status: 'DISCOVERED', leaseUntil: null }]),
  );
  const state = { hasProfile: false, claims: 0, waitingChecks: 0 };
  const settings: ScoringSettings = {
    paused: false,
    concurrency,
    provider: 'CLAUDE_LOCAL',
    minimumScore: 70,
    prefilterEnabled: false,
  };
  const scorable = (row: Row) =>
    (row.status === 'DISCOVERED' || row.status === 'SCORING_PENDING') &&
    (row.leaseUntil === null || row.leaseUntil < clock);
  const store: ScoringStore = {
    readSystemSettings: async () => ({ ...settings }),
    saveHold: async () => undefined,
    readUserSettings: async () => ({ ...settings }),
    loadProfile: async () => (state.hasProfile ? profile : null),
    claim: async (leaseMs) => {
      if (!state.hasProfile) return null;
      for (const row of rows.values()) {
        if (!scorable(row)) continue;
        row.leaseUntil = clock + leaseMs;
        state.claims += 1;
        return { ...row.job, userJobId: row.job.id, userId: 'user-1' };
      }
      return null;
    },
    countWaitingForProfile: async () => {
      state.waitingChecks += 1;
      if (state.hasProfile) return 0;
      return [...rows.values()].filter(scorable).length;
    },
    release: async (id, retryAt) => {
      const row = rows.get(id);
      if (row)
        Object.assign(row, { status: 'SCORING_PENDING', leaseUntil: retryAt?.getTime() ?? null });
    },
    persistScore: async (result: ScoreResult) => {
      const row = rows.get(result.jobId);
      if (row) Object.assign(row, { status: 'PASSED', leaseUntil: null });
      return true;
    },
    persistPrefilter: async () => undefined,
    discard: async () => undefined,
    postingKey: async (jobId) => `LINKEDIN:${jobId}`,
  };
  return { rows, state, settings, store };
}

function manualScorer() {
  const pending = new Map<string, () => void>();
  const scorer: JobScorer = {
    provider: 'manual',
    model: 'manual',
    promptVersion: 'manual',
    scoreBatch: (jobs) => {
      const id = (jobs[0] as ScorableJob).id;
      return new Promise<ScoreResult[]>((resolve) => {
        pending.set(id, () =>
          resolve([
            { jobId: id, score: 90, decision: 'PASS', reason: 'fit', reasonCategory: null },
          ]),
        );
      });
    },
  };
  const finish = async (id: string) => {
    pending.get(id)?.();
    pending.delete(id);
    await flush();
  };
  return { scorer, finish, running: () => [...pending.keys()].sort() };
}

function recordingLog() {
  const warnings: { message: string; fields?: Record<string, unknown> }[] = [];
  const log: Logger = {
    ...silentLog,
    warn: (message, fields) => {
      warnings.push({ message, fields });
    },
    child: () => log,
  };
  return { log, warnings };
}

function build(ids: string[], concurrency: number, log: Logger = silentLog) {
  const db = gatedStore(ids, concurrency);
  const manual = manualScorer();
  const worker = new ScoringWorker({
    store: db.store,
    createScorer: () => manual.scorer,
    events: new PipelineEvents(null, eventRecorder(null).writer),
    log,
    pollMs: 60_000,
  });
  return { db, manual, worker };
}

const EIGHT = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

test('the profile warning excludes personal pauses and unexpired scoring leases', async () => {
  const row = {
    status: 'DISCOVERED',
    deletedAt: null,
    job: { closedAt: null },
    scoringLeaseUntil: null,
    user: { candidateProfiles: [], settings: null },
  };
  const settings = { scoringPaused: true };
  const retry = {
    ...row,
    status: 'SCORING_PENDING',
    scoringLeaseUntil: new Date(Date.now() + 60_000),
  };
  userJob.rows.push(
    ...EIGHT.map((id) => ({ ...row, id })),
    { ...row, user: { candidateProfiles: [{ isActive: false }], settings } },
    retry,
    { ...row, user: { candidateProfiles: [{ isActive: true }], settings: null } },
  );
  const count = prismaScoringStore.countWaitingForProfile;
  assert.ok(count);
  const { log, warnings } = recordingLog();
  const { db, worker } = build([], 3, log);
  db.store.countWaitingForProfile = count;
  assert.equal(await worker.tick(), 0);
  const initial = await count();
  settings.scoringPaused = false;
  const resumed = await count();
  settings.scoringPaused = true;
  retry.scoringLeaseUntil = new Date(0);
  const expired = await count();
  assert.deepEqual([initial, resumed, expired, warnings[0]?.fields?.waiting], [8, 9, 9, 8]);
});

for (const concurrency of [3, 5]) {
  test(`with a profile, eight eligible jobs fill all ${concurrency} slots in one cycle`, async () => {
    const { db, manual, worker } = build(EIGHT, concurrency);
    db.state.hasProfile = true;

    assert.equal(await worker.tick(), concurrency);
    await flush();

    assert.equal(manual.running().length, concurrency);
    assert.deepEqual(
      worker.busySlots.sort(),
      Array.from({ length: concurrency }, (_, slot) => slot),
    );
  });

  test(`without a profile no call starts for eight jobs, and saving one fills all ${concurrency} slots`, async () => {
    const { db, manual, worker } = build(EIGHT, concurrency);

    assert.equal(await worker.tick(), 0);
    await flush();
    assert.deepEqual(manual.running(), []);
    assert.deepEqual(worker.busySlots, []);
    assert.ok([...db.rows.values()].every((row) => row.leaseUntil === null));

    db.state.hasProfile = true;
    assert.equal(await worker.tick(), concurrency);
    await flush();
    assert.equal(manual.running().length, concurrency);
  });

  test(`a freed slot is refilled at once while ${concurrency} calls run and new jobs keep arriving`, async () => {
    const { db, manual, worker } = build(EIGHT.slice(0, concurrency), concurrency);
    db.state.hasProfile = true;
    const controller = new AbortController();
    const running = worker.run(controller.signal);
    await flush();
    assert.equal(manual.running().length, concurrency);

    db.rows.set('late', { job: job('late'), status: 'DISCOVERED', leaseUntil: null });
    await flush();
    assert.ok(!manual.running().includes('late'), 'every slot is busy');

    await manual.finish('a');
    assert.ok(manual.running().includes('late'), 'the freed slot took the new job without a poll');
    assert.equal(manual.running().length, concurrency);

    controller.abort();
    for (const id of [...manual.running()]) await manual.finish(id);
    await running;
  });
}

test('the user pause survives a missing profile: nothing starts after the profile is saved', async () => {
  const { db, manual, worker } = build(EIGHT, 3);
  db.settings.paused = true;
  db.state.hasProfile = true;

  assert.equal(await worker.tick(), 0);
  assert.deepEqual(manual.running(), []);

  db.settings.paused = false;
  assert.equal(await worker.tick(), 3);
});

test('a missing profile is reported once with the number of waiting jobs, not silently', async () => {
  const { log, warnings } = recordingLog();
  const { db, worker } = build(['a', 'b', 'c', 'd'], 3, log);

  await worker.tick();
  await worker.tick();

  const reports = warnings.filter((entry) => /profile/i.test(entry.message));
  assert.equal(reports.length, 1);
  assert.equal(reports[0]?.fields?.waiting, 4);

  db.state.hasProfile = true;
  assert.equal(await worker.tick(), 3);
  db.state.hasProfile = false;
  db.settings.concurrency = 5;
  await worker.tick();
  assert.equal(
    warnings.filter((entry) => /profile/i.test(entry.message)).length,
    2,
    'a new episode is reported again',
  );
});

test('a paused worker does not look for jobs waiting on a profile', async () => {
  const { log, warnings } = recordingLog();
  const { db, worker } = build(EIGHT, 3, log);
  db.settings.paused = true;

  await worker.tick();

  assert.equal(db.state.waitingChecks, 0);
  assert.deepEqual(warnings, []);
});

test('nothing is reported when no job waits', async () => {
  const { log, warnings } = recordingLog();
  const { worker } = build([], 3, log);

  assert.equal(await worker.tick(), 0);
  assert.deepEqual(warnings, []);
});
