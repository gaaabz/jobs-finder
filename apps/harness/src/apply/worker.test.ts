import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApplyStore, AttemptRow } from './store';
import { runApplyWorker } from './worker';

test('applications run at the same time, and never twice for the same job', async () => {
  const stop = new AbortController();
  const queue = ['a', 'b', 'a'];
  const alive: string[] = [];
  const closed: string[] = [];
  let release: () => void = () => undefined;
  const store = {
    recover: async () => undefined,
    queueAutomatic: async () => undefined,
    status: async () => 'CANCELLED',
    claim: async (except: readonly string[]) => {
      const index = queue.findIndex((id) => !except.includes(id));
      if (index < 0) return null;
      return { id: queue.splice(index, 1)[0] } as AttemptRow;
    },
  } as unknown as ApplyStore;
  const browsers = (id: string) => async () => {
    closed.push(id);
    return null as never;
  };
  const done = runApplyWorker(stop.signal, store, browsers, async ({ id }) => {
    alive.push(id);
    if (alive.length === 1) await new Promise<void>((resolve) => (release = resolve));
    if (alive.length === 3) stop.abort();
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual([alive, closed, queue], [['a', 'b'], ['b'], ['a']]);
  release();
  await done;
  assert.deepEqual(alive, ['a', 'b', 'a']);
});
