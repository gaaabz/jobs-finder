import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, type TestContext, test } from 'node:test';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { applyUrlAllowed } from '../src/security';
import { DESKTOP_DIR } from './lib/paths';

const electron = createRequire(import.meta.url)('electron') as string;

async function run(t: TestContext, ...args: string[]): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'jobs-finder-apply-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const entry = join(dir, 'apply.mjs');
  await build({
    entryPoints: [join(DESKTOP_DIR, 'scripts', 'apply-scenarios.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    external: ['electron', 'pg-native'],
    outfile: entry,
    logLevel: 'error',
    banner: {
      js: "import { createRequire as __r } from 'node:module'; const require = __r(import.meta.url);",
    },
  });
  await build({
    entryPoints: [join(DESKTOP_DIR, 'src', 'apply-preload.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    outfile: join(dir, 'apply-preload.cjs'),
    logLevel: 'error',
  });
  const { SYSTEMROOT, WINDIR, PATH, DISPLAY, WAYLAND_DISPLAY, XDG_RUNTIME_DIR } = process.env;
  const env = {
    ...{ SYSTEMROOT, WINDIR, PATH, DISPLAY, WAYLAND_DISPLAY, XDG_RUNTIME_DIR },
    ...{ HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir },
    ...{ TEMP: dir, TMP: dir, TMPDIR: dir },
  };
  const profile = `--user-data-dir=${join(dir, 'userData')}`;
  await promisify(execFile)(electron, [entry, profile, ...args], {
    cwd: dir,
    timeout: 120_000,
    env,
  });
}

describe('applications in the embedded browser', { concurrency: true }, () => {
  test('the first form is reviewed, the next one repeats it, and nothing is sent twice', (t) =>
    run(t));
  test('two applications wait at once and share what the user answers in the app', (t) =>
    run(t, '--together'));
  test('a form made of web components is opened, read, filled and sent', (t) =>
    run(t, '--components'));
  test('the job location and the location search of a Lever form are chosen from their lists', (t) =>
    run(t, '--lists'));
  test('dates and lists that are not standard are read, asked and filled in', (t) =>
    run(t, '--custom'));
  test('a form that opens late, in a page nobody is looking at, is filled in step by step', (t) =>
    run(t, '--slow'));
  test('an Easy Apply waits its turn, then goes through the LinkedIn dialog step by step', (t) =>
    run(t, '--easy'));
  test('a password is never read, not even when the page shows it as text', (t) =>
    run(t, '--secrets'));
});

test('the embedded browser opens secure pages only', () => {
  assert.equal(applyUrlAllowed('https://jobs.lever.co/a'), true);
  for (const url of ['http://a.test', 'file:///c:/x', 'javascript:1', 'https://u:p@a.test', 'x'])
    assert.equal(applyUrlAllowed(url), false);
});
