import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SearchQuery } from '@jobs-finder/database';
import { normalize } from '../../pipeline/normalize';
import { htmlToText, parseSearchResponse, toRawJob } from './parser';

const NOW_S = Math.floor(Date.now() / 1000);

function item(overrides: Record<string, unknown> = {}, id = 'dev-acme-remote') {
  return {
    id,
    links: { public_url: `https://www.getonbrd.com/jobs/programming/${id}` },
    attributes: {
      title: 'Backend Developer',
      description_headline: '<p>About the role</p>',
      description: '<p>Build <b>APIs</b>.</p>',
      functions_headline: '<p>What you will do</p>',
      functions: '<ul><li>Design</li><li>Ship</li></ul>',
      desirable_headline: '',
      desirable: '',
      benefits_headline: '<p>Benefits</p>',
      benefits: '<p>Remote &amp; flexible</p>',
      projects: '<p>Payments</p>',
      remote_modality: 'fully_remote',
      remote_zone: 'Worldwide',
      countries: [],
      min_salary: 3000,
      max_salary: 4000,
      published_at: NOW_S,
      seniority: { data: { id: 3 } },
      modality: { data: { id: 1 } },
      company: { data: { attributes: { name: 'Acme' } } },
      ...overrides,
    },
  };
}

test('toRawJob maps ids, company, url and publishedAt', () => {
  const job = toRawJob(item());
  assert.ok(job);
  assert.equal(job.externalJobId, 'dev-acme-remote');
  assert.equal(job.sourceUrl, 'https://www.getonbrd.com/jobs/programming/dev-acme-remote');
  assert.equal(job.company, 'Acme');
  assert.equal(job.title, 'Backend Developer');
  assert.equal(job.publishedAt?.getTime(), NOW_S * 1000);
});

test('toRawJob joins non-empty sections in order as text', () => {
  const description = toRawJob(item())?.description;
  assert.equal(
    description,
    [
      'About the role\nBuild APIs.',
      'What you will do\n- Design\n- Ship',
      'Benefits\nRemote & flexible',
      'Payments',
    ].join('\n\n'),
  );
});

test('toRawJob converts monthly USD salary to yearly', () => {
  const job = toRawJob(item());
  assert.equal(job?.salaryMin, 36_000);
  assert.equal(job?.salaryMax, 48_000);
  assert.equal(job?.salaryCurrency, 'USD');
});

test('normalize keeps the structured salary instead of parsing the description', () => {
  const job = toRawJob(item({ description: '<p>Pay: $10 per hour</p>' }));
  assert.ok(job);
  const normalized = normalize(job);
  assert.equal(normalized.salaryMin, 36_000);
  assert.equal(normalized.salaryMax, 48_000);
  assert.equal(normalized.salaryCurrency, 'USD');
});

test('toRawJob leaves salary unset when unstated and mirrors a single bound', () => {
  const none = toRawJob(item({ min_salary: null, max_salary: null }));
  assert.equal(none?.salaryMin, undefined);
  assert.equal(none?.salaryCurrency, undefined);

  const onlyMin = toRawJob(item({ min_salary: 2000, max_salary: null }));
  assert.equal(onlyMin?.salaryMin, 24_000);
  assert.equal(onlyMin?.salaryMax, 24_000);
});

test('toRawJob maps the remote modality to a work mode and location', () => {
  const cases: Array<[Record<string, unknown>, string, string | undefined]> = [
    [{ remote_modality: 'fully_remote' }, 'REMOTE', 'Remote (Worldwide)'],
    [
      { remote_modality: 'fully_remote', remote_zone: '' },
      'REMOTE',
      'Remote (no country restriction)',
    ],
    [
      { remote_modality: 'remote_local', countries: ['Peru', 'Chile'] },
      'REMOTE',
      'Remote (Peru, Chile only)',
    ],
    [{ remote_modality: 'hybrid', countries: ['Chile'], remote_zone: '' }, 'HYBRID', 'Chile'],
    [{ remote_modality: 'no_remote', countries: ['Mexico'], remote_zone: '' }, 'ONSITE', 'Mexico'],
  ];
  for (const [overrides, workMode, location] of cases) {
    const job = toRawJob(item(overrides));
    assert.equal(job?.workMode, workMode);
    assert.equal(job?.location, location);
  }
});

test('toRawJob maps seniority and employment type ids', () => {
  const seniorities = [1, 2, 3, 4, 5].map(
    (id) => toRawJob(item({ seniority: { data: { id } } }))?.seniority,
  );
  assert.deepEqual(seniorities, [
    'ENTRY_LEVEL',
    'ENTRY_LEVEL',
    'ASSOCIATE',
    'MID_SENIOR',
    'MID_SENIOR',
  ]);

  const types = [1, 2, 3, 4].map(
    (id) => toRawJob(item({ modality: { data: { id } } }))?.employmentType,
  );
  assert.deepEqual(types, ['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERNSHIP']);
});

test('toRawJob drops rows without an id and tolerates missing optional fields', () => {
  assert.equal(toRawJob({ attributes: {} }), null);
  assert.equal(toRawJob(null as unknown as Record<string, unknown>), null);

  const bare = toRawJob({ id: 'bare', attributes: { title: 'Bare' } });
  assert.ok(bare);
  assert.equal(bare.company, 'Unknown company');
  assert.equal(bare.workMode, undefined);
  assert.equal(bare.description, undefined);
});

test('htmlToText keeps paragraph and line breaks and decodes entities', () => {
  assert.equal(htmlToText('<p>A &amp; B</p><p>C<br>D</p>'), 'A & B\nC\nD');
});

test('parseSearchResponse reads data and meta and rejects a bad envelope', () => {
  const page = parseSearchResponse(
    JSON.stringify({ data: [item()], meta: { page: 2, total_pages: 5 } }),
  );
  assert.equal(page.jobs.length, 1);
  assert.equal(page.page, 2);
  assert.equal(page.totalPages, 5);
  assert.throws(() => parseSearchResponse('nope'));
  assert.throws(() => parseSearchResponse(JSON.stringify({ meta: {} })));
});

// --- GetOnBoardSource (HTTP + pagination) ----------------------------------------------------

function fakeQuery(overrides: Partial<SearchQuery> = {}): SearchQuery {
  return {
    id: 'query-1',
    name: 'Test query',
    source: 'GETONBOARD',
    keywords: 'developer',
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
    ...overrides,
  };
}

// config.ts reads env once at import, so the source is imported dynamically after setting it.
async function importSource() {
  process.env.HARNESS_MAX_JOBS_PER_QUERY = '3';
  process.env.HARNESS_REQUEST_DELAY_MS = '0';
  return (await import('./index')).GetOnBoardSource;
}

function pageBody(jobs: unknown[], page: number, totalPages: number): string {
  return JSON.stringify({ data: jobs, meta: { page, per_page: 100, total_pages: totalPages } });
}

async function withFetch<T>(
  respond: (url: URL) => string,
  run: (urls: URL[]) => Promise<T>,
): Promise<T> {
  const urls: URL[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(String(input));
    urls.push(url);
    return new Response(respond(url), { status: 200 });
  }) as typeof fetch;
  try {
    return await run(urls);
  } finally {
    globalThis.fetch = original;
  }
}

test('GetOnBoardSource follows pages until total_pages and builds the params', async () => {
  const Source = await importSource();
  await withFetch(
    (url) => {
      const page = Number(url.searchParams.get('page'));
      return pageBody([item({}, `job-${page}`)], page, 2);
    },
    async (urls) => {
      const outcome = await new Source().search(fakeQuery());
      assert.deepEqual(
        outcome.jobs.map((j) => j.externalJobId),
        ['job-1', 'job-2'],
      );
      assert.equal(urls.length, 2);
      assert.equal(urls[0]?.searchParams.get('query'), 'developer');
      assert.equal(urls[0]?.searchParams.get('expand'), '["company"]');
      assert.equal(urls[0]?.searchParams.has('remote'), false);
      assert.equal(urls[0]?.searchParams.has('country_code'), false);
      assert.deepEqual(outcome.warnings, []);
    },
  );
});

test('GetOnBoardSource sends remote=true for the remote key and country_code for a country', async () => {
  const Source = await importSource();
  await withFetch(
    () => pageBody([], 1, 1),
    async (urls) => {
      await new Source().search(fakeQuery({ geoId: 'remote' }));
      await new Source().search(fakeQuery({ geoId: 'PE', keywords: '' }));
      assert.equal(urls[0]?.searchParams.get('remote'), 'true');
      assert.equal(urls[0]?.searchParams.has('country_code'), false);
      assert.equal(urls[1]?.searchParams.get('country_code'), 'PE');
      assert.equal(urls[1]?.searchParams.has('remote'), false);
      assert.equal(urls[1]?.searchParams.get('query'), '');
    },
  );
});

test('GetOnBoardSource drops rows older than postedWithinSeconds and keeps undated ones', async () => {
  const Source = await importSource();
  const old = NOW_S - 10 * 86_400;
  await withFetch(
    () =>
      pageBody(
        [
          item({ published_at: NOW_S }, 'fresh'),
          item({ published_at: old }, 'stale'),
          item({ published_at: null }, 'undated'),
        ],
        1,
        1,
      ),
    async () => {
      const outcome = await new Source().search(fakeQuery({ postedWithinSeconds: 7 * 86_400 }));
      assert.deepEqual(
        outcome.jobs.map((j) => j.externalJobId),
        ['fresh', 'undated'],
      );
    },
  );
});

test('GetOnBoardSource stops at the maxJobsPerQuery cap mid-page and warns', async () => {
  const Source = await importSource();
  await withFetch(
    () =>
      pageBody(
        [1, 2, 3, 4, 5].map((n) => item({}, `job-${n}`)),
        1,
        1,
      ),
    async (urls) => {
      const outcome = await new Source().search(fakeQuery());
      assert.equal(outcome.jobs.length, 3);
      assert.equal(urls.length, 1);
      assert.equal(outcome.warnings.length, 1);
    },
  );
});

test('GetOnBoardSource does not warn when the cap lands on the final row of the last page', async () => {
  const Source = await importSource();
  await withFetch(
    () =>
      pageBody(
        [1, 2, 3].map((n) => item({}, `job-${n}`)),
        1,
        1,
      ),
    async () => {
      const outcome = await new Source().search(fakeQuery());
      assert.equal(outcome.jobs.length, 3);
      assert.deepEqual(outcome.warnings, []);
    },
  );
});

test('GetOnBoardSource throws SourceError on a non-200 and on a malformed body', async () => {
  const Source = await importSource();
  const { SourceError } = await import('../types');
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response('x', { status: 404 })) as typeof fetch;
    await assert.rejects(new Source().search(fakeQuery()), SourceError);
    globalThis.fetch = (async () => new Response('not json', { status: 200 })) as typeof fetch;
    await assert.rejects(new Source().search(fakeQuery()), SourceError);
  } finally {
    globalThis.fetch = original;
  }
});
