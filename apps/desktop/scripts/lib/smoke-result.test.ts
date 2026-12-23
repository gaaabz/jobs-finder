import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSmokeReport, SMOKE_PREFIX, type SmokeReport, smokeProblems } from './smoke-result';

const GOOD: SmokeReport = {
  origin: 'http://127.0.0.1:5000',
  url: 'http://127.0.0.1:5000/profile',
  title: 'Jobs',
  bodyLength: 120,
  isolation: 'undefined,undefined,undefined',
  withoutToken: 403,
  wrongToken: 403,
  freshInstall: true,
  appliedMigrations: 23,
  localUser: 'local-user',
  harnessReady: true,
  harnessRunning: true,
  serverRunning: true,
  userData: 'C:\\tmp\\ud',
};

test('parses the last smoke line out of mixed output', () => {
  const output = `noise\n${SMOKE_PREFIX}${JSON.stringify(GOOD)}\nmore\n`;
  assert.deepEqual(parseSmokeReport(output), GOOD);
  assert.equal(parseSmokeReport('nothing here'), null);
  assert.equal(parseSmokeReport(`${SMOKE_PREFIX}{broken`), null);
});

test('a healthy report has no problems and each failure is named', () => {
  assert.deepEqual(smokeProblems(GOOD, 'c:\\TMP\\ud'), []);
  assert.ok(
    smokeProblems({ ...GOOD, withoutToken: 200 }, GOOD.userData).some((p) =>
      p.includes('without token'),
    ),
  );
  assert.ok(
    smokeProblems({ ...GOOD, isolation: 'function,object,object' }, GOOD.userData).length > 0,
  );
  assert.ok(smokeProblems({ ...GOOD, url: 'https://evil.example/' }, GOOD.userData).length > 0);
  assert.ok(smokeProblems(GOOD, 'C:\\elsewhere').some((p) => p.includes('userData')));
});
