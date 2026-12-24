import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  DESKTOP_SETTINGS_ENV,
  type DesktopEnv,
  probeDesktopClis,
  readDesktopProvider,
  writeDesktopAiSettings,
  writeDesktopProvider,
} from './desktop-settings';

async function withDir<T>(run: (dir: string, env: DesktopEnv) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'jf-dash-desktop-'));
  try {
    return await run(dir, { [DESKTOP_SETTINGS_ENV]: join(dir, 'settings.json') });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('desktop provider file', () => {
  it('defaults to Claude Code when the variable is unset or the file is missing', async () => {
    assert.deepEqual(await readDesktopProvider({}), {
      ok: true,
      provider: 'CLAUDE_LOCAL',
      source: 'default',
    });
    await withDir(async (_dir, env) => {
      assert.deepEqual(await readDesktopProvider(env), {
        ok: true,
        provider: 'CLAUDE_LOCAL',
        source: 'default',
      });
    });
  });

  it('rejects a relative path without touching the disk', async () => {
    const env = { [DESKTOP_SETTINGS_ENV]: 'relative/settings.json' };
    const read = await readDesktopProvider(env);
    assert.equal(read.ok, false);
    const written = await writeDesktopProvider(env, 'CODEX_LOCAL');
    assert.equal(written.ok, false);
  });

  it('refuses to write when the path is not configured', async () => {
    assert.equal((await writeDesktopProvider({}, 'CODEX_LOCAL')).ok, false);
  });

  it('persists the provider as JSON and reads it back', async () => {
    await withDir(async (dir, env) => {
      assert.deepEqual(await writeDesktopProvider(env, 'CODEX_LOCAL'), { ok: true });
      const raw = await readFile(env[DESKTOP_SETTINGS_ENV] as string, 'utf8');
      assert.deepEqual(JSON.parse(raw), { provider: 'CODEX_LOCAL' });
      assert.deepEqual(await readDesktopProvider(env), {
        ok: true,
        provider: 'CODEX_LOCAL',
        source: 'file',
      });
      assert.deepEqual(await readdir(dir), ['settings.json']);
    });
  });

  it('replaces an existing value and leaves no temporary file behind', async () => {
    await withDir(async (dir, env) => {
      await writeDesktopProvider(env, 'CODEX_LOCAL');
      await writeDesktopProvider(env, 'CLAUDE_LOCAL');
      const read = await readDesktopProvider(env);
      assert.equal(read.ok && read.provider, 'CLAUDE_LOCAL');
      assert.deepEqual(await readdir(dir), ['settings.json']);
    });
  });

  it('rejects an unknown provider and keeps the stored file unchanged', async () => {
    await withDir(async (_dir, env) => {
      await writeDesktopProvider(env, 'CODEX_LOCAL');
      const before = await readFile(env[DESKTOP_SETTINGS_ENV] as string, 'utf8');
      const result = await writeDesktopProvider(env, 'OPENAI' as never);
      assert.equal(result.ok, false);
      assert.equal(await readFile(env[DESKTOP_SETTINGS_ENV] as string, 'utf8'), before);
    });
  });

  it('reports a corrupt file instead of defaulting, and a write repairs it', async () => {
    await withDir(async (_dir, env) => {
      const path = env[DESKTOP_SETTINGS_ENV] as string;
      await writeFile(path, '{not json');
      assert.equal((await readDesktopProvider(env)).ok, false);
      await writeFile(path, JSON.stringify({ provider: 'OPENAI' }));
      assert.equal((await readDesktopProvider(env)).ok, false);
      assert.deepEqual(await writeDesktopProvider(env, 'CLAUDE_LOCAL'), { ok: true });
      assert.equal((await readDesktopProvider(env)).ok, true);
    });
  });

  it('reports filesystem details only to legacy callers without changing the blocker', async () => {
    await withDir(async (dir) => {
      const blocker = join(dir, 'blocker');
      await writeFile(blocker, 'x');
      const env = { [DESKTOP_SETTINGS_ENV]: join(blocker, 'settings.json') };
      const failure = await mkdir(blocker, { recursive: true }).catch((error: unknown) => error);
      assert.ok(failure instanceof Error);
      assert.match(failure.message, /EEXIST/);
      assert.deepEqual(await writeDesktopProvider(env, 'CODEX_LOCAL'), {
        ok: false,
        message: `Could not save the provider: ${failure.message}.`,
      });
      assert.equal(await readFile(blocker, 'utf8'), 'x');
      assert.deepEqual(await readdir(dir), ['blocker']);
      assert.deepEqual(await writeDesktopAiSettings(env, { provider: 'CODEX_LOCAL' }), {
        ok: false,
        message: 'Could not save desktop AI settings.',
      });
      assert.equal(await readFile(blocker, 'utf8'), 'x');
      assert.deepEqual(await readdir(dir), ['blocker']);
    });
  });
});

describe('desktop CLI availability', () => {
  it('probes only the fixed commands with --version and an allowlisted environment', async () => {
    const calls: { binary: string; args: readonly string[]; env: DesktopEnv }[] = [];
    const result = await probeDesktopClis(
      {
        PATH: '/bin',
        HOME: '/home/u',
        DATABASE_URL: 'postgres://secret',
        JOBS_FINDER_DESKTOP_TOKEN: 'x'.repeat(64),
        OPENAI_API_KEY: 'sk-secret',
        ANTHROPIC_API_KEY: 'sk-secret',
      },
      async (binary, args, env) => {
        calls.push({ binary, args, env });
        return binary === 'claude' ? { code: 0, stdout: '2.1.346 (Claude Code)\nmore' } : null;
      },
    );
    assert.deepEqual(result, [
      { provider: 'CLAUDE_LOCAL', available: true, version: '2.1.346 (Claude Code)' },
      { provider: 'CODEX_LOCAL', available: false, version: null },
      { provider: 'opencode-local', available: false, version: null },
      { provider: 'GROK_LOCAL', available: false, version: null },
    ]);
    assert.deepEqual(
      calls.map((call) => [call.binary, call.args]),
      [
        ['claude', ['--version']],
        ['codex', ['--version']],
        ['opencode', ['--version']],
        ['grok', ['--version']],
      ],
    );
    for (const call of calls) {
      assert.deepEqual(Object.keys(call.env).sort(), ['HOME', 'PATH']);
    }
  });

  it('treats a failing or throwing probe as unavailable', async () => {
    const result = await probeDesktopClis({}, async (binary) => {
      if (binary === 'codex') throw new Error('boom');
      return { code: 1, stdout: '' };
    });
    assert.deepEqual(result, [
      { provider: 'CLAUDE_LOCAL', available: false, version: null },
      { provider: 'CODEX_LOCAL', available: false, version: null },
      { provider: 'opencode-local', available: false, version: null },
      { provider: 'GROK_LOCAL', available: false, version: null },
    ]);
  });
});
