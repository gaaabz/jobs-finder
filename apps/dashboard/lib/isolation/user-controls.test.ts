import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { fakeTable } from '../fake-table';
import { signIn, world } from '../test-support';

const settings = await import('../settings/actions');
const runs = await import('../runs/actions');
const ats = await import('../ats/actions');
const search = await import('../search/actions');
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

describe('ATS selection is personal', () => {
  let db: ReturnType<typeof seed>;
  beforeEach(() => {
    db = seed();
    signIn('a');
  });

  const selection = async () =>
    Object.fromEntries((await ats.listAtsSelection()).map((row) => [row.id, row.selected]));

  it('lists only globally enabled companies, all selected by default', async () => {
    assert.deepEqual(await selection(), { c1: true, c2: true });
  });

  it('deselecting hides nothing from other users and reselecting removes the exclusion', async () => {
    assert.equal((await ats.setAtsCompanySelected('c1', false)).ok, true);
    assert.deepEqual(await selection(), { c1: false, c2: true });
    assert.deepEqual(db.userAtsCompanyExclusion.rows, [{ userId: 'a', atsCompanyId: 'c1' }]);

    signIn('b');
    assert.deepEqual(await selection(), { c1: true, c2: true });

    signIn('a');
    assert.equal((await ats.setAtsCompanySelected('c1', true)).ok, true);
    assert.deepEqual(db.userAtsCompanyExclusion.rows, []);
  });

  it('deselecting twice keeps a single exclusion', async () => {
    await ats.setAtsCompanySelected('c2', false);
    await ats.setAtsCompanySelected('c2', false);
    assert.equal(db.userAtsCompanyExclusion.rows.length, 1);
  });

  it('a company outside the enabled catalog cannot be selected or deselected', async () => {
    assert.equal((await ats.setAtsCompanySelected('c3', false)).ok, false);
    assert.equal((await ats.setAtsCompanySelected('missing', false)).ok, false);
    assert.equal(db.userAtsCompanyExclusion.rows.length, 0);
  });
});

describe('excluded companies in the search dialog', () => {
  const linkedin = {
    source: 'LINKEDIN' as const,
    keywords: 'frontend',
    locationKey: 'any',
    recency: 'any',
  };
  const seedProfiles = () => {
    const db = {
      candidateProfile: fakeTable([
        { id: 'a1', userId: 'a', isActive: true, excludedCompanies: ['Initech', 'ORBI'] },
        { id: 'a2', userId: 'a', isActive: false, excludedCompanies: ['Old'] },
        { id: 'b1', userId: 'b', isActive: true, excludedCompanies: ['Other'] },
      ]),
      searchQuery: fakeTable([]),
    };
    world.prisma = db;
    signIn('a');
    return db;
  };
  const lists = (db: ReturnType<typeof seedProfiles>) =>
    db.candidateProfile.rows.map((row) => row.excludedCompanies);

  it('reads and saves only the active profile of the caller', async () => {
    const db = seedProfiles();
    assert.deepEqual(await search.readExcludedCompanies(), ['Initech', 'ORBI']);

    const saved = await search.saveSearch({
      ...linkedin,
      excludedCompanies: [' ORBI ', 'Acme', ''],
    });
    assert.deepEqual(saved, { ok: true });
    assert.deepEqual(lists(db), [['ORBI', 'Acme'], ['Old'], ['Other']]);

    await search.saveSearch({ ...linkedin, excludedCompanies: [] });
    assert.deepEqual(lists(db)[0], []);
  });

  it('leaves the list alone when the search does not send it or sends a bad one', async () => {
    const db = seedProfiles();
    assert.equal((await search.saveSearch(linkedin)).ok, true);
    const bad = { ...linkedin, excludedCompanies: 'ORBI' as unknown as string[] };
    assert.equal((await search.saveSearch(bad)).ok, false);
    assert.deepEqual(lists(db)[0], ['Initech', 'ORBI']);
  });
});
