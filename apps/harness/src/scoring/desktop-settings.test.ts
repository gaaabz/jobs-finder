import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DESKTOP_SETTINGS_ENV, readDesktopSettings } from './desktop-settings';

async function withSettings<T>(
  content: string | null,
  run: (env: NodeJS.ProcessEnv, path: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'jf-desktop-settings-'));
  const path = join(dir, 'settings.json');
  try {
    if (content !== null) await writeFile(path, content);
    return await run({ [DESKTOP_SETTINGS_ENV]: path }, path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('an absent file defaults to Claude', async () => {
  const result = await withSettings(null, (env) => readDesktopSettings(env));
  assert.deepEqual(result, { ok: true, provider: 'CLAUDE_LOCAL', source: 'default' });
});

test('an unset path defaults to Claude', async () => {
  assert.deepEqual(await readDesktopSettings({}), {
    ok: true,
    provider: 'CLAUDE_LOCAL',
    source: 'default',
  });
});

test('the file selects the provider and is read on every call', async () => {
  await withSettings('{"provider":"CODEX_LOCAL"}', async (env, path) => {
    assert.deepEqual(await readDesktopSettings(env), {
      ok: true,
      provider: 'CODEX_LOCAL',
      source: 'file',
    });
    await writeFile(path, '{"provider":"CLAUDE_LOCAL","other":1}');
    assert.deepEqual(await readDesktopSettings(env), {
      ok: true,
      provider: 'CLAUDE_LOCAL',
      source: 'file',
    });
  });
});

test('malformed content fails without defaulting or falling back to cloud', async () => {
  for (const content of [
    '',
    '{',
    'null',
    '[]',
    '{}',
    '{"provider":"OPENAI"}',
    '{"provider":"JEV"}',
    '{"provider":"CLAUDE"}',
    '{"provider":1}',
  ]) {
    const result = await withSettings(content, (env) => readDesktopSettings(env));
    assert.equal(result.ok, false, content);
  }
});

test('a relative path and an unreadable path fail', async () => {
  const relative = await readDesktopSettings({ [DESKTOP_SETTINGS_ENV]: 'settings.json' });
  assert.equal(relative.ok, false);
  const unreadable = await readDesktopSettings({ [DESKTOP_SETTINGS_ENV]: tmpdir() });
  assert.equal(unreadable.ok, false);
});

test('failure reasons never echo the path or the content', async () => {
  const result = await withSettings('{"provider":"secret-value"}', (env, path) =>
    readDesktopSettings(env).then((value) => ({ value, path })),
  );
  assert.equal(result.value.ok, false);
  if (!result.value.ok) {
    assert.ok(!result.value.reason.includes(result.path));
    assert.ok(!result.value.reason.includes('secret-value'));
  }
});

test('fails closed on structurally invalid model, effort or CV override', async () => {
  for (const fields of [
    { model: '' },
    { model: '--tools' },
    { model: 'gpt-5.4\nother' },
    { effort: 'low' },
    { provider: 'CLAUDE_LOCAL', model: 'cli-default', effort: '--bad' },
    { cv: { provider: 'UNKNOWN' } },
    { cv: { provider: 'CODEX_LOCAL', effort: 'high' } },
  ]) {
    const content = JSON.stringify(
      fields.provider ? fields : { provider: 'CLAUDE_LOCAL', ...fields },
    );
    assert.equal((await withSettings(content, (env) => readDesktopSettings(env))).ok, false);
  }
});

test('accepts long model and effort values, unknown saved models and custom providers', async () => {
  const model = `claude-model-${'x'.repeat(120)}`;
  const effort = `effort-${'y'.repeat(80)}`;
  const custom = {
    id: 'my-cli',
    label: 'My CLI',
    driver: 'generic',
    command: 'my-cli',
    args: ['--model', '{model}', '--effort', '{effort}'],
  };
  const content = JSON.stringify({
    provider: 'my-cli',
    model,
    effort,
    providers: [custom],
  });
  const result = await withSettings(content, (env) => readDesktopSettings(env));
  assert.deepEqual(result, {
    ok: true,
    provider: 'my-cli',
    model,
    effort,
    providers: [custom],
    source: 'file',
  });
  const unknown = await withSettings(
    JSON.stringify({ provider: 'other-cli', model, providers: [custom] }),
    (env) => readDesktopSettings(env),
  );
  assert.equal(unknown.ok, false);
});
