import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createSessionGuards, type SessionUser } from './session-core';

const user: SessionUser = { id: 'u1', email: 'a@b.co', name: 'A' };

class NoUser extends Error {}

function guards(current: SessionUser | null) {
  return createSessionGuards({
    getUser: async () => current,
    noUser: () => {
      throw new NoUser();
    },
  });
}

describe('requireUser', () => {
  it('throws without a user', async () => {
    await assert.rejects(guards(null).requireUser(), NoUser);
  });

  it('returns the local user', async () => {
    assert.deepEqual(await guards(user).requireUser(), user);
  });
});

describe('requireRouteUser', () => {
  it('answers 401 without a user', async () => {
    const result = await guards(null).requireRouteUser();
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.response.status, 401);
  });

  it('returns the user when there is one', async () => {
    const result = await guards(user).requireRouteUser();
    assert.deepEqual(result, { ok: true, user });
  });
});
