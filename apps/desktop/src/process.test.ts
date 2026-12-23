import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startManaged } from './process';
import { SHUTDOWN_MESSAGE } from './protocol';

const NODE = process.execPath;

test('the child receives only the env it is given', async () => {
  process.env.SECRET_FROM_PARENT = 'x';
  const proc = startManaged({
    name: 'env',
    execPath: NODE,
    args: [
      '-e',
      'console.log(JSON.stringify(Object.keys(process.env).filter((k) => k === "KEEP" || k === "SECRET_FROM_PARENT")))',
    ],
    cwd: process.cwd(),
    env: { KEEP: '1' },
  });
  assert.equal(await proc.exited, 0);
  delete process.env.SECRET_FROM_PARENT;
  assert.deepEqual(JSON.parse(proc.logTail().join('')), ['KEEP']);
});

test('graceful stop sends the shutdown message and the child exits by itself', async () => {
  const script = `process.on('message', (m) => { if (m === ${JSON.stringify(SHUTDOWN_MESSAGE)}) { console.log('bye'); process.exit(7); } }); console.log('ready'); setInterval(() => {}, 1000);`;
  const proc = startManaged({
    name: 'graceful',
    execPath: NODE,
    args: ['-e', script],
    cwd: process.cwd(),
    env: {},
    graceful: true,
  });
  while (!proc.logTail().includes('ready')) await new Promise((r) => setTimeout(r, 25));
  await proc.stop(5_000);
  assert.equal(await proc.exited, 7);
  assert.ok(proc.logTail().includes('bye'));
  assert.equal(proc.isRunning(), false);
});

test('a child that ignores the shutdown message is killed after the grace period', async () => {
  const proc = startManaged({
    name: 'stuck',
    execPath: NODE,
    args: [
      '-e',
      "process.on('message', () => {}); console.log('ready'); setInterval(() => {}, 1000);",
    ],
    cwd: process.cwd(),
    env: {},
    graceful: true,
  });
  while (!proc.logTail().includes('ready')) await new Promise((r) => setTimeout(r, 25));
  const started = Date.now();
  await proc.stop(300);
  assert.equal(proc.isRunning(), false);
  assert.ok(Date.now() - started < 10_000);
});
