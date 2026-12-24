import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildIsolatedGrokEnv } from './grok-env';

const env = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;

test('Grok runs in an empty home and keeps only the sign-in of the real one', () => {
  const isolated = buildIsolatedGrokEnv(env({ Path: 'bin', UserProfile: 'real' }), 'temp');
  assert.equal(isolated.Path, 'bin');
  assert.equal(isolated.UserProfile, undefined);
  assert.equal(isolated.HOME, 'temp');
  assert.equal(isolated.USERPROFILE, 'temp');
  assert.equal(isolated.GROK_HOME, join('temp', '.grok'));
  assert.equal(isolated.GROK_AUTH_PATH, join('real', '.grok', 'auth.json'));
});

test('a custom GROK_HOME decides where the sign-in is read', () => {
  const isolated = buildIsolatedGrokEnv(env({ HOME: 'real', GROK_HOME: 'custom' }), 'temp');
  assert.equal(isolated.GROK_AUTH_PATH, join('custom', 'auth.json'));
  assert.equal(isolated.GROK_HOME, join('temp', '.grok'));
  assert.equal(buildIsolatedGrokEnv(env({}), 'temp').GROK_AUTH_PATH, undefined);
});
