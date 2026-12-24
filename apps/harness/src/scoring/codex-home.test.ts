import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { prepareIsolatedCodexEnv } from './codex-home';

const dir = mkdtempSync(join(tmpdir(), 'jf-codex-home-'));
after(() => rmSync(dir, { recursive: true, force: true }));

function token(secondsLeft: number): string {
  const exp = Math.floor(Date.now() / 1000) + secondsLeft;
  return `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`;
}

function setup(auth: unknown): { real: string; root: string; env: NodeJS.ProcessEnv } {
  const base = mkdtempSync(join(dir, 'case-'));
  const real = join(base, 'real');
  const root = join(base, 'root');
  mkdirSync(real);
  mkdirSync(root);
  if (auth !== null) writeFileSync(join(real, 'auth.json'), JSON.stringify(auth));
  return { real, root, env: { Codex_Home: real, PATH: 'bin' } as unknown as NodeJS.ProcessEnv };
}

const read = (home: string | undefined) =>
  JSON.parse(readFileSync(join(home ?? '', 'auth.json'), 'utf8'));

test('the copied sign-in has no refresh token and a valid session is not renewed', async () => {
  const signedIn = { tokens: { access_token: token(3600), refresh_token: 'secret' } };
  const { real, root, env } = setup(signedIn);
  let renewals = 0;
  const isolated = await prepareIsolatedCodexEnv(env, root, async () => {
    renewals += 1;
  });
  assert.equal(renewals, 0);
  assert.equal(isolated.Codex_Home, undefined);
  assert.equal(isolated.CODEX_HOME, join(root, 'codex-home'));
  assert.equal(read(isolated.CODEX_HOME).tokens.refresh_token, '');
  assert.equal(read(isolated.CODEX_HOME).tokens.access_token, signedIn.tokens.access_token);
  assert.deepEqual(read(real), signedIn);
});

test('a session about to expire is renewed in the real folder before it is copied', async () => {
  const { real, root, env } = setup({
    tokens: { access_token: token(60), refresh_token: 'old' },
  });
  const renewed = { tokens: { access_token: token(3600), refresh_token: 'new' } };
  const isolated = await prepareIsolatedCodexEnv(env, root, async () => {
    writeFileSync(join(real, 'auth.json'), JSON.stringify(renewed));
  });
  assert.equal(read(isolated.CODEX_HOME).tokens.access_token, renewed.tokens.access_token);
  assert.equal(read(isolated.CODEX_HOME).tokens.refresh_token, '');
  assert.equal(read(real).tokens.refresh_token, 'new');
});

test('parallel calls share one renewal, so the refresh token is spent once', async () => {
  const { real, root, env } = setup({ tokens: { access_token: token(-10), refresh_token: 'old' } });
  let renewals = 0;
  const renew = async () => {
    renewals += 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
    writeFileSync(
      join(real, 'auth.json'),
      JSON.stringify({ tokens: { access_token: token(3600), refresh_token: `new-${renewals}` } }),
    );
  };
  const homes = await Promise.all(
    [1, 2, 3].map((id) => {
      const run = join(root, String(id));
      mkdirSync(run);
      return prepareIsolatedCodexEnv(env, run, renew);
    }),
  );
  assert.equal(renewals, 1);
  assert.equal(read(real).tokens.refresh_token, 'new-1');
  for (const home of homes) assert.equal(read(home.CODEX_HOME).tokens.refresh_token, '');
});

test('an API key is copied as it is and a missing sign-in is not an error', async () => {
  const fail = async () => assert.fail('nothing to renew');
  const key = setup({ OPENAI_API_KEY: 'key', tokens: null });
  const withKey = await prepareIsolatedCodexEnv(key.env, key.root, fail);
  assert.deepEqual(read(withKey.CODEX_HOME), { OPENAI_API_KEY: 'key', tokens: null });
  const none = setup(null);
  const without = await prepareIsolatedCodexEnv(none.env, none.root, fail);
  assert.equal(existsSync(join(without.CODEX_HOME ?? '', 'auth.json')), false);
});
