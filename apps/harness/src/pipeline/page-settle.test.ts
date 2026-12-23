import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isPageSettled,
  type PostingState,
  pageSettlerFor,
  type ScoringView,
  waitUntilSettled,
} from './page-settle';

const idle: ScoringView = { isBusy: () => false, isClaiming: () => false, isAccepting: () => true };

function done(userJob: PostingState['userJob']): PostingState {
  return { queueStatus: 'DONE', userJob };
}

const pending = { id: 'uj-1', scorable: true, claimable: true };

test('a page with no postings is settled', () => {
  assert.equal(isPageSettled([], idle, false), true);
});

test('a detail still pending or in progress keeps the page open', () => {
  for (const queueStatus of ['PENDING', 'IN_PROGRESS'] as const) {
    assert.equal(isPageSettled([{ queueStatus, userJob: null }], idle, false), false);
  }
});

test('a detail that failed for good or was filtered is settled', () => {
  for (const queueStatus of ['FAILED', 'FILTERED'] as const) {
    assert.equal(isPageSettled([{ queueStatus, userJob: null }], idle, false), true);
  }
});

test('a DONE posting with no UserJob for the user is settled', () => {
  assert.equal(isPageSettled([done(null)], idle, false), true);
});

test('a scored or otherwise final UserJob is settled', () => {
  const final = { id: 'uj-1', scorable: false, claimable: false };
  assert.equal(isPageSettled([done(final)], idle, false), true);
});

test('a UserJob waiting to be claimed keeps the page open', () => {
  assert.equal(isPageSettled([done(pending)], idle, false), false);
});

test('a UserJob claimed but not yet scoring keeps the page open', () => {
  const view: ScoringView = {
    isBusy: (id) => id === 'uj-1',
    isClaiming: () => false,
    isAccepting: () => true,
  };
  const leased = { id: 'uj-1', scorable: true, claimable: false };
  assert.equal(isPageSettled([done(leased)], view, false), false);
});

test('a call in flight keeps the page open even while scoring is paused', () => {
  const view: ScoringView = {
    isBusy: () => true,
    isClaiming: () => false,
    isAccepting: () => false,
  };
  const leased = { id: 'uj-1', scorable: true, claimable: false };
  assert.equal(isPageSettled([done(leased)], view, true), false);
});

test('a claim in flight keeps the page open until the job is busy, then until it is released', () => {
  const leased = { id: 'uj-1', scorable: true, claimable: false };
  let claiming = true;
  let busy = false;
  const view: ScoringView = {
    isBusy: () => busy,
    isClaiming: () => claiming,
    isAccepting: () => true,
  };

  assert.equal(isPageSettled([done(leased)], view, false), false, 'leased, not yet busy');

  busy = true;
  claiming = false;
  assert.equal(isPageSettled([done(leased)], view, false), false, 'busy');

  busy = false;
  assert.equal(isPageSettled([done(leased)], view, false), true, 'released with a retry date');
});

test('a claim in flight does not hold a page with nothing left to score', () => {
  const view: ScoringView = {
    isBusy: () => false,
    isClaiming: () => true,
    isAccepting: () => true,
  };
  const final = { id: 'uj-1', scorable: false, claimable: false };
  assert.equal(isPageSettled([done(final), done(null)], view, false), true);
});

test('a failed attempt put back with a retry date is settled', () => {
  const retrying = { id: 'uj-1', scorable: true, claimable: false };
  assert.equal(isPageSettled([done(retrying)], idle, false), true);
});

test('scoring paused system-wide settles a claimable UserJob', () => {
  assert.equal(isPageSettled([done(pending)], idle, true), true);
});

test('a worker that is not accepting settles a claimable UserJob', () => {
  const view: ScoringView = {
    isBusy: () => false,
    isClaiming: () => false,
    isAccepting: () => false,
  };
  assert.equal(isPageSettled([done(pending)], view, false), true);
});

test('one unsettled posting is enough to keep the page open', () => {
  const rows: PostingState[] = [done(null), { queueStatus: 'PENDING', userJob: null }, done(null)];
  assert.equal(isPageSettled(rows, idle, false), false);
});

function virtualClock() {
  let time = 0;
  const sleeps: number[] = [];
  return {
    now: () => time,
    sleeps,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      time += ms;
    },
  };
}

test('waitUntilSettled returns at once when the page is already settled', async () => {
  const clock = virtualClock();
  const settled = await waitUntilSettled(async () => true, {
    timeoutMs: 1000,
    pollMs: 100,
    ...clock,
  });
  assert.equal(settled, true);
  assert.deepEqual(clock.sleeps, []);
});

test('waitUntilSettled polls until the page settles', async () => {
  const clock = virtualClock();
  let calls = 0;
  const settled = await waitUntilSettled(async () => ++calls === 3, {
    timeoutMs: 1000,
    pollMs: 100,
    ...clock,
  });
  assert.equal(settled, true);
  assert.deepEqual(clock.sleeps, [100, 100]);
});

test('waitUntilSettled gives up at the timeout and reports it', async () => {
  const clock = virtualClock();
  const settled = await waitUntilSettled(async () => false, {
    timeoutMs: 250,
    pollMs: 100,
    ...clock,
  });
  assert.equal(settled, false);
  assert.deepEqual(clock.sleeps, [100, 100, 50]);
});

test('waitUntilSettled rejects at once when the run is already cancelled', async () => {
  const clock = virtualClock();
  const controller = new AbortController();
  controller.abort();
  let checked = false;
  await assert.rejects(
    waitUntilSettled(
      async () => {
        checked = true;
        return false;
      },
      { timeoutMs: 1000, pollMs: 100, signal: controller.signal, ...clock },
    ),
    /aborted/,
  );
  assert.equal(checked, false);
});

test('waitUntilSettled stops waiting when the run is cancelled mid-wait', async () => {
  const controller = new AbortController();
  const sleep = async (_ms: number, signal?: AbortSignal) => {
    controller.abort();
    if (signal?.aborted) throw new Error('aborted');
  };
  await assert.rejects(
    waitUntilSettled(async () => false, {
      timeoutMs: 1000,
      pollMs: 100,
      now: () => 0,
      sleep,
      signal: controller.signal,
    }),
    /aborted/,
  );
});

test('waitUntilSettled keeps polling when a check throws', async () => {
  const clock = virtualClock();
  let calls = 0;
  const settled = await waitUntilSettled(
    async () => {
      calls += 1;
      if (calls === 1) throw new Error('database unreachable');
      return true;
    },
    { timeoutMs: 1000, pollMs: 100, ...clock },
  );
  assert.equal(settled, true);
  assert.deepEqual(clock.sleeps, [100]);
});

test('waitUntilSettled resolves false at the timeout when every check throws', async () => {
  const clock = virtualClock();
  const settled = await waitUntilSettled(
    async () => {
      throw new Error('database unreachable');
    },
    { timeoutMs: 250, pollMs: 100, ...clock },
  );
  assert.equal(settled, false);
  assert.deepEqual(clock.sleeps, [100, 100, 50]);
});

test('the page settler is wired only where a scoring worker runs', () => {
  assert.equal(pageSettlerFor('user-1', false), undefined);
  assert.equal(typeof pageSettlerFor('user-1', true), 'function');
});
