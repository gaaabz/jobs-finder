import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { fakeTable } from '../fake-table';
import { signIn, world } from '../test-support';

const ats = await import('../ats/actions');
const settings = await import('../settings/actions');

function seed() {
  const db = {
    systemSettings: fakeTable([
      { id: 'singleton', scoringPaused: false, scoringProvider: 'CLAUDE', scoringConcurrency: 3 },
    ]),
    userSettings: fakeTable([{ userId: 'a', scoringPaused: false, searchPaused: false }]),
    atsCompany: fakeTable([
      { id: 'c1', provider: 'GREENHOUSE', slug: 'one', name: 'One', enabled: true },
    ]),
  };
  world.prisma = db;
  return db;
}

describe('application settings', () => {
  let db: ReturnType<typeof seed>;
  beforeEach(() => {
    db = seed();
    signIn('a');
  });

  it('changes the global settings and manages the catalog', async () => {
    assert.equal((await settings.updateScoringConcurrency(5)).ok, true);
    assert.equal((await ats.setAtsCompanyEnabled('c1', false)).ok, true);
    assert.equal(db.systemSettings.rows[0]?.scoringConcurrency, 5);
    assert.equal(db.atsCompany.rows[0]?.enabled, false);
  });
});
