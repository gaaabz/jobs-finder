import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGate } from './gate';

/** A virtual clock: sleeping advances time instantly, so spacing is asserted without waiting. */
function virtualClock() {
  let time = 0;
  return {
    now: () => time,
    advance: (ms: number) => {
      time += ms;
    },
    sleep: async (ms: number) => {
      time += ms;
    },
  };
}

test('concurrent callers never overlap and keep the delay between end and next start', async () => {
  const clock = virtualClock();
  const gate = createGate({ delayMs: 2000, now: clock.now, sleep: clock.sleep });
  const spans: Array<{ start: number; end: number }> = [];
  let active = 0;
  let maxActive = 0;

  const call = () =>
    gate.run(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      const start = clock.now();
      await new Promise((resolve) => setImmediate(resolve));
      clock.advance(300);
      spans.push({ start, end: clock.now() });
      active -= 1;
    });

  await Promise.all([call(), call(), call()]);

  assert.equal(maxActive, 1);
  assert.equal(spans.length, 3);
  for (let i = 1; i < spans.length; i++) {
    const previous = spans[i - 1];
    const current = spans[i];
    assert.ok(previous && current && current.start - previous.end >= 2000);
  }
});

test('the first call does not wait', async () => {
  const clock = virtualClock();
  const gate = createGate({ delayMs: 2000, now: clock.now, sleep: clock.sleep });
  await gate.run(async () => undefined);
  assert.equal(clock.now(), 0);
});

test('returns the value of fn', async () => {
  const gate = createGate({ delayMs: 0 });
  assert.equal(await gate.run(async () => 42), 42);
});

test('a throwing call releases the gate and keeps spacing for the next one', async () => {
  const clock = virtualClock();
  const gate = createGate({ delayMs: 2000, now: clock.now, sleep: clock.sleep });

  const failing = gate.run(async () => {
    clock.advance(100);
    throw new Error('429');
  });
  const next = gate.run(async () => clock.now());

  await assert.rejects(failing, /429/);
  assert.equal(await next, 100 + 2000);
});

test('a wait aborted before its turn rejects without running fn', async () => {
  const clock = virtualClock();
  const gate = createGate({ delayMs: 2000, now: clock.now, sleep: clock.sleep });
  const controller = new AbortController();
  let ran = false;

  const first = gate.run(async () => {
    await new Promise((resolve) => setImmediate(resolve));
  });
  const waiting = gate.run(async () => {
    ran = true;
  }, controller.signal);
  const rejected = assert.rejects(waiting, /aborted/);
  controller.abort();

  await first;
  await rejected;
  assert.equal(ran, false);

  // The gate is still usable afterwards.
  assert.equal(await gate.run(async () => 'ok'), 'ok');
});

test('an already aborted signal rejects without running fn', async () => {
  const gate = createGate({ delayMs: 0 });
  const controller = new AbortController();
  controller.abort();
  let ran = false;
  await assert.rejects(
    gate.run(async () => {
      ran = true;
    }, controller.signal),
    /aborted/,
  );
  assert.equal(ran, false);
});

test('a queued waiter that aborts rejects at once and later callers still wait for the holder', async () => {
  const clock = virtualClock();
  const gate = createGate({ delayMs: 2000, now: clock.now, sleep: clock.sleep });
  const controller = new AbortController();
  let finishHolder: () => void = () => undefined;
  let holderEnd = -1;
  let ran = false;

  const holder = gate.run(
    () =>
      new Promise<void>((resolve) => {
        finishHolder = () => {
          clock.advance(100);
          holderEnd = clock.now();
          resolve();
        };
      }),
  );
  const waiter = gate.run(async () => {
    ran = true;
  }, controller.signal);
  const third = gate.run(async () => clock.now());

  controller.abort();
  await assert.rejects(waiter, /aborted/);
  assert.equal(holderEnd, -1, 'rejected while the holder was still in flight');

  finishHolder();
  await holder;
  assert.equal(await third, holderEnd + 2000);
  assert.equal(ran, false);
});
