import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyPrefilter, isPassingVerdict } from './score';

test('applyPrefilter rejects a job whose title matches an excluded role', () => {
  const jobs = [
    { id: '1', title: 'Senior Backend Engineer' },
    { id: '2', title: 'QA Manual Tester' },
  ];
  const { kept, rejected } = applyPrefilter(jobs, {
    excludedRoles: ['QA'],
    excludedTechnologies: [],
  });

  assert.deepEqual(
    kept.map((job) => job.id),
    ['1'],
  );
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0]?.jobId, '2');
  assert.match(rejected[0]?.reason ?? '', /excluded role/);
});

test('applyPrefilter rejects a job whose title matches an excluded technology', () => {
  const jobs = [
    { id: '1', title: 'React Developer' },
    { id: '2', title: 'Senior PHP Developer' },
  ];
  const { kept, rejected } = applyPrefilter(jobs, {
    excludedRoles: [],
    excludedTechnologies: ['PHP'],
  });

  assert.deepEqual(
    kept.map((job) => job.id),
    ['1'],
  );
  assert.equal(rejected[0]?.jobId, '2');
  assert.match(rejected[0]?.reason ?? '', /excluded technology/);
});

test('applyPrefilter matches case-insensitively', () => {
  const jobs = [{ id: '1', title: 'senior php developer' }];
  const { rejected } = applyPrefilter(jobs, { excludedRoles: [], excludedTechnologies: ['PHP'] });
  assert.equal(rejected.length, 1);
});

test('applyPrefilter ignores blank excluded entries instead of matching every title', () => {
  const jobs = [{ id: '1', title: 'Frontend Engineer' }];
  const { kept, rejected } = applyPrefilter(jobs, {
    excludedRoles: ['', '  '],
    excludedTechnologies: [''],
  });
  assert.deepEqual(
    kept.map((job) => job.id),
    ['1'],
  );
  assert.equal(rejected.length, 0);
});

test('applyPrefilter keeps jobs that match nothing in either list', () => {
  const jobs = [{ id: '1', title: 'Frontend Engineer' }];
  const { kept, rejected } = applyPrefilter(jobs, {
    excludedRoles: ['backend'],
    excludedTechnologies: ['php'],
  });
  assert.deepEqual(
    kept.map((job) => job.id),
    ['1'],
  );
  assert.equal(rejected.length, 0);
});

test('applyPrefilter does not treat a substring as a match', () => {
  // The bug this pins: excluding "Java" once discarded every "JavaScript Developer",
  // because "javascript" contains "java". The prefilter runs before the LLM, so those
  // postings disappeared into PREFILTER rows with nothing to suggest the exclusion had
  // misfired.
  const jobs = [
    { id: '1', title: 'JavaScript Developer' },
    { id: '2', title: 'Senior Java Engineer' },
  ];
  const { kept, rejected } = applyPrefilter(jobs, {
    excludedRoles: [],
    excludedTechnologies: ['Java'],
  });

  assert.deepEqual(
    kept.map((job) => job.id),
    ['1'],
  );
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0]?.jobId, '2');
});

test('applyPrefilter matches terms ending in punctuation', () => {
  // "node.js" and "c++" end in characters that are not word characters, which is exactly
  // where a \b-based boundary silently stops matching.
  const jobs = [
    { id: '1', title: 'Node.js Engineer' },
    { id: '2', title: 'C++ Systems Developer' },
    { id: '3', title: 'React Developer' },
  ];
  const { kept } = applyPrefilter(jobs, {
    excludedRoles: [],
    excludedTechnologies: ['Node.js', 'C++'],
  });

  assert.deepEqual(
    kept.map((job) => job.id),
    ['3'],
  );
});

test('applyPrefilter does not let a dot in an excluded term match any character', () => {
  // An unescaped "." in the pattern would make "node.js" match "nodexjs".
  const jobs = [{ id: '1', title: 'NodeXjs Developer' }];
  const { kept } = applyPrefilter(jobs, {
    excludedRoles: [],
    excludedTechnologies: ['Node.js'],
  });

  assert.equal(kept.length, 1);
});

test('applyPrefilter rejects a known work mode the profile does not accept', () => {
  const jobs = [
    { id: '1', title: 'Frontend Engineer', workMode: 'HYBRID' as const },
    { id: '2', title: 'Backend Engineer', workMode: 'ONSITE' as const },
  ];
  const { kept, rejected } = applyPrefilter(jobs, {
    excludedRoles: [],
    excludedTechnologies: [],
    workModes: ['REMOTE'],
  });

  assert.deepEqual(kept, []);
  assert.equal(rejected.length, 2);
  assert.equal(rejected[0]?.jobId, '1');
  assert.equal(rejected[0]?.reasonCategory, 'WORK_MODE_MISMATCH');
  assert.equal(
    rejected[0]?.reason,
    "Work mode HYBRID is not in the profile's work modes (REMOTE).",
  );
  assert.equal(rejected[1]?.jobId, '2');
  assert.equal(rejected[1]?.reasonCategory, 'WORK_MODE_MISMATCH');
});

test('applyPrefilter keeps a job whose known work mode is in the profile', () => {
  const jobs = [{ id: '1', title: 'Frontend Engineer', workMode: 'REMOTE' as const }];
  const { kept, rejected } = applyPrefilter(jobs, {
    excludedRoles: [],
    excludedTechnologies: [],
    workModes: ['REMOTE'],
  });

  assert.deepEqual(
    kept.map((job) => job.id),
    ['1'],
  );
  assert.equal(rejected.length, 0);
});

test('applyPrefilter never rejects a NULL work mode, whatever the profile asks for', () => {
  const jobs = [{ id: '1', title: 'Frontend Engineer', workMode: null }];
  const { kept, rejected } = applyPrefilter(jobs, {
    excludedRoles: [],
    excludedTechnologies: [],
    workModes: ['REMOTE'],
  });

  assert.deepEqual(
    kept.map((job) => job.id),
    ['1'],
  );
  assert.equal(rejected.length, 0);
});

test('applyPrefilter does not reject on work mode when the profile has no preference', () => {
  const jobs = [{ id: '1', title: 'Frontend Engineer', workMode: 'HYBRID' as const }];
  const { kept, rejected } = applyPrefilter(jobs, {
    excludedRoles: [],
    excludedTechnologies: [],
    workModes: [],
  });

  assert.deepEqual(
    kept.map((job) => job.id),
    ['1'],
  );
  assert.equal(rejected.length, 0);
});

test('applyPrefilter matches a multi-word excluded role', () => {
  const jobs = [
    { id: '1', title: 'Engineering Team Lead' },
    { id: '2', title: 'Frontend Engineer' },
  ];
  const { kept, rejected } = applyPrefilter(jobs, {
    excludedRoles: ['team lead'],
    excludedTechnologies: [],
  });

  assert.deepEqual(
    kept.map((job) => job.id),
    ['2'],
  );
  assert.equal(rejected[0]?.jobId, '1');
});

test('applyPrefilter rejects a job whose company matches an excluded company', () => {
  const jobs = [
    { id: '1', title: 'Backend Engineer', company: 'Initech' },
    { id: '2', title: 'Backend Engineer', company: 'Acme Corp' },
  ];
  const { kept, rejected } = applyPrefilter(jobs, {
    excludedRoles: [],
    excludedTechnologies: [],
    excludedCompanies: ['Initech'],
  });

  assert.deepEqual(
    kept.map((job) => job.id),
    ['2'],
  );
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0]?.jobId, '1');
  assert.match(rejected[0]?.reason ?? '', /company matches excluded company "Initech"/);
  assert.equal(rejected[0]?.reasonCategory, 'PREFILTER');
});

test('applyPrefilter matches a company case-insensitively', () => {
  const jobs = [{ id: '1', title: 'Backend Engineer', company: 'globex' }];
  const { rejected } = applyPrefilter(jobs, {
    excludedRoles: [],
    excludedTechnologies: [],
    excludedCompanies: ['Globex'],
  });
  assert.equal(rejected.length, 1);
});

test('applyPrefilter matches a short company name as a whole word only', () => {
  const jobs = ['ORBI Staffing Services', 'Orbi', 'Orbital Tech', 'Orbit'].map((company, id) => ({
    id: String(id),
    title: 'Frontend Engineer',
    company,
  }));
  const { kept } = applyPrefilter(jobs, {
    excludedRoles: [],
    excludedTechnologies: [],
    excludedCompanies: ['ORBI'],
  });
  assert.deepEqual(
    kept.map((job) => job.company),
    ['Orbital Tech', 'Orbit'],
  );
});

test('applyPrefilter never rejects on a NULL company, whatever the profile excludes', () => {
  const jobs = [{ id: '1', title: 'Backend Engineer', company: null }];
  const { kept, rejected } = applyPrefilter(jobs, {
    excludedRoles: [],
    excludedTechnologies: [],
    excludedCompanies: ['Initech'],
  });

  assert.deepEqual(
    kept.map((job) => job.id),
    ['1'],
  );
  assert.equal(rejected.length, 0);
});

test('applyPrefilter rejects a job whose location matches an excluded location, including a "Greater ... Area" string', () => {
  const jobs = [
    { id: '1', title: 'Frontend Engineer', location: 'Greater São Paulo Area' },
    { id: '2', title: 'Frontend Engineer', location: 'Greater Buenos Aires' },
  ];
  const { kept, rejected } = applyPrefilter(jobs, {
    excludedRoles: [],
    excludedTechnologies: [],
    excludedLocations: ['Greater São Paulo'],
  });

  assert.deepEqual(
    kept.map((job) => job.id),
    ['2'],
  );
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0]?.jobId, '1');
  assert.match(rejected[0]?.reason ?? '', /location matches excluded location "Greater São Paulo"/);
  assert.equal(rejected[0]?.reasonCategory, 'PREFILTER');
});

test('applyPrefilter location term does not match as a substring of a longer place name', () => {
  // "Brasil" must not match "Brasilia" — the same substring-match bug matchesTerm already
  // guards against for titles (see "does not treat a substring as a match" above).
  const jobs = [
    { id: '1', title: 'Backend Engineer', location: 'Brasilia, Federal District' },
    { id: '2', title: 'Backend Engineer', location: 'São Paulo, Brasil' },
  ];
  const { kept, rejected } = applyPrefilter(jobs, {
    excludedRoles: [],
    excludedTechnologies: [],
    excludedLocations: ['Brasil'],
  });

  assert.deepEqual(
    kept.map((job) => job.id),
    ['1'],
  );
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0]?.jobId, '2');
});

test('applyPrefilter never rejects on a NULL location, whatever the profile excludes', () => {
  const jobs = [{ id: '1', title: 'Backend Engineer', location: null }];
  const { kept, rejected } = applyPrefilter(jobs, {
    excludedRoles: [],
    excludedTechnologies: [],
    excludedLocations: ['Brazil'],
  });

  assert.deepEqual(
    kept.map((job) => job.id),
    ['1'],
  );
  assert.equal(rejected.length, 0);
});

test('isPassingVerdict is false for REJECT even with a score above minimumScore', () => {
  // Pins the guarantee that a HYBRID-leak-style REJECT (decision REJECT, score 75) can
  // never become PASSED just because the score clears the threshold — the bug that leaked
  // that job was the v2 prompt returning PASS at all, not this derivation.
  assert.equal(isPassingVerdict('REJECT', 75, 70), false);
  assert.equal(isPassingVerdict('REJECT', 100, 0), false);
});

test('isPassingVerdict is true only for PASS at or above minimumScore', () => {
  assert.equal(isPassingVerdict('PASS', 70, 70), true);
  assert.equal(isPassingVerdict('PASS', 69, 70), false);
});
