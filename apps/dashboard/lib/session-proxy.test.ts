import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NextRequest } from 'next/server';
import { proxy } from '../proxy';
import { DESKTOP_ENV, DESKTOP_TOKEN_HEADER } from './desktop-session-core';

describe('desktop mode', () => {
  const token = 'c3'.repeat(32);
  const origin = 'http://127.0.0.1:50123';

  function desktopRequest(path: string, headers: Record<string, string>, method = 'GET') {
    return new NextRequest(`${origin}${path}`, {
      method,
      headers: { host: '127.0.0.1:50123', ...headers },
    });
  }

  function withDesktop(run: () => void) {
    process.env[DESKTOP_ENV.MODE] = '1';
    process.env[DESKTOP_ENV.TOKEN] = token;
    process.env[DESKTOP_ENV.ORIGIN] = origin;
    try {
      run();
    } finally {
      for (const key of Object.values(DESKTOP_ENV)) delete process.env[key];
    }
  }

  it('lets a tokened loopback request through', () => {
    withDesktop(() => {
      const response = proxy(desktopRequest('/jobs', { [DESKTOP_TOKEN_HEADER]: token }));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('location'), null);
    });
  });

  it('guards pages, static files and api routes alike', () => {
    withDesktop(() => {
      const paths = [
        '/',
        '/jobs',
        '/_next/static/a.js',
        '/logo.svg',
        '/api/factory/stream',
        '/api/desktop/cv',
      ];
      for (const path of paths) assert.equal(proxy(desktopRequest(path, {})).status, 403, path);
    });
  });

  it('rejects server actions without origin or with a foreign one', () => {
    withDesktop(() => {
      const headers = { [DESKTOP_TOKEN_HEADER]: token };
      assert.equal(proxy(desktopRequest('/jobs', headers, 'POST')).status, 403);
      const foreign = { ...headers, origin: 'http://evil.test' };
      assert.equal(proxy(desktopRequest('/jobs', foreign, 'POST')).status, 403);
      assert.equal(proxy(desktopRequest('/jobs', { ...headers, origin }, 'POST')).status, 200);
    });
  });

  it('fails closed when it is not started by Electron', () => {
    withDesktop(() => {
      delete process.env[DESKTOP_ENV.MODE];
      delete process.env[DESKTOP_ENV.TOKEN];
      assert.equal(proxy(desktopRequest('/jobs', { [DESKTOP_TOKEN_HEADER]: token })).status, 403);
    });
  });
});
