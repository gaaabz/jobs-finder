import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { fakeTable } from '../fake-table';
import { signIn, world } from '../test-support';

const { applyImport, ImportNotPending } = await import('../profile/apply');
const { updateProfile } = await import('../profile/actions');
const { writeProfile } = await import('../profile/update');
const settings = await import('../settings/actions');

function seed() {
  const profileImport = fakeTable([
    { id: 'imp-a', userId: 'a', status: 'PROPOSED' },
    { id: 'imp-b', userId: 'b', status: 'PROPOSED' },
  ]);
  const candidateProfile = fakeTable([
    { id: 'prof-a', userId: 'a', isActive: true, name: 'A', updatedAt: new Date(1) },
    { id: 'prof-b', userId: 'b', isActive: true, name: 'B', updatedAt: new Date(1) },
  ]);
  const userSettings = fakeTable([
    { userId: 'a', minimumScore: 70, enabledSources: ['LINKEDIN'] },
    { userId: 'b', minimumScore: 90, enabledSources: ['SOMEWHERE'] },
  ]);
  const systemSettings = fakeTable([
    { id: 'singleton', scoringPaused: false, scoringProvider: 'CLAUDE', scoringConcurrency: 3 },
  ]);
  const db = {
    profileImport,
    candidateProfile,
    userSettings,
    systemSettings,
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  world.prisma = db;
  return db;
}

const snapshot = (table: { rows: unknown[] }) => JSON.stringify(table.rows);

describe('profile writes never reach another user', () => {
  let db: ReturnType<typeof seed>;
  beforeEach(() => {
    db = seed();
    signIn('a');
  });

  it('applyImport with another user import id throws and changes nothing', async () => {
    const before = [snapshot(db.profileImport), snapshot(db.candidateProfile)];
    await assert.rejects(
      applyImport('a', 'imp-b', { name: 'Hijack' } as never, [], null),
      ImportNotPending,
    );
    assert.deepEqual([snapshot(db.profileImport), snapshot(db.candidateProfile)], before);
  });

  it('updateProfile with another user profile id is refused and changes nothing', async () => {
    const before = snapshot(db.candidateProfile);
    const result = await updateProfile('prof-b', { name: 'Hijack' });
    assert.equal(result.ok, false);
    assert.equal(snapshot(db.candidateProfile), before);
  });

  it('writeProfile with another user profile id throws and changes nothing', async () => {
    const before = snapshot(db.candidateProfile);
    await assert.rejects(writeProfile('a', { name: 'Hijack' }, 'prof-b'));
    assert.equal(snapshot(db.candidateProfile), before);
  });

  it('updateProfile on the own profile writes it', async () => {
    assert.equal((await updateProfile('prof-a', { name: 'Renamed' })).ok, true);
    assert.equal(db.candidateProfile.rows.find((r) => r.id === 'prof-a')?.name, 'Renamed');
    assert.equal(db.candidateProfile.rows.find((r) => r.id === 'prof-b')?.name, 'B');
  });
});

describe('settings never reach another user', () => {
  let db: ReturnType<typeof seed>;
  beforeEach(() => {
    db = seed();
    signIn('a');
  });

  it('updateMinimumScore and updateEnabledSources leave the other user row unchanged', async () => {
    const other = JSON.stringify(db.userSettings.rows.find((r) => r.userId === 'b'));
    assert.equal((await settings.updateMinimumScore(50)).ok, true);
    assert.equal((await settings.updateEnabledSources(['GETONBOARD'])).ok, true);
    assert.equal(JSON.stringify(db.userSettings.rows.find((r) => r.userId === 'b')), other);
    const own = db.userSettings.rows.find((r) => r.userId === 'a');
    assert.equal(own?.minimumScore, 50);
    assert.deepEqual(own?.enabledSources, ['GETONBOARD']);
  });

  it('system settings can be changed', async () => {
    assert.equal((await settings.updateScoringConcurrency(5)).ok, true);
    assert.equal(db.systemSettings.rows[0]?.scoringConcurrency, 5);
  });
});
