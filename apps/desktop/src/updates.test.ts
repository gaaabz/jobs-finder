import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { AppUpdate } from '@jobs-finder/database/app-update';
import { createUpdates, type Updater } from './updates';

function setup(options: { download?: () => Promise<string[]>; sending?: boolean } = {}) {
  const events = new EventEmitter();
  const seen: AppUpdate[] = [];
  const calls = { checks: 0, installs: 0 };
  const updater = Object.assign(events, {
    checkForUpdates: async () => {
      calls.checks += 1;
      events.emit('update-available', { version: '0.2.0' });
      return null;
    },
    downloadUpdate: options.download ?? (async () => []),
  }) as unknown as Updater;
  const sending = { value: options.sending ?? false };
  const updates = createUpdates(updater, {
    publish: (state) => seen.push(state),
    isSending: async () => sending.value,
    install: () => {
      calls.installs += 1;
    },
  });
  return { updates, updater, events, seen, calls, sending };
}

test('downloads only when asked and installs on the second action', async () => {
  const { updates, updater, events, seen, calls } = setup({
    download: async () => {
      events.emit('download-progress', { percent: 42.7 });
      events.emit('download-progress', { percent: 42.9 });
      events.emit('update-available', { version: '0.3.0' });
      return [];
    },
  });
  assert.equal(updater.autoDownload, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  await updates.act();
  assert.equal(updates.read().status, 'none');
  await updates.check();
  assert.deepEqual(updates.read(), {
    status: 'available',
    version: '0.2.0',
    percent: 0,
    problem: null,
  });
  await updates.act();
  assert.deepEqual(
    seen.map((state) => `${state.status} ${state.percent}`),
    ['available 0', 'downloading 0', 'downloading 42', 'ready 42'],
  );
  await updates.check();
  assert.equal(calls.checks, 1);
  assert.equal(calls.installs, 0);
  await updates.act();
  assert.equal(calls.installs, 1);
  await updates.act();
  assert.equal(calls.installs, 1);
});

test('a failed check is reported and a failed download can be retried', async () => {
  let failures = 1;
  const { updates, updater } = setup({
    download: async () => {
      if (failures-- > 0) throw new Error('offline');
      return [];
    },
  });
  const check = updater.checkForUpdates;
  updater.checkForUpdates = async () => {
    throw new Error('offline');
  };
  assert.equal(await updates.check(), false);
  assert.equal(updates.read().status, 'none');
  updater.checkForUpdates = check;
  assert.equal(await updates.check(), true);
  await updates.act();
  assert.equal(updates.read().status, 'available');
  assert.equal(updates.read().problem, 'download');
  await updates.act();
  assert.equal(updates.read().status, 'ready');
  assert.equal(updates.read().problem, null);
});

test('waits while an application is being sent', async () => {
  const { updates, calls, sending } = setup({ sending: true });
  await updates.check();
  await updates.act();
  await updates.act();
  assert.equal(updates.read().status, 'ready');
  assert.equal(updates.read().problem, 'sending');
  assert.equal(calls.installs, 0);
  sending.value = false;
  await updates.act();
  assert.equal(calls.installs, 1);
});
