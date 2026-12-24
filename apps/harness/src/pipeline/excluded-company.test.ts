import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isExcludedCompany } from './excluded-company';

test('an excluded company matches as a whole word, whatever the case', () => {
  const excluded = ['ORBI', ' ', 'BairesDev'];
  const matched = ['ORBI Staffing Services', 'orbi', 'Orbital Tech', 'Orbit', 'bairesdev'].filter(
    (company) => isExcludedCompany({ company }, excluded),
  );
  assert.deepEqual(matched, ['ORBI Staffing Services', 'orbi', 'bairesdev']);
});

test('the description decides only when the posting hides its company', () => {
  const description = 'ORBI is hiring a frontend engineer.';
  for (const company of [null, '', 'Unknown company', 'Confidential', 'Empresa confidencial']) {
    assert.equal(isExcludedCompany({ company, description }, ['ORBI']), true, `${company}`);
    assert.equal(isExcludedCompany({ company }, ['ORBI']), false, `${company}`);
  }
  assert.equal(isExcludedCompany({ company: 'Acme', description }, ['ORBI']), false);
});
