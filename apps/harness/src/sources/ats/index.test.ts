import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { AtsProvider, SearchQuery } from '@jobs-finder/database';
import { normalize } from '../../pipeline/normalize';
import { parseAshby } from './ashby';
import { isOpenToLatam, titleMatchesKeywords } from './eligibility';
import { parseGreenhouse } from './greenhouse';
import { type AtsCompanyStore, AtsSource } from './index';
import { parseLever } from './lever';
import type { AtsBoardRef } from './types';

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');

const board = (provider: AtsProvider, slug: string): AtsBoardRef => ({
  provider,
  slug,
  name: `${slug} inc`,
});

test('greenhouse maps ids, location, date and unescaped description', () => {
  const postings = parseGreenhouse(fixture('greenhouse'), board('GREENHOUSE', 'gitlab'));
  assert.equal(postings.length, 3);

  const first = postings[0];
  assert.ok(first);
  assert.deepEqual(first.locations, ['Remote, Bangalore']);
  assert.ok(first.publishedAt);

  const job = first.build();
  assert.match(job.externalJobId, /^GREENHOUSE:gitlab:\d+$/);
  assert.equal(job.company, 'gitlab inc');
  assert.match(job.sourceUrl, /^https:\/\//);
  assert.equal(job.location, 'Remote, Bangalore');
  assert.match(job.description ?? '', /Departments: /);
  assert.doesNotMatch(job.description ?? '', /&lt;|<\/?(div|p)\b/);
});

test('lever maps remote workplace, locations and plain description', () => {
  const postings = parseLever(fixture('lever'), board('LEVER', 'toptal'));
  const first = postings[0];
  assert.ok(first);
  assert.equal(first.remote, true);
  assert.deepEqual(first.locations, ['Canada, Central America, South America']);
  assert.equal(first.publishedAt instanceof Date, true);

  const job = first.build();
  assert.match(job.externalJobId, /^LEVER:toptal:[0-9a-f-]+$/);
  assert.equal(job.workMode, 'REMOTE');
  assert.equal(job.employmentType, 'FULL_TIME');
  assert.match(job.description ?? '', /^Team: SMB Sales/);
});

test('lever converts a yearly or monthly salaryRange to yearly', () => {
  const entries = JSON.parse(fixture('lever')) as Record<string, unknown>[];
  const withRange = (range: unknown) =>
    parseLever(
      JSON.stringify([{ ...entries[0], salaryRange: range }]),
      board('LEVER', 'toptal'),
    )[0]?.build();

  const yearly = withRange({
    min: 90000,
    max: 120000,
    currency: 'USD',
    interval: 'per-year-salary',
  });
  assert.deepEqual(
    [yearly?.salaryMin, yearly?.salaryMax, yearly?.salaryCurrency],
    [90000, 120000, 'USD'],
  );

  const monthly = withRange({
    min: 5000,
    max: 6000,
    currency: 'EUR',
    interval: 'per-month-salary',
  });
  assert.deepEqual([monthly?.salaryMin, monthly?.salaryMax], [60000, 72000]);

  assert.equal(
    withRange({ min: 40, max: 60, currency: 'USD', interval: 'per-hour-wage' })?.salaryMin,
    undefined,
  );
});

test('ashby maps locations, remote flag and the yearly salary component', () => {
  const postings = parseAshby(fixture('ashby'), board('ASHBY', 'ramp'));
  const first = postings[0];
  assert.ok(first);
  assert.equal(first.title, 'Security Engineer, Cloud');
  assert.equal(first.remote, false);
  assert.ok(first.locations.length >= 1);

  const job = first.build();
  assert.match(job.externalJobId, /^ASHBY:ramp:[0-9a-f-]+$/);
  assert.equal(job.salaryCurrency, 'USD');
  assert.ok((job.salaryMin ?? 0) > 1000 && (job.salaryMax ?? 0) >= (job.salaryMin ?? 0));
  assert.equal(job.employmentType, 'FULL_TIME');
  assert.ok(job.description);
});

test('normalize keeps the structured ATS salary', () => {
  const job = parseAshby(fixture('ashby'), board('ASHBY', 'ramp'))[0]?.build();
  assert.ok(job);
  const normalized = normalize(job);
  assert.equal(normalized.salaryMin, job.salaryMin);
});

test('a malformed board body throws', () => {
  assert.throws(() => parseGreenhouse('{}', board('GREENHOUSE', 'x')));
  assert.throws(() => parseLever('{}', board('LEVER', 'x')));
  assert.throws(() => parseAshby('nope', board('ASHBY', 'x')));
});

const ELIGIBILITY: Array<[locations: string[], remote: boolean | undefined, expected: boolean]> = [
  [['Remote'], undefined, true],
  [['Remote - Worldwide'], undefined, true],
  [['Anywhere'], undefined, true],
  [['Global'], undefined, true],
  [['Remote - Americas'], undefined, true],
  [['Remote, LATAM'], undefined, true],
  [['Remote - Latin America'], undefined, true],
  [['Remote, Brazil'], undefined, true],
  [['Remoto - México'], undefined, true],
  [['Remote (Colombia)'], undefined, true],
  [['Canada, Central America, South America'], true, true],
  [['Remote - US', 'Remote - Brazil'], undefined, true],
  [['Remote - US'], undefined, false],
  [['Remote, United States'], undefined, false],
  [['Remote, Europe'], undefined, false],
  [['Remote - EMEA'], undefined, false],
  [['Remote - APAC'], undefined, false],
  [['US only'], true, false],
  [['Remote, Canada; Remote, United Kingdom; Remote, United States'], undefined, false],
  [['Remote, Canada'], undefined, false],
  [['Remote, Bangalore'], undefined, true],
  [['Remote, India'], undefined, false],
  [['San Francisco, CA'], undefined, false],
  [['Sao Paulo, Brazil'], undefined, false],
  [['Brazil'], false, false],
  [['Brazil'], true, true],
  [['New York, NY (HQ)', 'Remote (Canada)', 'Remote (US)'], true, false],
  [['New York, NY (HQ)', 'Remote - Brazil'], true, true],
  [['Austin'], true, false],
  [['Seattle, WA', 'Remote'], true, true],
  [[], undefined, false],
  [['Remote please contact us'], undefined, true],
];

for (const [locations, remote, expected] of ELIGIBILITY) {
  test(`isOpenToLatam(${JSON.stringify(locations)}, ${remote}) is ${expected}`, () => {
    assert.equal(isOpenToLatam(locations, remote), expected);
  });
}

test('titleMatchesKeywords matches whole words, case-insensitively, any term', () => {
  assert.equal(titleMatchesKeywords('Senior Software Engineer', 'engineer, developer'), true);
  assert.equal(titleMatchesKeywords('Backend DEVELOPER', 'engineer, developer'), true);
  assert.equal(titleMatchesKeywords('Engineering Manager', 'engineer'), false);
  assert.equal(titleMatchesKeywords('Reengineer Ops', 'engineer'), false);
  assert.equal(titleMatchesKeywords('C++ Developer', 'c++'), true);
  assert.equal(titleMatchesKeywords('Anything', ''), true);
  assert.equal(titleMatchesKeywords('Anything', ' , '), true);
});

interface FakeCompany extends AtsBoardRef {
  id: string;
}

function fakeStore(
  companies: FakeCompany[],
): AtsCompanyStore & { results: Map<string, string | null> } {
  const results = new Map<string, string | null>();
  return {
    results,
    listEnabled: async () => companies,
    recordResult: async (id, error) => {
      results.set(id, error);
    },
  };
}

const company = (provider: AtsProvider, slug: string): FakeCompany => ({
  id: `${provider}-${slug}`,
  ...board(provider, slug),
});

const query = (overrides: Partial<SearchQuery> = {}): SearchQuery =>
  ({
    name: 'ats',
    source: 'ATS',
    keywords: '',
    geoId: null,
    postedWithinSeconds: null,
    ...overrides,
  }) as SearchQuery;

function ghBody(
  entries: Array<{ id: number; title: string; location: string; published?: string }>,
): string {
  return JSON.stringify({
    jobs: entries.map((entry) => ({
      id: entry.id,
      title: entry.title,
      absolute_url: `https://example.com/${entry.id}`,
      location: { name: entry.location },
      first_published: entry.published,
      content: '&lt;p&gt;Hello&lt;/p&gt;',
    })),
  });
}

function fakeGet(routes: Record<string, { status: number; body?: string }>) {
  return async (url: string) => {
    for (const [fragment, response] of Object.entries(routes)) {
      if (url.includes(fragment)) return { status: response.status, body: response.body ?? '' };
    }
    return { status: 404, body: '' };
  };
}

test('search filters by keywords and scope, warns on a missing board and records results', async () => {
  const store = fakeStore([company('GREENHOUSE', 'acme'), company('LEVER', 'ghost')]);
  const source = new AtsSource({
    store,
    delayMs: 0,
    get: fakeGet({
      '/boards/acme/': {
        status: 200,
        body: ghBody([
          { id: 1, title: 'Backend Engineer', location: 'Remote - Worldwide' },
          { id: 2, title: 'Backend Engineer', location: 'Remote - US' },
          { id: 3, title: 'Office Manager', location: 'Remote - Worldwide' },
        ]),
      },
    }),
  });

  const outcome = await source.search(query({ keywords: 'engineer', geoId: 'remote-latam' }));
  assert.deepEqual(
    outcome.jobs.map((job) => job.externalJobId),
    ['GREENHOUSE:acme:1'],
  );
  assert.deepEqual(outcome.warnings, ['lever:ghost board not found']);
  assert.equal(store.results.get('GREENHOUSE-acme'), null);
  assert.equal(store.results.get('LEVER-ghost'), 'board not found');
});

test('search applies recency but never excludes a posting without a date', async () => {
  const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
  const fresh = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const source = new AtsSource({
    store: fakeStore([company('GREENHOUSE', 'acme')]),
    delayMs: 0,
    get: fakeGet({
      '/boards/acme/': {
        status: 200,
        body: ghBody([
          { id: 1, title: 'Old', location: 'Remote', published: old },
          { id: 2, title: 'Fresh', location: 'Remote', published: fresh },
          { id: 3, title: 'Undated', location: 'Remote' },
        ]),
      },
    }),
  });

  const outcome = await source.search(query({ postedWithinSeconds: 30 * 86_400 }));
  assert.deepEqual(outcome.jobs.map((job) => job.externalJobId).sort(), [
    'GREENHOUSE:acme:2',
    'GREENHOUSE:acme:3',
  ]);
});

test('search without a scope keeps every location', async () => {
  const source = new AtsSource({
    store: fakeStore([company('GREENHOUSE', 'acme')]),
    delayMs: 0,
    get: fakeGet({
      '/boards/acme/': {
        status: 200,
        body: ghBody([
          { id: 1, title: 'A', location: 'Berlin' },
          { id: 2, title: 'B', location: 'Remote - US' },
        ]),
      },
    }),
  });
  assert.equal((await source.search(query({ geoId: 'any' }))).jobs.length, 2);
});

test('search caps results at maxJobsPerQuery, newest first, with a warning', async () => {
  const entries = Array.from({ length: 5 }, (_, index) => ({
    id: index + 1,
    title: `Job ${index + 1}`,
    location: 'Remote',
    published: new Date(Date.now() - (5 - index) * 86_400_000).toISOString(),
  }));
  const { config } = await import('../../config');
  const original = config.maxJobsPerQuery;
  (config as { maxJobsPerQuery: number }).maxJobsPerQuery = 2;
  try {
    const source = new AtsSource({
      store: fakeStore([company('GREENHOUSE', 'acme')]),
      delayMs: 0,
      get: fakeGet({ '/boards/acme/': { status: 200, body: ghBody(entries) } }),
    });
    const outcome = await source.search(query());
    assert.deepEqual(
      outcome.jobs.map((job) => job.externalJobId),
      ['GREENHOUSE:acme:5', 'GREENHOUSE:acme:4'],
    );
    assert.match(outcome.warnings.join(), /2-posting cap/);
  } finally {
    (config as { maxJobsPerQuery: number }).maxJobsPerQuery = original;
  }
});

test('search throws when every board fails and returns nothing when none are enabled', async () => {
  const failing = new AtsSource({
    store: fakeStore([company('ASHBY', 'gone')]),
    delayMs: 0,
    get: fakeGet({}),
  });
  await assert.rejects(failing.search(query()), /every ATS board failed/);

  const empty = new AtsSource({ store: fakeStore([]), delayMs: 0, get: fakeGet({}) });
  const outcome = await empty.search(query());
  assert.equal(outcome.jobs.length, 0);
  assert.equal(outcome.warnings.length, 1);
});

test('search reads the boards of the query owner', async () => {
  const seen: (string | null)[] = [];
  const source = new AtsSource({
    store: {
      listEnabled: async (userId) => {
        seen.push(userId);
        return [];
      },
      recordResult: async () => {},
    },
    delayMs: 0,
  });

  await source.search(query({ userId: 'user-a' }));

  assert.deepEqual(seen, ['user-a']);
});
