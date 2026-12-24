import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { buildLocalLaunch } from '@jobs-finder/database/local-launcher';
import { QuotaExhaustedError } from '../scoring/types';
import {
  buildNativeSessionEnv,
  classifyLocalFailure,
  isUsageLimitText,
  probeLocalCli,
  runLocalProcess,
} from './local-cli';

const dir = mkdtempSync(join(tmpdir(), 'jf-local-cli-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));

function script(name: string, source: string): string {
  const path = join(dir, name);
  writeFileSync(path, source, 'utf8');
  return path;
}

function run(
  args: string[],
  input: string,
  extra: { timeoutMs?: number; signal?: AbortSignal } = {},
) {
  return runLocalProcess({
    binary: process.execPath,
    args,
    input,
    cwd: dir,
    env: process.env,
    timeoutMs: extra.timeoutMs ?? 10_000,
    label: 'fake CLI',
    signal: extra.signal,
  });
}

test('runLocalProcess delivers a large prompt on stdin, never on argv', async () => {
  const echo = script(
    'echo.mjs',
    "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>process.stdout.write(JSON.stringify({len:d.length,argc:process.argv.length})));",
  );
  const prompt = 'x'.repeat(200_000);
  const result = await run([echo], prompt);
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), { len: 200_000, argc: 2 });
});

test('runLocalProcess passes shell metacharacters as literal arguments', async () => {
  const argv = script('argv.mjs', 'process.stdout.write(JSON.stringify(process.argv.slice(2)));');
  const hostile = ['a & echo pwned', '$(whoami)', '"; rm -rf /', '`id`', '|x'];
  const result = await run([argv, ...hostile], '');
  assert.deepEqual(JSON.parse(result.stdout), hostile);
});

test('runLocalProcess resolves non-zero exit with stderr', async () => {
  const fail = script('fail.mjs', "process.stderr.write('boom');process.exit(3);");
  const result = await run([fail], '');
  assert.equal(result.code, 3);
  assert.equal(result.stderr, 'boom');
});

test('runLocalProcess rejects on timeout', async () => {
  const hang = script('hang.mjs', 'setInterval(()=>{},1000);');
  await assert.rejects(run([hang], '', { timeoutMs: 200 }), /timed out after 200ms/);
});

test('runLocalProcess rejects on abort and when already aborted', async () => {
  const hang = script('hang2.mjs', 'setInterval(()=>{},1000);');
  const controller = new AbortController();
  const pending = run([hang], '', { signal: controller.signal });
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(pending, /aborted/);
  await assert.rejects(run([hang], '', { signal: controller.signal }), /aborted/);
});

test('runLocalProcess reports a missing binary clearly', async () => {
  await assert.rejects(
    runLocalProcess({
      binary: 'jobs-finder-no-such-cli',
      args: [],
      input: '',
      cwd: dir,
      env: process.env,
      timeoutMs: 5_000,
      label: 'ghost CLI',
    }),
    /ghost CLI was not found/,
  );
});

test('buildNativeSessionEnv keeps only allowlisted variables and never any credential', () => {
  const env = buildNativeSessionEnv(
    {
      ANTHROPIC_API_KEY: 'a',
      ANTHROPIC_AUTH_TOKEN: 'b',
      CLAUDE_CODE_OAUTH_TOKEN: 'c',
      OPENAI_API_KEY: 'd',
      CODEX_API_KEY: 'e',
      XAI_API_KEY: 'x',
      GITHUB_TOKEN: 'f',
      DATABASE_URL: 'postgres://x',
      AWS_SECRET_ACCESS_KEY: 'g',
      RANDOM_THING: 'h',
      PATH: '/bin',
      HOME: '/home/u',
      LC_ALL: 'C',
      Path: 'C:\\Windows',
      USERPROFILE: 'C:\\Users\\u',
      CODEX_HOME: '/codex',
      GROK_HOME: '/grok',
      HTTPS_PROXY: 'http://proxy',
    },
    { MAX_THINKING_TOKENS: '0' },
  );
  assert.deepEqual(env, {
    PATH: '/bin',
    HOME: '/home/u',
    LC_ALL: 'C',
    Path: 'C:\\Windows',
    USERPROFILE: 'C:\\Users\\u',
    CODEX_HOME: '/codex',
    GROK_HOME: '/grok',
    HTTPS_PROXY: 'http://proxy',
    MAX_THINKING_TOKENS: '0',
  });
});

test('buildNativeSessionEnv extra variables win over the base and are never filtered', () => {
  const env = buildNativeSessionEnv({ PATH: '/bin' }, { PATH: '/other', CUSTOM: '1' });
  assert.deepEqual(env, { PATH: '/other', CUSTOM: '1' });
});

test('usage limit text is classified as QuotaExhaustedError, anything else as plain Error', () => {
  assert.equal(isUsageLimitText("You've hit your usage limit"), true);
  assert.equal(isUsageLimitText('network down'), false);
  assert.ok(classifyLocalFailure('x', 'usage limit reached') instanceof QuotaExhaustedError);
  const plain = classifyLocalFailure('x', 'network down');
  assert.ok(!(plain instanceof QuotaExhaustedError));
  assert.match(plain.message, /exited with a failure: network down/);
});

test('Windows launcher prefers .exe executables and unwraps npm .cmd shims', () => {
  const root = mkdtempSync(join(tmpdir(), 'jf-launcher-'));
  try {
    const bin = join(root, 'bin');
    const real = join(bin, 'real');
    mkdirSync(real, { recursive: true });
    const realExe = join(real, 'tool.exe');
    writeFileSync(realExe, '');
    const shim = join(bin, 'tool.cmd');
    writeFileSync(shim, '@ECHO off\r\n"%dp0%\\real\\tool.exe" %*\r\n');
    const env = { PATH: bin, PATHEXT: '.EXE;.CMD', COMSPEC: 'cmd.exe' };
    const unwrapped = buildLocalLaunch('tool', ['--version'], { platform: 'win32', env });
    assert.equal(unwrapped.command, realExe);
    assert.deepEqual(unwrapped.args, ['--version']);
    assert.equal(unwrapped.windowsVerbatimArguments, undefined);
    const direct = join(bin, 'tool.exe');
    writeFileSync(direct, '');
    const preferred = buildLocalLaunch('tool', ['--version'], { platform: 'win32', env });
    assert.equal(preferred.command, direct);
    const wrapperDir = join(root, 'wrapper');
    mkdirSync(wrapperDir);
    writeFileSync(join(wrapperDir, 'wrap.cmd'), '@ECHO off\r\necho %*');
    const wrapped = buildLocalLaunch('wrap', ['hello world'], {
      platform: 'win32',
      env: { PATH: wrapperDir, PATHEXT: '.CMD', COMSPEC: 'cmd.exe' },
    });
    assert.equal(wrapped.command, 'cmd.exe');
    assert.equal(wrapped.windowsVerbatimArguments, true);
    assert.match(wrapped.args.join(' '), /wrap\.cmd/);
    assert.throws(
      () =>
        buildLocalLaunch('wrap', ['bad%value'], {
          platform: 'win32',
          env: { PATH: wrapperDir, PATHEXT: '.CMD', COMSPEC: 'cmd.exe' },
        }),
      /safely/,
    );
    assert.deepEqual(buildLocalLaunch('tool', ['--x'], { platform: 'linux' }), {
      command: 'tool',
      args: ['--x'],
    });
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('probeLocalCli reports version for a working binary and an error for a missing one', async () => {
  const version = script('ver.mjs', "console.log('fake 1.2.3');");
  const ok = await probeLocalCli(process.execPath, [version]);
  assert.equal(ok.available, true);
  assert.equal(ok.version, 'fake 1.2.3');
  const missing = await probeLocalCli('jobs-finder-no-such-cli');
  assert.equal(missing.available, false);
  assert.equal(missing.version, null);
  assert.match(missing.error ?? '', /not found/);
});
