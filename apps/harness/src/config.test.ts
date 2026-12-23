import assert from 'node:assert/strict';
import { test } from 'node:test';

test('maxLivenessChecksPerRun defaults to 50', async () => {
  const { config } = await import('./config');
  assert.equal(config.maxLivenessChecksPerRun, 50);
});

test('maxLivenessChecksPerRun can be overridden by HARNESS_MAX_LIVENESS_CHECKS_PER_RUN', async () => {
  const original = process.env.HARNESS_MAX_LIVENESS_CHECKS_PER_RUN;
  process.env.HARNESS_MAX_LIVENESS_CHECKS_PER_RUN = '5';

  try {
    const { config } = await import(`./config.ts?test=${Date.now()}`);
    assert.equal(config.maxLivenessChecksPerRun, 5);
  } finally {
    if (original === undefined) delete process.env.HARNESS_MAX_LIVENESS_CHECKS_PER_RUN;
    else process.env.HARNESS_MAX_LIVENESS_CHECKS_PER_RUN = original;
  }
});
