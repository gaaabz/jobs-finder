import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { NormalizedJob } from './normalize';
import { buildPostingData } from './persist';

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

test('buildPostingData stores a case-bearing applicationUrl unchanged', () => {
  const job = normalizedJob({
    applicationUrl: 'https://recruitcrm.io/apply/17888881795690072484kVS',
  });

  const data = buildPostingData(job, 'SOMEWHERE', 'job-1', 'query-1', true);

  // Not normalizeUrl(job.applicationUrl) — that would lowercase the case-sensitive slug,
  // which is also what the dashboard renders as the "Open the posting" href.
  assert.equal(data.applicationUrl, 'https://recruitcrm.io/apply/17888881795690072484kVS');
});

test('buildPostingData passes a null applicationUrl through unchanged', () => {
  const job = normalizedJob({ applicationUrl: null });

  const data = buildPostingData(job, 'SOMEWHERE', 'job-1', 'query-1', true);

  assert.equal(data.applicationUrl, null);
});
