import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildHarnessEnv,
  buildServerEnv,
  createSessionToken,
  DESKTOP_ENV,
  desktopOrigin,
  isSessionToken,
  systemEnv,
} from './launch-env';

const HOST_ENV = {
  Path: 'C:\\Windows',
  SystemRoot: 'C:\\Windows',
  USERPROFILE: 'C:\\Users\\someone',
  CODEX_HOME: 'C:\\Users\\someone\\.codex',
  GROK_HOME: 'C:\\Users\\someone\\.grok',
  XAI_API_KEY: 'xai-secret',
  DATABASE_URL: 'postgres://user:secret@host/db',
  OPENAI_API_KEY: 'sk-secret',
  CLAUDE_CODE_OAUTH_TOKEN: 'oauth-secret',
  TYPESAFE_API_KEY: 'ts-secret',
  OTHER_SECRET: 'auth-secret',
  JOBS_FINDER_DESKTOP_TOKEN: 'a'.repeat(64),
  NODE_OPTIONS: '--require evil.js',
};

const TOKEN = 'b'.repeat(64);

test('session tokens are 64 hex characters and differ on every call', () => {
  const first = createSessionToken();
  const second = createSessionToken();
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(isSessionToken(first), true);
  assert.notEqual(first, second);
  assert.equal(isSessionToken('xyz'), false);
});

test('the origin is the exact loopback address and rejects invalid ports', () => {
  assert.equal(desktopOrigin(4321), 'http://127.0.0.1:4321');
  assert.throws(() => desktopOrigin(0));
  assert.throws(() => desktopOrigin(70000));
});

test('systemEnv keeps only allowlisted names, case-insensitively, and no secrets', () => {
  const picked = systemEnv(HOST_ENV);
  assert.deepEqual(Object.keys(picked).sort(), [
    'CODEX_HOME',
    'GROK_HOME',
    'Path',
    'SystemRoot',
    'USERPROFILE',
  ]);
});

test('server env carries the desktop contract and none of the host secrets', () => {
  const env = buildServerEnv({
    base: HOST_ENV,
    port: 5555,
    token: TOKEN,
    databaseUrl: 'postgres://local',
    settingsPath: 'C:\\data\\desktop-settings.json',
  });
  assert.equal(env[DESKTOP_ENV.FLAG], '1');
  assert.equal(env[DESKTOP_ENV.TOKEN], TOKEN);
  assert.equal(env[DESKTOP_ENV.ORIGIN], 'http://127.0.0.1:5555');
  assert.equal(env.PORT, '5555');
  assert.equal(env.HOSTNAME, '127.0.0.1');
  assert.equal(env.DATABASE_URL, 'postgres://local');
  assert.equal(env.ELECTRON_RUN_AS_NODE, '1');
  for (const forbidden of [
    'OPENAI_API_KEY',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'TYPESAFE_API_KEY',
    'OTHER_SECRET',
    'NODE_OPTIONS',
  ]) {
    assert.equal(forbidden in env, false, forbidden);
  }
  assert.throws(() =>
    buildServerEnv({ base: {}, port: 5555, token: 'short', databaseUrl: 'x', settingsPath: 'y' }),
  );
});

test('harness env never receives the desktop token or the origin', () => {
  const env = buildHarnessEnv({
    base: HOST_ENV,
    databaseUrl: 'postgres://local',
    settingsPath: 'C:\\data\\desktop-settings.json',
  });
  assert.equal(env[DESKTOP_ENV.FLAG], '1');
  assert.equal(env.DATABASE_URL, 'postgres://local');
  assert.equal(DESKTOP_ENV.TOKEN in env, false);
  assert.equal(DESKTOP_ENV.ORIGIN in env, false);
  assert.equal('OPENAI_API_KEY' in env, false);
});
