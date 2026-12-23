import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { resolveDesktopCv } from '@jobs-finder/database/desktop-ai';
import { fakeTable } from '../fake-table';
import { signIn, world } from '../test-support';

const actions = await import('./actions');
const queries = await import('./queries');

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
  dir = await mkdtemp(join(tmpdir(), 'jf-dash-actions-'));
  file = join(dir, 'settings.json');
  process.env[SETTINGS_ENV] = file;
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

describe('setUserSearchPaused validation', () => {
  it('rejects non-boolean values at runtime', async () => {
    assert.deepEqual(await actions.setUserSearchPaused('yes' as never), {
      ok: false,
      message: 'Search can only be paused or running.',
    });
  });
});

describe('updateDesktopProvider', () => {
  it('persists the chosen provider in desktop mode', async () => {
    process.env[MODE_ENV] = '1';
    assert.deepEqual(await actions.updateDesktopProvider('CODEX_LOCAL'), { ok: true });
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { provider: 'CODEX_LOCAL' });
  });

  it('rejects a cloud provider in desktop mode and writes nothing', async () => {
    process.env[MODE_ENV] = '1';
    const result = await actions.updateDesktopProvider('OPENAI' as never);
    assert.equal(result.ok, false);
    await assert.rejects(readFile(file, 'utf8'), /ENOENT/);
  });

  it('is refused outside desktop mode', async () => {
    delete process.env[MODE_ENV];
    const result = await actions.updateDesktopProvider('CODEX_LOCAL');
    assert.equal(result.ok, false);
    await assert.rejects(readFile(file, 'utf8'), /ENOENT/);
  });

  it('requires a signed-in user', async () => {
    process.env[MODE_ENV] = '1';
    world.user = null;
    await assert.rejects(actions.updateDesktopProvider('CODEX_LOCAL'), /no-user/);
    await assert.rejects(readFile(file, 'utf8'), /ENOENT/);
  });
});

describe('getDesktopScoringSettings', () => {
  it('is null outside desktop mode', async () => {
    delete process.env[MODE_ENV];
    assert.equal(await queries.getDesktopScoringSettings(), null);
  });

  it('is null for any desktop flag other than exactly 1', async () => {
    process.env[MODE_ENV] = 'true';
    assert.equal(await queries.getDesktopScoringSettings(), null);
  });

  it('reports the stored provider without probing any CLI', async () => {
    process.env[MODE_ENV] = '1';
    await actions.updateDesktopProvider('CODEX_LOCAL');
    const settings = await queries.getDesktopScoringSettings();
    assert.equal(settings?.ai?.provider, 'CODEX_LOCAL');
    assert.equal(settings?.error, null);
    assert.equal(settings?.writable, true);
    assert.deepEqual(settings?.customProviders, []);
  });
});

describe('updateDesktopAiSettings', () => {
  const settings = {
    provider: 'CLAUDE_LOCAL',
    model: 'claude-sonnet-4-6',
    effort: 'medium',
    cv: { provider: 'CODEX_LOCAL', model: 'gpt-5.4', effort: 'xhigh' },
  } as const;

  it('requires a desktop session before writing', async () => {
    process.env[MODE_ENV] = 'true';
    assert.equal((await actions.updateDesktopAiSettings(settings)).ok, false);
    process.env[MODE_ENV] = '1';
    world.user = null;
    await assert.rejects(actions.updateDesktopAiSettings(settings), /no-user/);
    await assert.rejects(readFile(file), /ENOENT/);
  });

  it('round trips a split choice, rejects invalid replacements and can restore sharing', async () => {
    process.env[MODE_ENV] = '1';
    assert.deepEqual(await actions.updateDesktopAiSettings(settings), { ok: true });
    const split = (await queries.getDesktopScoringSettings())?.ai;
    assert.deepEqual(split, settings);
    assert.deepEqual(resolveDesktopCv(split), settings.cv);
    const before = await readFile(file, 'utf8');
    for (const invalid of [
      { ...settings, effort: 'bad\neffort' },
      { ...settings, model: '--tools' },
      { ...settings, model: '' },
      { provider: 'CLAUDE_LOCAL', effort: 'high' },
      { ...settings, cv: { provider: 'UNKNOWN' } },
      { ...settings, cv: { ...settings.cv, cv: settings.cv } },
      { ...settings, cv: null },
    ]) {
      assert.equal((await actions.updateDesktopAiSettings(invalid)).ok, false);
      assert.equal(await readFile(file, 'utf8'), before);
    }
    const shared = { provider: 'CLAUDE_LOCAL', model: 'cli-default' };
    assert.deepEqual(await actions.updateDesktopAiSettings(shared), { ok: true });
    const savedChoice = (await queries.getDesktopScoringSettings())?.ai;
    assert.deepEqual(savedChoice, shared);
    assert.deepEqual(resolveDesktopCv(savedChoice), shared);
  });
});
