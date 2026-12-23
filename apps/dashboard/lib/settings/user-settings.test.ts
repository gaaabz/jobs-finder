import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  readUserSettings,
  type SettingsDb,
  saveSystemSettings,
  saveUserSettings,
} from './user-settings';

function setup(stored: Record<string, unknown> | null = null) {
  const calls: { delegate: string; args: Record<string, unknown> }[] = [];
  const delegate = (name: string) => ({
    upsert: async (args: Record<string, unknown>) => void calls.push({ delegate: name, args }),
    findUnique: async () => stored,
  });
  const db = {
    userSettings: delegate('userSettings'),
    systemSettings: delegate('systemSettings'),
  } as unknown as SettingsDb;
  return { db, calls };
}

describe('settings scoping', () => {
  it('writes user settings to the caller row', async () => {
    const { db, calls } = setup();
    await saveUserSettings(db, 'u1', { minimumScore: 80 });
    assert.deepEqual(calls, [
      {
        delegate: 'userSettings',
        args: {
          where: { userId: 'u1' },
          create: { userId: 'u1', minimumScore: 80 },
          update: { minimumScore: 80 },
        },
      },
    ]);
  });

  it('writes scoring settings to the singleton system row', async () => {
    const { db, calls } = setup();
    await saveSystemSettings(db, { scoringPaused: true });
    assert.equal(calls[0]?.delegate, 'systemSettings');
    assert.deepEqual(calls[0]?.args.where, { id: 'singleton' });
  });

  it('falls back to defaults for a user without a row', async () => {
    const { db } = setup(null);
    assert.deepEqual(await readUserSettings(db, 'u1'), {
      minimumScore: 70,
      enabledSources: ['LINKEDIN', 'SOMEWHERE'],
    });
  });
});
