import assert from 'node:assert/strict';
import { test } from 'node:test';
import { livenessUpdate, primaryPosting } from './liveness';

test('livenessUpdate sets closedAt and livenessCheckedAt on a closed verdict', () => {
  const now = new Date('2026-09-20T00:00:00Z');
  assert.deepEqual(livenessUpdate('closed', now), { closedAt: now, livenessCheckedAt: now });
});

test('livenessUpdate only refreshes livenessCheckedAt on an open verdict', () => {
  const now = new Date('2026-09-20T00:00:00Z');
  assert.deepEqual(livenessUpdate('open', now), { livenessCheckedAt: now });
});

test('livenessUpdate also dates an unknown verdict, so it does not hold its place forever', () => {
  const now = new Date('2026-09-20T00:00:00Z');
  assert.deepEqual(livenessUpdate('unknown', now), { livenessCheckedAt: now });
});

test('primaryPosting prefers the posting marked isPrimary', () => {
  const postings = [
    { source: 'LINKEDIN' as const, externalJobId: 'a', isPrimary: false },
    { source: 'LINKEDIN' as const, externalJobId: 'b', isPrimary: true },
  ];
  assert.equal(primaryPosting(postings)?.externalJobId, 'b');
});

test('primaryPosting falls back to the first posting when none is marked primary', () => {
  const postings = [
    { source: 'LINKEDIN' as const, externalJobId: 'a', isPrimary: false },
    { source: 'LINKEDIN' as const, externalJobId: 'b', isPrimary: false },
  ];
  assert.equal(primaryPosting(postings)?.externalJobId, 'a');
});

test('primaryPosting returns undefined for a job with no postings', () => {
  assert.equal(primaryPosting([]), undefined);
});
