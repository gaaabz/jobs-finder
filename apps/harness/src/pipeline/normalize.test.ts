import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RawJob } from '../sources/types';
import { isExcludedCompany } from './excluded-company';
import { normalize } from './normalize';

const raw = (description: string): RawJob => ({
  externalJobId: '1',
  sourceUrl: 'https://example.com/1',
  title: ' Frontend   Engineer ',
  company: 'Acme',
  description,
  raw: {},
});

test('the description keeps its paragraphs and lists but not the extra spaces', () => {
  const { title, description } = normalize(
    raw('  About \t us \r\n\r\n\r\n\r\n- React\n   - Node  '),
  );
  assert.equal(title, 'Frontend Engineer');
  assert.equal(description, 'About us\n\n- React\n- Node');
  assert.equal(normalize(raw(' \n ')).description, null);
});

test('salaries and excluded companies split over two lines are still found', () => {
  const split = normalize(raw('Pay: USD 90,000 -\nUSD 120,000 per year'));
  const flat = normalize(raw('Pay: USD 90,000 - USD 120,000 per year'));
  assert.deepEqual([split.salaryMin, split.salaryMax], [flat.salaryMin, flat.salaryMax]);
  assert.equal(
    isExcludedCompany({ company: 'Confidential', description: 'Join Baires\nDev' }, ['Baires Dev']),
    true,
  );
});
