import assert from 'node:assert/strict';
import { it } from 'node:test';
import { describeSearch } from './describe';

const saved = {
  keywords: 'React developer',
  locationKey: 'geo:91000011',
  postedWithinSeconds: 604_800,
  sourcingUnit: 'any' as const,
};

it('says what a saved search looks for', () => {
  assert.equal(describeSearch('LINKEDIN', saved), 'React developer · Latin America · Last 7 days');
});

it('leaves out what does not narrow the search', () => {
  assert.equal(
    describeSearch('HOWDY', {
      ...saved,
      keywords: '',
      locationKey: 'any',
      postedWithinSeconds: null,
    }),
    'Every job',
  );
  assert.equal(
    describeSearch('SOMEWHERE', {
      ...saved,
      locationKey: 'LATAM',
      postedWithinSeconds: null,
      sourcingUnit: 'exclude',
    }),
    'React developer · LATAM · Sourcing unit: exclude',
  );
});
