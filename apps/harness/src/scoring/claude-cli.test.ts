import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CandidateProfile } from '@jobs-finder/database';
import { buildClaudeArgs } from '../lib/claude-cli';
import { correlateResults, promptForJob, validateResult } from './claude-cli';
import type { KeyedJob } from './prompt';
import { RESPONSE_SCHEMA, SCORING_SYSTEM_PROMPT } from './prompt';
import type { ScorableJob } from './types';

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

test('promptForJob fences exactly one job, keyed by its id', () => {
  const profile = {
    name: 'Ada',
    summary: null,
    yearsExperience: 5,
    preferredRoles: ['Frontend Engineer'],
    preferredLocations: [],
    workModes: [],
    languages: [],
    salaryMin: null,
    salaryCurrency: null,
  } as unknown as CandidateProfile;

  const prompt = promptForJob(job('job-7'), profile);

  assert.equal(prompt.match(/<<<JOB key=/g)?.length, 1);
  assert.equal(prompt.match(/^<<<END JOB>>>$/gm)?.length, 1);
  assert.match(prompt, /<<<JOB key="job-7">>>/);
});

test('validateResult accepts a well-formed PASS result', () => {
  const result = validateResult(
    { key: 'a', score: 85, decision: 'PASS', reason: 'good fit', reasonCategory: null },
    new Set(['a']),
  );
  assert.deepEqual(result, {
    key: 'a',
    score: 85,
    decision: 'PASS',
    reason: 'good fit',
    reasonCategory: null,
    breakdown: null,
    matchingSkills: [],
    missingSkills: [],
    summary: null,
  });
});

test('validateResult parses breakdown, skills and summary', () => {
  const result = validateResult(
    {
      key: 'a',
      score: 85,
      decision: 'PASS',
      reason: 'good fit',
      reasonCategory: null,
      breakdown: { skills: 90, experience: 70, remote: null, salary: 40 },
      matchingSkills: [' React ', 'React', 'TypeScript'],
      missingSkills: ['Go'],
      summary: ' Strong frontend match. ',
    },
    new Set(['a']),
  );
  assert.deepEqual(result?.breakdown, { skills: 90, experience: 70, remote: null, salary: 40 });
  assert.deepEqual(result?.matchingSkills, ['React', 'TypeScript']);
  assert.deepEqual(result?.missingSkills, ['Go']);
  assert.equal(result?.summary, 'Strong frontend match.');
});

test('validateResult degrades bad breakdown data without dropping the verdict', () => {
  const result = validateResult(
    {
      key: 'a',
      score: 85,
      decision: 'PASS',
      reason: 'good fit',
      reasonCategory: null,
      breakdown: { skills: 150, experience: 55.5, remote: '80', salary: 60 },
      matchingSkills: 'React',
      missingSkills: [1, null, 'Go'],
      summary: '   ',
    },
    new Set(['a']),
  );
  assert.equal(result?.score, 85);
  assert.deepEqual(result?.breakdown, { skills: null, experience: null, remote: null, salary: 60 });
  assert.deepEqual(result?.matchingSkills, []);
  assert.deepEqual(result?.missingSkills, ['Go']);
  assert.equal(result?.summary, null);
});

test('validateResult treats an all-invalid breakdown as no breakdown', () => {
  const result = validateResult(
    {
      key: 'a',
      score: 10,
      decision: 'REJECT',
      reason: 'x',
      reasonCategory: 'OTHER',
      breakdown: { skills: -1, experience: 101, remote: 'x', salary: undefined },
    },
    new Set(['a']),
  );
  assert.equal(result?.breakdown, null);
});

test('validateResult rejects a score outside 0-100 or non-integer', () => {
  const validKeys = new Set(['a']);
  const base = { key: 'a', decision: 'PASS', reason: 'x', reasonCategory: null };
  assert.equal(validateResult({ ...base, score: 101 }, validKeys), null);
  assert.equal(validateResult({ ...base, score: -1 }, validKeys), null);
  assert.equal(validateResult({ ...base, score: 50.5 }, validKeys), null);
});

test('validateResult rejects an invalid decision value', () => {
  const validKeys = new Set(['a']);
  assert.equal(
    validateResult(
      { key: 'a', score: 50, decision: 'MAYBE', reason: 'x', reasonCategory: null },
      validKeys,
    ),
    null,
  );
});

test('validateResult rejects a key outside the current batch', () => {
  const validKeys = new Set(['a']);
  assert.equal(
    validateResult(
      { key: 'b', score: 50, decision: 'PASS', reason: 'x', reasonCategory: null },
      validKeys,
    ),
    null,
  );
});

test('validateResult rejects malformed (non-object) input instead of throwing', () => {
  const validKeys = new Set(['a']);
  assert.equal(validateResult('not-an-object', validKeys), null);
  assert.equal(validateResult(null, validKeys), null);
  assert.equal(validateResult(undefined, validKeys), null);
  assert.equal(validateResult(42, validKeys), null);
});

test('validateResult takes the summary when the reason is blank and drops a result with neither', () => {
  const base = { key: 'a', score: 74, decision: 'PASS', reason: ' ', reasonCategory: null };
  assert.equal(validateResult({ ...base, summary: 'Fits.' }, new Set(['a']))?.reason, 'Fits.');
  assert.equal(validateResult(base, new Set(['a'])), null);
});

test('validateResult defaults a REJECT missing reasonCategory to OTHER', () => {
  const result = validateResult(
    { key: 'a', score: 20, decision: 'REJECT', reason: 'no match', reasonCategory: undefined },
    new Set(['a']),
  );
  assert.equal(result?.reasonCategory, 'OTHER');
});

test('validateResult rejects an unknown reasonCategory value', () => {
  const result = validateResult(
    { key: 'a', score: 20, decision: 'REJECT', reason: 'no match', reasonCategory: 'NOT_REAL' },
    new Set(['a']),
  );
  assert.equal(result, null);
});

test('correlateResults matches by key, not by array order, and drops unknown keys', () => {
  const batch: KeyedJob[] = [
    { key: 'job-1', job: job('job-1') },
    { key: 'job-2', job: job('job-2') },
  ];

  // Deliberately out of order, with an extra result for a key outside this batch mixed in.
  const raw = [
    {
      key: 'job-2',
      score: 30,
      decision: 'REJECT',
      reason: 'bad fit',
      reasonCategory: 'ROLE_MISMATCH',
    },
    { key: 'unknown-job', score: 90, decision: 'PASS', reason: 'x', reasonCategory: null },
    { key: 'job-1', score: 90, decision: 'PASS', reason: 'great fit', reasonCategory: null },
  ];

  const results = correlateResults(raw, batch);
  const byJobId = new Map(results.map((result) => [result.jobId, result]));

  assert.equal(results.length, 2);
  assert.equal(byJobId.get('job-1')?.score, 90);
  assert.equal(byJobId.get('job-2')?.score, 30);
});

test('correlateResults silently discards a single malformed entry without failing the batch', () => {
  const batch: KeyedJob[] = [{ key: 'job-1', job: job('job-1') }];
  const raw = [{ key: 'job-1', score: 'not-a-number', decision: 'PASS', reason: 'x' }];
  assert.deepEqual(correlateResults(raw, batch), []);
});

// Pins the isolation argv contract so a future edit can't silently drop a flag back to the
// old --allowedTools '' behaviour, which only denied tool permission instead of removing
// isolation, user settings, MCP config, and slash commands from what the CLI loads.
test('buildClaudeArgs carries the isolation flags and drops --allowedTools', () => {
  const args = buildClaudeArgs('claude-haiku-4-5-20251001', RESPONSE_SCHEMA, SCORING_SYSTEM_PROMPT);

  assert.ok(args.includes('-p'));
  assert.deepEqual(
    args.slice(args.indexOf('--output-format'), args.indexOf('--output-format') + 2),
    ['--output-format', 'json'],
  );
  assert.ok(args.includes('--json-schema'));

  const pairs: [string, string][] = [
    ['--tools', ''],
    ['--setting-sources', ''],
  ];
  for (const [flag, value] of pairs) {
    const index = args.indexOf(flag);
    assert.notEqual(index, -1, `expected ${flag} in argv`);
    assert.equal(args[index + 1], value);
  }

  assert.ok(args.includes('--strict-mcp-config'));
  assert.ok(args.includes('--disable-slash-commands'));

  const systemPromptIndex = args.indexOf('--system-prompt');
  assert.notEqual(systemPromptIndex, -1);
  assert.equal(args[systemPromptIndex + 1], SCORING_SYSTEM_PROMPT);

  const modelIndex = args.indexOf('--model');
  assert.notEqual(modelIndex, -1);
  assert.equal(args[modelIndex + 1], 'claude-haiku-4-5-20251001');

  assert.ok(!args.includes('--allowedTools'), '--allowedTools must not reappear');
  assert.ok(!args.includes('--bare'), '--bare would silently switch off OAuth billing');
});
