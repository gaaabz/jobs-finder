import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { DEV_FLAG, devServerArgs, isDevLaunch } from './dev';
import {
  buildDevHarnessEnv,
  buildDevServerEnv,
  DESKTOP_ENV,
  LOOPBACK_HOST,
  TOKEN_HEADER,
} from './launch-env';
import { resolveDevLayout } from './layout';

const TOKEN = 'e'.repeat(64);
const HOST_ENV = {
  Path: 'C:\\Windows',
  SystemRoot: 'C:\\Windows',
  USERPROFILE: 'C:\\Users\\someone',
  CODEX_HOME: 'C:\\Users\\someone\\.codex',
  DATABASE_URL: 'postgres://user:secret@host/db',
  OPENAI_API_KEY: 'sk-secret',
  JOBS_FINDER_DESKTOP_TOKEN: 'a'.repeat(64),
  JOBS_FINDER_DESKTOP_BUILD: '1',
  NODE_OPTIONS: '--require evil.js',
};

test('the dev flag is detected only when present', () => {
  assert.equal(DEV_FLAG, '--dev');
  assert.equal(isDevLaunch(['electron', '--dev']), true);
  assert.equal(isDevLaunch(['electron']), false);
  assert.equal(isDevLaunch(['electron', '--dev=false']), false);
});

test('the dev server runs the workspace Next bin on an explicit loopback port', () => {
  assert.deepEqual(devServerArgs('C:\\repo\\next', 5555), [
    'C:\\repo\\next',
    'dev',
    '-H',
    LOOPBACK_HOST,
    '-p',
    '5555',
  ]);
  assert.throws(() => devServerArgs('next', 0));
  assert.throws(() => devServerArgs('next', 70000));
});

test('the dev layout is derived from the dev bundle location', () => {
  const repo = join(process.cwd(), 'fixture-repo');
  const main = join(repo, 'apps', 'desktop', 'dist', 'dev', 'main.mjs');
  const layout = resolveDevLayout(pathToFileURL(main).href);
  assert.equal(layout.repoRoot, repo);
  assert.equal(layout.main, main);
  assert.equal(layout.dashboardDir, join(repo, 'apps', 'dashboard'));
  assert.equal(
    layout.nextBin,
    join(repo, 'apps', 'dashboard', 'node_modules', 'next', 'dist', 'bin', 'next'),
  );
  assert.equal(
    layout.harnessLauncher,
    join(repo, 'apps', 'desktop', 'dist', 'dev', 'harness', 'launcher.mjs'),
  );
  assert.equal(layout.migrationsDir, join(repo, 'packages', 'database', 'prisma', 'migrations'));
});

test('the dev server env carries the desktop contract in development mode', () => {
  const env = buildDevServerEnv({
    base: HOST_ENV,
    port: 5555,
    token: TOKEN,
    databaseUrl: 'postgres://local',
    settingsPath: 'C:\\data\\desktop-settings.json',
  });
  assert.equal(env.NODE_ENV, 'development');
  assert.equal(env[DESKTOP_ENV.FLAG], '1');
  assert.equal(env[DESKTOP_ENV.TOKEN], TOKEN);
  assert.equal(env[DESKTOP_ENV.ORIGIN], 'http://127.0.0.1:5555');
  assert.equal(env.PORT, '5555');
  assert.equal(env.HOSTNAME, '127.0.0.1');
  assert.equal(env.DATABASE_URL, 'postgres://local');
  assert.equal(env[DESKTOP_ENV.SETTINGS], 'C:\\data\\desktop-settings.json');
  assert.equal(env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(env.NEXT_TELEMETRY_DISABLED, '1');
  assert.equal(env[DESKTOP_ENV.BUILD], undefined);
  assert.equal('NODE_OPTIONS' in env, false);
  assert.equal('OPENAI_API_KEY' in env, false);
  assert.throws(() =>
    buildDevServerEnv({
      base: {},
      port: 5555,
      token: 'short',
      databaseUrl: 'x',
      settingsPath: 'y',
    }),
  );
});

test('the dev harness env stays without the token or origin', () => {
  const env = buildDevHarnessEnv({
    base: HOST_ENV,
    databaseUrl: 'postgres://local',
    settingsPath: 'C:\\data\\desktop-settings.json',
  });
  assert.equal(env.NODE_ENV, 'development');
  assert.equal(env[DESKTOP_ENV.FLAG], '1');
  assert.equal(env.DATABASE_URL, 'postgres://local');
  assert.equal(env[DESKTOP_ENV.SETTINGS], 'C:\\data\\desktop-settings.json');
  assert.equal(DESKTOP_ENV.TOKEN in env, false);
  assert.equal(DESKTOP_ENV.ORIGIN in env, false);
  assert.equal(TOKEN_HEADER.toUpperCase() in env, false);
  assert.equal('OPENAI_API_KEY' in env, false);
});
