import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createBackground } from './background';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'jobs-finder-background-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup(login = false) {
  const file = join(dir, 'background.json');
  const item = { open: login };
  const kept: boolean[] = [];
  const open = () =>
    createBackground({
      file,
      loginItem: {
        read: () => item.open,
        write: (value) => {
          item.open = value;
        },
      },
      onKeepRunning: (keep) => kept.push(keep),
    });
  return { file, item, kept, open };
}

test('closing the window quits until the user asks to keep running, and that is remembered', () => {
  const { kept, open } = setup();
  const first = open();
  assert.deepEqual(first.read(), { keepRunning: false, openAtLogin: false });
  assert.deepEqual(first.set({ keepRunning: true }), { keepRunning: true, openAtLogin: false });
  assert.equal(open().read().keepRunning, true);
  assert.deepEqual(kept, [true, true]);
});

test('starts with the computer only while it keeps running', () => {
  const { item, open } = setup();
  const background = open();
  background.set({ openAtLogin: true });
  assert.equal(item.open, false);
  background.set({ keepRunning: true });
  background.set({ openAtLogin: true });
  assert.equal(item.open, true);
  assert.deepEqual(background.set({ keepRunning: false }), {
    keepRunning: false,
    openAtLogin: false,
  });
});

test('ignores a damaged file and values that are not booleans', () => {
  const { file, kept, open } = setup();
  writeFileSync(file, '{broken');
  const background = open();
  background.set({ keepRunning: 'yes' });
  background.set(null);
  assert.equal(background.read().keepRunning, false);
  assert.deepEqual(kept, []);
});

test('reports that it cannot start with the computer when it is not installed', () => {
  const background = createBackground({
    file: join(dir, 'background.json'),
    loginItem: null,
    onKeepRunning: () => undefined,
  });
  assert.deepEqual(background.set({ keepRunning: true, openAtLogin: true }), {
    keepRunning: true,
    openAtLogin: null,
  });
});
