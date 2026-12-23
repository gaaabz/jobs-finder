import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TransactionClient } from '@jobs-finder/database';
import { matchExisting } from './dedupe';
import type { NormalizedJob } from './normalize';

function normalizedJob(overrides: Partial<NormalizedJob> = {}): NormalizedJob {
  return {
    externalJobId: 'ext-1',
    sourceUrl: 'https://somewhere.com/jobs/apply?slug=17888881795690072484kVS',
    applicationUrl: 'https://recruitcrm.io/apply/17888881795690072484kVS',
    title: 'Operations Assistant',
    company: 'Somewhere',
    location: 'Lima, LATAM',
    description: 'Great role',
    workMode: null,
    seniority: null,
    employmentType: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    publishedAt: null,
    closed: false,
    raw: {},
    ...overrides,
  };
}

/**
 * Minimal double for `TransactionClient`: `matchExisting` reaches strategy 2
 * (APPLICATION_URL) only after strategy 1 (EXTERNAL_ID) misses, and returns before
 * strategy 3 when strategy 2 hits — so only `jobPosting.findUnique`/`findFirst` are
 * exercised by the tests below.
 */
function fakeTx(options: {
  byExternalId?: { jobId: string } | null;
  byUrl?: { jobId: string } | null;
  captureFindFirstWhere?: (where: unknown) => void;
}): TransactionClient {
  return {
    jobPosting: {
      findUnique: async () => options.byExternalId ?? null,
      findFirst: async (args: { where: unknown }) => {
        options.captureFindFirstWhere?.(args.where);
        return options.byUrl ?? null;
      },
    },
  } as unknown as TransactionClient;
}

test('matchExisting compares applicationUrl case-insensitively', async () => {
  let capturedWhere: unknown;
  const tx = fakeTx({
    byExternalId: null,
    byUrl: { jobId: 'job-1' },
    captureFindFirstWhere: (where) => {
      capturedWhere = where;
    },
  });

  // Case-bearing slug, exactly as the Somewhere source builds it and now persists it raw.
  const job = normalizedJob({
    applicationUrl: 'https://recruitcrm.io/apply/17888881795690072484kVS',
  });

  const result = await matchExisting(tx, job, 'SOMEWHERE');

  assert.equal(result.strategy, 'APPLICATION_URL');
  assert.equal(result.jobId, 'job-1');
  assert.deepEqual(capturedWhere, {
    applicationUrl: {
      equals: 'https://recruitcrm.io/apply/17888881795690072484kvs',
      mode: 'insensitive',
    },
  });
});

test('matchExisting still matches a stored row that differs only by case', async () => {
  // Simulates an existing LinkedIn-style row stored lowercased (pre-Somewhere convention)
  // matching an incoming case-bearing URL under the new case-insensitive comparison.
  const tx = fakeTx({ byExternalId: null, byUrl: { jobId: 'existing-job' } });

  const job = normalizedJob({
    applicationUrl: 'https://recruitcrm.io/apply/17888881795690072484kVS',
  });

  const result = await matchExisting(tx, job, 'SOMEWHERE');

  assert.equal(result.strategy, 'APPLICATION_URL');
  assert.equal(result.jobId, 'existing-job');
});

function companyTx(
  jobs: {
    id: string;
    title: string;
    location: string | null;
    company: string;
  }[],
): TransactionClient {
  return {
    jobPosting: { findUnique: async () => null, findFirst: async () => null },
    job: { findMany: async () => jobs },
  } as unknown as TransactionClient;
}

test('matchExisting still matches the posting of a burned job so it is never re-created', async () => {
  const result = await matchExisting(
    fakeTx({ byExternalId: { jobId: 'burned-1' } }),
    normalizedJob(),
    'SOMEWHERE',
  );

  assert.equal(result.strategy, 'EXTERNAL_ID');
  assert.equal(result.jobId, 'burned-1');
});

test('matchExisting flags the same role listed in another location', async () => {
  const other = {
    id: 'other-1',
    title: 'Operations Assistant',
    location: 'Cusco',
    company: 'Somewhere',
  };

  const result = await matchExisting(
    companyTx([other]),
    normalizedJob({ applicationUrl: null, location: 'Lima' }),
    'SOMEWHERE',
  );

  assert.equal(result.strategy, 'FUZZY_FLAG');
  assert.equal(result.potentialDuplicateOfId, 'other-1');
});
