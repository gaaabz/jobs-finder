import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  checkDesktopRequest,
  DESKTOP_ENV,
  DESKTOP_TOKEN_HEADER,
  guardDesktopRequest,
  isDesktopMode,
  readDesktopConfig,
  resolveDesktopUser,
  timingSafeEqualText,
} from './desktop-session-core';

const TOKEN = 'a1'.repeat(32);
const ORIGIN = 'http://127.0.0.1:43211';
const HOST = '127.0.0.1:43211';
const DENIED = { ok: false, status: 403 };
const env = {
  [DESKTOP_ENV.MODE]: '1',
  [DESKTOP_ENV.TOKEN]: TOKEN,
  [DESKTOP_ENV.ORIGIN]: ORIGIN,
};

function parts(overrides: Partial<Parameters<typeof checkDesktopRequest>[0]> = {}) {
  return {
    method: 'GET',
    host: HOST,
    origin: null,
    forwardedHost: null,
    token: TOKEN,
    ...overrides,
  };
}

function headersOf(values: Record<string, string>) {
  const map = new Map(Object.entries(values));
  return { get: (name: string) => map.get(name.toLowerCase()) ?? null };
}

describe('isDesktopMode', () => {
  it('is on only for the exact value 1', () => {
    assert.equal(isDesktopMode({ JOBS_FINDER_DESKTOP: '1' }), true);
    for (const value of [undefined, '', '0', 'true', ' 1', '1 ', 'yes']) {
      assert.equal(isDesktopMode({ JOBS_FINDER_DESKTOP: value }), false);
    }
  });
});

describe('readDesktopConfig', () => {
  it('accepts a 64 hex token and an exact loopback origin', () => {
    assert.deepEqual(readDesktopConfig(env), { token: TOKEN, origin: ORIGIN, host: HOST });
    assert.ok(readDesktopConfig({ ...env, [DESKTOP_ENV.ORIGIN]: 'http://localhost:3000' }));
    assert.ok(readDesktopConfig({ ...env, [DESKTOP_ENV.ORIGIN]: 'http://[::1]:3000' }));
  });

  it('fails closed on a missing or malformed token', () => {
    const bad = [undefined, '', 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), ` ${TOKEN}`];
    for (const token of bad) {
      assert.equal(readDesktopConfig({ ...env, [DESKTOP_ENV.TOKEN]: token }), null);
    }
  });

  it('fails closed on a missing, remote or non exact origin', () => {
    const bad = [
      undefined,
      '',
      'https://127.0.0.1:43211',
      'http://127.0.0.1',
      'http://example.com:3000',
      'http://0.0.0.0:3000',
      'http://127.0.0.1:43211/',
      'http://127.0.0.1:43211/app',
      'http://user:pass@127.0.0.1:43211',
      'http://127.0.0.1.evil.test:3000',
      'not a url',
    ];
    for (const origin of bad) {
      assert.equal(
        readDesktopConfig({ ...env, [DESKTOP_ENV.ORIGIN]: origin }),
        null,
        String(origin),
      );
    }
  });
});

describe('checkDesktopRequest', () => {
  it('accepts the exact host, token and origin', () => {
    assert.deepEqual(checkDesktopRequest(parts(), env), { ok: true });
    assert.deepEqual(checkDesktopRequest(parts({ method: 'POST', origin: ORIGIN }), env), {
      ok: true,
    });
  });

  it('rejects a missing, wrong or truncated token', () => {
    for (const token of [null, '', 'b2'.repeat(32), TOKEN.slice(1), `${TOKEN}0`]) {
      assert.deepEqual(checkDesktopRequest(parts({ token }), env), DENIED);
    }
  });

  it('rejects any other host, including a DNS rebinding name', () => {
    const bad = [null, '', 'localhost:43211', '127.0.0.1:43212', '127.0.0.1', 'evil.test:43211'];
    for (const host of bad) {
      assert.deepEqual(checkDesktopRequest(parts({ host }), env), DENIED);
    }
  });

  it('rejects a foreign forwarded host', () => {
    assert.deepEqual(checkDesktopRequest(parts({ forwardedHost: 'evil.test' }), env), DENIED);
    assert.deepEqual(checkDesktopRequest(parts({ forwardedHost: HOST }), env), { ok: true });
  });

  it('rejects a foreign or null origin', () => {
    const bad = ['null', 'http://evil.test', 'http://localhost:43211', 'https://127.0.0.1:43211'];
    for (const origin of bad) {
      assert.deepEqual(checkDesktopRequest(parts({ origin }), env), DENIED);
    }
  });

  it('requires an origin on unsafe methods', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      assert.deepEqual(checkDesktopRequest(parts({ method }), env), DENIED);
    }
    assert.deepEqual(checkDesktopRequest(parts({ method: 'HEAD' }), env), { ok: true });
  });

  it('rejects everything when the configuration is invalid', () => {
    assert.deepEqual(checkDesktopRequest(parts(), {}), DENIED);
    assert.deepEqual(
      checkDesktopRequest(parts(), { ...env, [DESKTOP_ENV.TOKEN]: 'short' }),
      DENIED,
    );
  });
});

describe('guardDesktopRequest', () => {
  it('returns null for a valid request and a bare 403 otherwise', async () => {
    const valid = {
      method: 'GET',
      headers: headersOf({ host: HOST, [DESKTOP_TOKEN_HEADER]: TOKEN }),
    };
    assert.equal(guardDesktopRequest(valid, env), null);
    const response = guardDesktopRequest(
      { method: 'GET', headers: headersOf({ host: HOST }) },
      env,
    );
    assert.ok(response);
    assert.equal(response.status, 403);
    assert.equal(await response.text(), 'Forbidden');
  });
});

describe('timingSafeEqualText', () => {
  it('compares by content and length', () => {
    assert.equal(timingSafeEqualText('abc', 'abc'), true);
    assert.equal(timingSafeEqualText('abc', 'abd'), false);
    assert.equal(timingSafeEqualText('abc', 'abcd'), false);
    assert.equal(timingSafeEqualText('', ''), true);
  });
});

describe('resolveDesktopUser', () => {
  const record = {
    id: 'local-user',
    email: 'local@jobs-finder.invalid',
    name: 'Local user',
  };
  const valid = headersOf({ host: HOST, [DESKTOP_TOKEN_HEADER]: TOKEN });

  it('resolves the local user for a valid request', async () => {
    const asked: string[] = [];
    const user = await resolveDesktopUser({
      env,
      headers: valid,
      findUser: async (id) => {
        asked.push(id);
        return record;
      },
    });
    assert.deepEqual(user, record);
    assert.deepEqual(asked, ['local-user']);
  });

  it('does not touch the database for an invalid request', async () => {
    let calls = 0;
    const findUser = async () => {
      calls++;
      return record;
    };
    const invalid = [headersOf({ host: HOST }), headersOf({ [DESKTOP_TOKEN_HEADER]: TOKEN })];
    for (const headers of invalid) {
      assert.equal(await resolveDesktopUser({ env, headers, findUser }), null);
    }
    assert.equal(await resolveDesktopUser({ env: {}, headers: valid, findUser }), null);
    assert.equal(calls, 0);
  });

  it('returns null when the local user is missing', async () => {
    assert.equal(
      await resolveDesktopUser({ env, headers: valid, findUser: async () => null }),
      null,
    );
  });
});
