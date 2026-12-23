import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failureText, sourceFailureOutcome } from './source-outcome';

test('a cancelled search stays cancelled whatever it had enqueued', () => {
  assert.deepEqual(sourceFailureOutcome({ cancelled: true, enqueued: 0 }), {
    status: 'CANCELLED',
    result: 'failed',
  });
  assert.deepEqual(sourceFailureOutcome({ cancelled: true, enqueued: 12 }), {
    status: 'CANCELLED',
    result: 'failed',
  });
});

test('a search that failed before enqueuing anything is failed', () => {
  assert.deepEqual(sourceFailureOutcome({ cancelled: false, enqueued: 0 }), {
    status: 'FAILED',
    result: 'failed',
  });
});

test('a search that failed after enqueuing postings is a partial result', () => {
  assert.deepEqual(sourceFailureOutcome({ cancelled: false, enqueued: 1 }), {
    status: 'PARTIAL_SUCCESS',
    result: 'degraded',
  });
});

test('the failure text carries the search warnings after the error', () => {
  assert.equal(
    failureText('Error: 429', ['2 pages did not settle in time; the search moved on']),
    'Error: 429; 2 pages did not settle in time; the search moved on',
  );
  assert.equal(failureText('Error: 429', []), 'Error: 429');
});
