import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { fakeTable } from '../fake-table';
import { signIn, world } from '../test-support';

const settings = await import('../settings/actions');
const runs = await import('../runs/actions');
const ats = await import('../ats/actions');
const { readFactorySettings } = await import('../factory/snapshot');

function seed() {
  const db = {
    candidateProfile: fakeTable([
      { userId: 'a', isActive: false },
      { userId: 'b', isActive: true },
    ]),
    userSettings: fakeTable([
      { userId: 'a', scoringPaused: false, searchPaused: false },
      { userId: 'b', scoringPaused: false, searchPaused: false },
    ]),
    systemSettings: fakeTable([
      { id: 'singleton', scoringPaused: false, scoringProvider: 'CLAUDE', scoringConcurrency: 3 },
    ]),
    executionRun: fakeTable([
      { id: 'a-queued', userId: 'a', status: 'QUEUED', cancelRequestedAt: null },
      { id: 'a-running', userId: 'a', status: 'RUNNING', cancelRequestedAt: null },
      { id: 'b-queued', userId: 'b', status: 'QUEUED', cancelRequestedAt: null },
      { id: 'b-running', userId: 'b', status: 'RUNNING', cancelRequestedAt: null },
    ]),
    searchQuery: fakeTable([
      { id: 'q-a', userId: 'a', enabled: true, source: 'LINKEDIN' },
      { id: 'q-b', userId: 'b', enabled: true, source: 'LINKEDIN' },
    ]),
    searchSchedule: fakeTable([]),
    atsCompany: fakeTable([
      { id: 'c1', provider: 'GREENHOUSE', slug: 'one', name: 'One', enabled: true },
      { id: 'c2', provider: 'LEVER', slug: 'two', name: 'Two', enabled: true },
      { id: 'c3', provider: 'ASHBY', slug: 'off', name: 'Off', enabled: false },
    ]),
    userAtsCompanyExclusion: fakeTable([]),
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  world.prisma = db;
  return db;
}

const settingsOf = (db: ReturnType<typeof seed>, userId: string) =>
  db.userSettings.rows.find((row) => row.userId === userId);
const runOf = (db: ReturnType<typeof seed>, id: string) =>
  db.executionRun.rows.find((row) => row.id === id);

describe('scoring pause is personal', () => {
  let db: ReturnType<typeof seed>;
  beforeEach(() => {
    db = seed();
    signIn('a');
  });

  it('pausing scoring changes only the caller row and leaves the global pause alone', async () => {
    assert.equal((await settings.setUserScoringPaused(true)).ok, true);
    assert.equal(settingsOf(db, 'a')?.scoringPaused, true);
    assert.equal(settingsOf(db, 'b')?.scoringPaused, false);
    assert.equal(db.systemSettings.rows[0]?.scoringPaused, false);
  });

  it('creates the settings row on first use', async () => {
    signIn('fresh');
    assert.equal((await settings.setUserScoringPaused(true)).ok, true);
    assert.equal(settingsOf(db, 'fresh')?.scoringPaused, true);
  });

  it('the factory reads each user own switch and the administrator pause separately', async () => {
    await settings.setUserScoringPaused(true);
    db.systemSettings.rows[0] = { ...db.systemSettings.rows[0], scoringPaused: true };

    const mine = await readFactorySettings();
    signIn('b');
    const theirs = await readFactorySettings();

    assert.equal(mine.profile, 'inactive');
    assert.equal(theirs.profile, 'active');
    assert.deepEqual([mine.scoringPaused, mine.scoringPausedByAdmin], [true, true]);
    assert.deepEqual([theirs.scoringPaused, theirs.scoringPausedByAdmin], [false, true]);
  });
});

describe('search pause is personal', () => {
  let db: ReturnType<typeof seed>;
  beforeEach(() => {
    db = seed();
    signIn('a');
  });

  it('cancels the caller queued run, requests a stop of the running one and spares the other user', async () => {
    assert.equal((await settings.setUserSearchPaused(true)).ok, true);

    assert.equal(settingsOf(db, 'a')?.searchPaused, true);
    assert.equal(runOf(db, 'a-queued')?.status, 'CANCELLED');
    assert.equal(runOf(db, 'a-running')?.status, 'RUNNING');
    assert.notEqual(runOf(db, 'a-running')?.cancelRequestedAt, null);

    assert.equal(settingsOf(db, 'b')?.searchPaused, false);
    assert.equal(runOf(db, 'b-queued')?.status, 'QUEUED');
    assert.equal(runOf(db, 'b-running')?.cancelRequestedAt, null);
  });

  it('queueRun refuses while paused and works again after resuming', async () => {
    await settings.setUserSearchPaused(true);
    db.executionRun.rows.length = 0;

    const refused = await runs.queueRun();
    assert.equal(refused.ok, false);
    assert.match(refused.ok ? '' : refused.message, /paused/i);
    assert.equal(db.executionRun.rows.length, 0);

    await settings.setUserSearchPaused(false);
    assert.equal((await runs.queueRun()).ok, true);
    assert.equal(db.executionRun.rows.length, 1);
  });

  it('queueRun does not count a saved search whose source is off', async () => {
    db.executionRun.rows.length = 0;
    const own = settingsOf(db, 'a');
    assert.ok(own);
    own.enabledSources = ['HOWDY'];
    const refused = await runs.queueRun();
    assert.match(refused.ok ? '' : refused.message, /Search settings/);
    const scoped = await runs.queueRun({ source: 'LINKEDIN' });
    assert.match(scoped.ok ? '' : scoped.message, /^LinkedIn is off/);
    assert.equal(db.executionRun.rows.length, 0);

    own.enabledSources = ['LINKEDIN'];
    assert.equal((await runs.queueRun()).ok, true);
  });

  it('queueRun still works for a user who did not pause', async () => {
    await settings.setUserSearchPaused(true);
    signIn('b');
    db.executionRun.rows.length = 0;

    assert.equal((await runs.queueRun()).ok, true);
  });

  it('resuming only clears the flag and does not touch runs', async () => {
    await settings.setUserSearchPaused(true);
    const before = JSON.stringify(db.executionRun.rows);
    await settings.setUserSearchPaused(false);

    assert.equal(settingsOf(db, 'a')?.searchPaused, false);
    assert.equal(JSON.stringify(db.executionRun.rows), before);
  });
});

describe('company boards have one switch', () => {
  let db: ReturnType<typeof seed>;
  beforeEach(() => {
    db = seed();
    signIn('a');
  });

  const switches = async () =>
    Object.fromEntries((await ats.listAtsCompanies()).map((row) => [row.id, row.enabled]));

  it('shows as off a company that was paused or left out before', async () => {
    db.userAtsCompanyExclusion.rows.push(
      { userId: 'a', atsCompanyId: 'c1' },
      { userId: 'b', atsCompanyId: 'c2' },
    );
    assert.deepEqual(await switches(), { c1: false, c2: true, c3: false });
  });

  it('turning a company on clears both the pause and the exclusion of the caller', async () => {
    db.userAtsCompanyExclusion.rows.push(
      { userId: 'a', atsCompanyId: 'c1' },
      { userId: 'a', atsCompanyId: 'c3' },
      { userId: 'b', atsCompanyId: 'c1' },
    );
    assert.equal((await ats.setAtsCompanyEnabled('c1', true)).ok, true);
    assert.equal((await ats.setAtsCompanyEnabled('c3', true)).ok, true);
    assert.deepEqual(await switches(), { c1: true, c2: true, c3: true });
    assert.deepEqual(db.userAtsCompanyExclusion.rows, [{ userId: 'b', atsCompanyId: 'c1' }]);

    await ats.setAtsCompanyEnabled('c2', false);
    assert.deepEqual(await switches(), { c1: true, c2: false, c3: true });
  });
});
