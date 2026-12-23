import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { MAX_CUSTOM_PROVIDERS } from '@jobs-finder/database/desktop-ai';
import { fakeTable } from '../fake-table';
import { signIn, world } from '../test-support';

const actions = await import('./actions');
const settings = await import('./desktop-settings');

const SETTINGS_ENV = 'JOBS_FINDER_DESKTOP_SETTINGS';
const MODE_ENV = 'JOBS_FINDER_DESKTOP';
const saved = { mode: process.env[MODE_ENV], settings: process.env[SETTINGS_ENV] };

let dir: string;
let file: string;

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jf-dash-provider-actions-'));
  file = join(dir, 'settings.json');
  process.env[SETTINGS_ENV] = file;
  process.env[MODE_ENV] = '1';
  world.prisma = {
    systemSettings: fakeTable([
      { id: 'singleton', scoringPaused: false, scoringProvider: 'CLAUDE', scoringConcurrency: 3 },
    ]),
  };
  signIn('local-user');
});

afterEach(async () => {
  restore(MODE_ENV, saved.mode);
  restore(SETTINGS_ENV, saved.settings);
  await rm(dir, { recursive: true, force: true });
});

describe('desktop provider management actions', () => {
  it('adds a custom provider atomically, assigns a stable slug and keeps existing settings', async () => {
    await writeFile(file, JSON.stringify({ provider: 'CODEX_LOCAL', model: 'gpt-5.4' }));
    assert.deepEqual(
      await actions.addDesktopProvider({
        label: 'My CLI',
        driver: 'generic',
        command: 'my-cli',
        args: ['run', '--model', '{model}'],
      }),
      { ok: true },
    );
    const raw = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(raw, {
      provider: 'CODEX_LOCAL',
      model: 'gpt-5.4',
      providers: [
        {
          id: 'my-cli',
          label: 'My CLI',
          driver: 'generic',
          command: 'my-cli',
          args: ['run', '--model', '{model}'],
        },
      ],
    });
    assert.deepEqual(
      await actions.addDesktopProvider({
        label: 'My CLI',
        driver: 'generic',
        command: 'other-cli',
      }),
      { ok: true },
    );
    const second = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(
      second.providers.map((provider: { id: string }) => provider.id),
      ['my-cli', 'my-cli-2'],
    );
    assert.equal(second.providers[1].modelsArgs, undefined);
  });

  it('rejects invalid custom providers and non-desktop mode without changing the file', async () => {
    await writeFile(file, JSON.stringify({ provider: 'CLAUDE_LOCAL' }));
    const before = await readFile(file, 'utf8');
    for (const invalid of [
      { label: '', driver: 'generic', command: 'my-cli' },
      { label: 'Bad', driver: 'unknown', command: 'my-cli' },
      { label: 'Bad', driver: 'generic', command: '--flag' },
      { label: 'Bad', driver: 'generic', command: 'my-cli', args: ['bad\narg'] },
      { label: 'Bad', driver: 'claude', command: 'my-cli', args: 'nope' },
    ]) {
      const result = await actions.addDesktopProvider(invalid);
      assert.equal(result.ok, false);
      assert.equal(await readFile(file, 'utf8'), before);
    }
    delete process.env[MODE_ENV];
    assert.equal(
      (await actions.addDesktopProvider({ label: 'X', driver: 'generic', command: 'x' })).ok,
      false,
    );
    assert.equal(await readFile(file, 'utf8'), before);
  });

  it('rejects adding a custom provider beyond the limit without corrupting settings', async () => {
    for (let index = 0; index < MAX_CUSTOM_PROVIDERS; index += 1) {
      const result = await actions.addDesktopProvider({
        label: `Provider ${index}`,
        driver: 'generic',
        command: `cli-${index}`,
      });
      assert.equal(result.ok, true);
    }
    const before = await readFile(file, 'utf8');
    const overflow = await actions.addDesktopProvider({
      label: 'Overflow',
      driver: 'generic',
      command: 'overflow-cli',
    });
    assert.equal(overflow.ok, false);
    assert.match(overflow.ok ? '' : overflow.message, /32 custom providers/i);
    assert.equal(await readFile(file, 'utf8'), before);
    const stored = await settings.readDesktopProvider(process.env);
    assert.equal(stored.ok, true);
    if (stored.ok) assert.equal(stored.providers?.length, MAX_CUSTOM_PROVIDERS);
  });

  it('selects a custom provider and round trips its model and effort', async () => {
    await actions.addDesktopProvider({
      label: 'My CLI',
      driver: 'generic',
      command: 'my-cli',
      modelsArgs: ['--list'],
    });
    assert.deepEqual(await actions.updateDesktopProvider('my-cli'), { ok: true });
    assert.deepEqual(
      await actions.updateDesktopAiSettings({
        provider: 'my-cli',
        model: 'custom-model-long-'.repeat(6),
        effort: 'fast',
      }),
      { ok: true },
    );
    const stored = await settings.readDesktopProvider(process.env);
    assert.equal(stored.ok, true);
    if (stored.ok) {
      assert.equal(stored.provider, 'my-cli');
      assert.equal(stored.model, `custom-model-long-`.repeat(6));
      assert.equal(stored.effort, 'fast');
      assert.equal(stored.providers?.[0]?.id, 'my-cli');
    }
  });

  it('refuses to remove a selected custom provider, then removes it when unused', async () => {
    await actions.addDesktopProvider({ label: 'First', driver: 'generic', command: 'first' });
    await actions.addDesktopProvider({ label: 'Second', driver: 'generic', command: 'second' });
    await actions.updateDesktopProvider('first');
    const selected = await actions.removeDesktopProvider('first');
    assert.equal(selected.ok, false);
    assert.match(selected.ok ? '' : selected.message, /Switch|currently selected|before removing/i);
    assert.deepEqual(await actions.updateDesktopProvider('CLAUDE_LOCAL'), { ok: true });
    assert.deepEqual(await actions.removeDesktopProvider('first'), { ok: true });
    const raw = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(raw, {
      provider: 'CLAUDE_LOCAL',
      providers: [
        { id: 'second', label: 'Second', driver: 'generic', command: 'second', args: [] },
      ],
    });
    assert.equal((await actions.removeDesktopProvider('CLAUDE_LOCAL')).ok, false);
    assert.equal((await actions.removeDesktopProvider('missing')).ok, false);
  });
});
