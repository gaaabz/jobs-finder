import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppUpdate } from '@jobs-finder/database/app-update';
import { updateText } from './app-update';

const base: AppUpdate = { status: 'available', version: '0.2.0', percent: 0, problem: null };

test('every step and problem of an update has its own label', () => {
  const label = (change: Partial<AppUpdate>) => updateText({ ...base, ...change }).label;
  assert.equal(label({}), 'Update to 0.2.0');
  assert.equal(label({ problem: 'download' }), 'Retry download');
  assert.equal(label({ status: 'downloading', percent: 42 }), 'Downloading 42%');
  assert.equal(label({ status: 'ready' }), 'Restart to update');
  assert.equal(label({ status: 'ready', problem: 'sending' }), 'Sending, try again soon');
  assert.equal(label({ status: 'ready', problem: 'install' }), 'Retry update');
  assert.equal(label({ status: 'installing' }), 'Restarting…');
});
