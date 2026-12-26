import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import * as real from '@jobs-finder/database';
import { fakeTable } from '../test-fake-table';

process.env.HARNESS_MAX_LIVENESS_CHECKS_PER_RUN = '2';
process.env.HARNESS_REQUEST_DELAY_MS = '0';

const job = (id: string, source: string, minute: number | null) => ({
  id,
  closedAt: null,
  livenessCheckedAt: minute === null ? null : new Date(Date.UTC(2026, 11, 25, 10, minute)),
  userJobs: [{ status: 'PASSED', dismissedAt: null, deletedAt: null }],
  postings: [{ source, externalJobId: id, isPrimary: true }],
});

const jobs = fakeTable([]);
const checked: string[] = [];

mock.module('@jobs-finder/database', { namedExports: { ...real, prisma: { job: jobs } } });
mock.module('../sources/registry', {
  namedExports: {
    SOURCES: [
      { name: 'ATS' },
      {
        name: 'LINKEDIN',
        checkLiveness: async (id: string) => {
          checked.push(id);
          return id === 'gone' ? 'closed' : 'unknown';
        },
      },
    ],
  },
});

const { sweepLiveness } = await import('./liveness');

test('jobs that cannot be checked never take the place of the ones that can', async () => {
  jobs.rows.push(
    ...['x1', 'x2', 'x3'].map((id) => job(id, 'ATS', null)),
    job('blocked1', 'LINKEDIN', 1),
    job('blocked2', 'LINKEDIN', 2),
    job('gone', 'LINKEDIN', 3),
  );

  await sweepLiveness();
  assert.deepEqual(checked, ['blocked1', 'blocked2']);

  await sweepLiveness();
  assert.equal(checked[2], 'gone', 'an answer nobody could read does not hold its place');
  assert.notEqual(jobs.rows.find((row) => row.id === 'gone')?.closedAt, null);
});
