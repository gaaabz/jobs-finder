import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SearchQuery, SourceName } from '@jobs-finder/database';
import { deriveRunOutcome, type RunOutcomeInput, resolveRunQueries } from './scope';

const ALL_SOURCES: SourceName[] = ['LINKEDIN', 'SOMEWHERE'];

function query(id: string, source: SourceName): SearchQuery {
  return {
    id,
    name: `query-${id}`,
    source,
    keywords: 'engineer',
    geoId: null,
    locationLabel: null,
    postedWithinSeconds: null,
    workModes: [],
    seniorities: [],
    employmentTypes: [],
    extraParams: {},
    enabled: true,
    lastRunAt: null,
    userId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function outcome(overrides: Partial<RunOutcomeInput>): RunOutcomeInput {
  return {
    eligibleCount: 0,
    unmatchedSources: [],
    succeeded: 0,
    failed: 0,
    degraded: 0,
    quotaExhausted: false,
    interrupted: false,
    ...overrides,
  };
}

test('resolveRunQueries with a NULL scope returns every enabled query', () => {
  const queries = [query('1', 'LINKEDIN'), query('2', 'SOMEWHERE')];
  const { eligible } = resolveRunQueries(queries, null, ['LINKEDIN', 'SOMEWHERE'], ALL_SOURCES);
  assert.deepEqual(
    eligible.map((q) => q.id),
    ['1', '2'],
  );
});

test('resolveRunQueries reports sources no registered source implements', () => {
  const queries = [query('1', 'LINKEDIN'), query('2', 'SOMEWHERE')];
  const { unmatchedSources } = resolveRunQueries(queries, null, ['LINKEDIN'], ALL_SOURCES);
  assert.deepEqual(unmatchedSources, ['SOMEWHERE']);
});

test('resolveRunQueries with a source scope returns only that source', () => {
  const queries = [query('1', 'LINKEDIN'), query('2', 'SOMEWHERE')];
  const { eligible, unmatchedSources } = resolveRunQueries(
    queries,
    'LINKEDIN',
    ['LINKEDIN'],
    ALL_SOURCES,
  );
  assert.deepEqual(
    eligible.map((q) => q.id),
    ['1'],
  );
  assert.deepEqual(unmatchedSources, []);
});

test('resolveRunQueries returns nothing when no enabled query matches the scope', () => {
  const { eligible, unmatchedSources } = resolveRunQueries(
    [query('1', 'LINKEDIN')],
    'SOMEWHERE',
    ['LINKEDIN'],
    ALL_SOURCES,
  );
  assert.deepEqual(eligible, []);
  assert.deepEqual(unmatchedSources, []);
});

test('deriveRunOutcome fails loudly, naming the source, when nothing matched a registered source', () => {
  const result = deriveRunOutcome(outcome({ eligibleCount: 1, unmatchedSources: ['SOMEWHERE'] }));
  assert.equal(result.status, 'FAILED');
  assert.match(result.error ?? '', /SOMEWHERE/);
});

test('deriveRunOutcome never returns a FAILED run with a null error', () => {
  const result = deriveRunOutcome(outcome({ eligibleCount: 1, unmatchedSources: [] }));
  assert.equal(result.status, 'FAILED');
  assert.ok(result.error !== null && result.error.length > 0);
});

test('deriveRunOutcome keeps a zero-query run as a scoring-only SUCCESS', () => {
  const result = deriveRunOutcome(outcome({ eligibleCount: 0 }));
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.error, null);
});

test('deriveRunOutcome is FAILED when every matched source failed', () => {
  const result = deriveRunOutcome(outcome({ eligibleCount: 1, succeeded: 0, failed: 1 }));
  assert.equal(result.status, 'FAILED');
  assert.ok(result.error !== null && result.error.length > 0);
});

test('deriveRunOutcome is PARTIAL_SUCCESS when some matched source failed', () => {
  const result = deriveRunOutcome(outcome({ eligibleCount: 2, succeeded: 1, failed: 1 }));
  assert.equal(result.status, 'PARTIAL_SUCCESS');
});

test('deriveRunOutcome is PARTIAL_SUCCESS when a source degraded', () => {
  const result = deriveRunOutcome(outcome({ eligibleCount: 1, succeeded: 1, degraded: 1 }));
  assert.equal(result.status, 'PARTIAL_SUCCESS');
});

test('deriveRunOutcome is PARTIAL_SUCCESS when scoring ran out of quota', () => {
  const result = deriveRunOutcome(outcome({ eligibleCount: 0, quotaExhausted: true }));
  assert.equal(result.status, 'PARTIAL_SUCCESS');
});

test('deriveRunOutcome is SUCCESS for a clean run', () => {
  const result = deriveRunOutcome(outcome({ eligibleCount: 1, succeeded: 1 }));
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.error, null);
});

test('resolveRunQueries drops queries whose source is switched off', () => {
  const queries = [query('1', 'LINKEDIN'), query('2', 'SOMEWHERE')];
  const { eligible, allSourcesDisabled } = resolveRunQueries(queries, null, ALL_SOURCES, [
    'SOMEWHERE',
  ]);
  assert.deepEqual(
    eligible.map((q) => q.id),
    ['2'],
  );
  assert.equal(allSourcesDisabled, false);
});

test('resolveRunQueries flags a run whose scope only reaches switched-off sources', () => {
  const queries = [query('1', 'LINKEDIN'), query('2', 'SOMEWHERE')];
  const { eligible, allSourcesDisabled } = resolveRunQueries(queries, 'LINKEDIN', ALL_SOURCES, [
    'SOMEWHERE',
  ]);
  assert.deepEqual(eligible, []);
  assert.equal(allSourcesDisabled, true);
});

test('resolveRunQueries does not flag a run that simply has no enabled query', () => {
  const { allSourcesDisabled } = resolveRunQueries([], null, ALL_SOURCES, ['LINKEDIN']);
  assert.equal(allSourcesDisabled, false);
});

test('deriveRunOutcome keeps CANCELLED even when sources failed and scoring was interrupted', () => {
  const result = deriveRunOutcome(
    outcome({ eligibleCount: 2, succeeded: 0, failed: 2, interrupted: true, cancelled: true }),
  );
  assert.deepEqual(result, { status: 'CANCELLED', error: null });
});
