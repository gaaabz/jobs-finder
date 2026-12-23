import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runShutdown } from './shutdown';

test('steps run in order and a failing step does not stop the next ones', async () => {
  const order: string[] = [];
  const report = await runShutdown([
    { name: 'harness', run: async () => void order.push('harness') },
    {
      name: 'server',
      run: async () => {
        order.push('server');
        throw new Error('boom');
      },
    },
    { name: 'database', run: async () => void order.push('database') },
  ]);
  assert.deepEqual(order, ['harness', 'server', 'database']);
  assert.deepEqual(report.completed, ['harness', 'database']);
  assert.deepEqual(report.failed, [{ name: 'server', message: 'boom' }]);
});
