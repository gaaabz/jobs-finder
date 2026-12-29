import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sameCookie } from './apply-cookies';

test('a saved cookie is written again for the same site only', () => {
  const cookie = {
    name: 'li_at',
    value: 'x',
    path: '/',
    secure: true,
    httpOnly: true,
    session: false,
    expirationDate: 2_000_000_000,
    sameSite: 'no_restriction' as const,
  };
  const shared = sameCookie({ ...cookie, domain: '.a.test', hostOnly: false });
  assert.equal(shared.url, 'https://a.test/');
  assert.equal(shared.domain, '.a.test');
  assert.equal(shared.httpOnly, true);
  assert.equal(shared.expirationDate, cookie.expirationDate);
  assert.equal('domain' in sameCookie({ ...cookie, domain: 'b.test', hostOnly: true }), false);
});
