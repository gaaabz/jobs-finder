import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CandidateProfile } from '@jobs-finder/database';
import { FakeScorer } from './fake';
import type { ScorableJob, ScoreResult } from './types';
import { partialResultsOf, QuotaExhaustedError, ScoringInterruptedError } from './types';

function job(id: string): ScorableJob {
  return {
    id,
    title: 'Frontend Engineer',
    company: 'Acme',
    location: null,
    description: null,
    workMode: null,
    seniority: null,
    employmentType: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
  };
}

/** Never actually read by FakeScorer, but scoreBatch's signature requires one. */
function fakeProfile(): CandidateProfile {
  return {
    id: 'profile-1',
    name: 'Test Candidate',
    summary: null,
    yearsExperience: null,
    preferredRoles: [],
    skills: {},
    preferredLocations: [],
    workModes: [],
    languages: [],
    salaryMin: null,
    salaryCurrency: null,
    distilled: null,
    excludedRoles: [],
    excludedTechnologies: [],
    excludedCompanies: [],
    excludedLocations: [],
    isActive: true,
    userId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

test('FakeScorer is deterministic: the same job produces the same verdict every time', async () => {
  const jobs = [job('a'), job('b')];
  const first = await new FakeScorer().scoreBatch(jobs, fakeProfile());
  const second = await new FakeScorer().scoreBatch(jobs, fakeProfile());
  assert.deepEqual(first, second);
});

test('FakeScorer respects fixedScore/fixedDecision overrides', async () => {
  const scorer = new FakeScorer({ fixedScore: 42, fixedDecision: 'REJECT' });
  const [result] = await scorer.scoreBatch([job('a')], fakeProfile());
  assert.equal(result?.score, 42);
  assert.equal(result?.decision, 'REJECT');
  assert.equal(result?.reasonCategory, 'OTHER');
});

test('FakeScorer never assigns a reasonCategory to a PASS', async () => {
  const scorer = new FakeScorer({ fixedScore: 90, fixedDecision: 'PASS' });
  const [result] = await scorer.scoreBatch([job('a')], fakeProfile());
  assert.equal(result?.reasonCategory, null);
});

test('FakeScorer throws QuotaExhaustedError at the configured job number, keeping prior results', async () => {
  const scorer = new FakeScorer({ exhaustQuotaAtJobNumber: 2 });

  await assert.rejects(
    () => scorer.scoreBatch([job('a'), job('b'), job('c')], fakeProfile()),
    (error: unknown) => {
      assert.ok(error instanceof QuotaExhaustedError);
      assert.equal(error.partialResults.length, 1);
      assert.equal(error.partialResults[0]?.jobId, 'a');
      return true;
    },
  );
});

test('a batch interrupted by any failure still carries the verdicts already produced', () => {
  // The regression this pins: only QuotaExhaustedError used to carry partialResults, so a
  // timeout on invocation 3 of 5 discarded invocations 1 and 2 — twenty postings whose
  // subscription quota had already been spent.
  const earlier: ScoreResult[] = [
    { jobId: '1', score: 80, decision: 'PASS', reason: 'ok', reasonCategory: null },
    { jobId: '2', score: 40, decision: 'REJECT', reason: 'no', reasonCategory: 'OTHER' },
  ];
  const error = new ScoringInterruptedError('claude CLI timed out', undefined, earlier);

  assert.deepEqual(partialResultsOf(error), earlier);
});

test('partialResultsOf reads both interruption shapes and nothing else', () => {
  assert.deepEqual(partialResultsOf(new QuotaExhaustedError('limit', undefined, [])), []);
  assert.deepEqual(partialResultsOf(new ScoringInterruptedError('boom', undefined, [])), []);
  // A plain error carries no verdicts, so the run has nothing to bank and must not pretend
  // otherwise — the caller rethrows on null.
  assert.equal(partialResultsOf(new Error('missing token')), null);
  assert.equal(partialResultsOf('not even an error'), null);
});

test('FakeScorer emits an in-range breakdown and skills, null axes when the job states nothing', async () => {
  const [result] = await new FakeScorer().scoreBatch([job('a')], fakeProfile());
  assert.ok(result?.breakdown);
  assert.equal(result.breakdown.remote, null);
  assert.equal(result.breakdown.salary, null);
  for (const axis of [result.breakdown.skills, result.breakdown.experience]) {
    assert.ok(axis !== null && Number.isInteger(axis) && axis >= 0 && axis <= 100);
  }
  assert.ok(result.summary);
  assert.equal((result.matchingSkills?.length ?? 0) + (result.missingSkills?.length ?? 0), 6);

  const [again] = await new FakeScorer().scoreBatch([job('a')], fakeProfile());
  assert.deepEqual(again, result);
});
