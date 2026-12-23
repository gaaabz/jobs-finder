import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SearchQuery } from '@jobs-finder/database';
import { SourceError } from '../types';
import { parseJobsResponse, readApplyPageLiveness, toRawJob } from './parser';

function envelope(json: unknown): string {
  return JSON.stringify({ result: { data: { json } } });
}

const OPEN_JOB: Record<string, unknown> = {
  id: 21175,
  slug: '17888881795690072484kVS',
  name: 'Operations Assistant - 21175',
  job_description_text: '<p>Great role</p>',
  city: 'Lima',
  country: 'LATAM',
  created_on: '2026-09-01T00:00:00.000Z',
  job_status: { id: 1, label: 'Open' },
  application_form_url: 'https://recruitcrm.io/apply/17888881795690072484kVS',
  custom_fields: [{ name: 'Hired Monthly Salary', value: '4000' }],
};

const ON_HOLD_JOB: Record<string, unknown> = {
  ...OPEN_JOB,
  job_status: { id: 2, label: 'On Hold' },
};

const NO_SLUG_JOB: Record<string, unknown> = {
  id: 21176,
  name: 'No Slug Role',
  job_status: { id: 1, label: 'Open' },
};

const NO_LOCATION_JOB: Record<string, unknown> = {
  id: 21177,
  slug: 'no-location-slug',
  name: 'Remote Role',
  job_status: { id: 1, label: 'Open' },
};

/**
 * The CURRENT live `jobs.getJobs` row shape, confirmed 2026-09-22 (see the feature doc):
 * `job_status`, `city`, `created_on`, `application_form_url`, `enable_job_application_form`,
 * and `custom_fields` are all gone. `country` is now a comma-separated bucket list with no
 * space after the comma. Exact sample from a live page-1 fetch (`query: ''`, `cursor: 1`).
 */
const LIVE_SHAPE_JOB: Record<string, unknown> = {
  id: 21400,
  slug: '17897667234910072484UrK',
  name: 'Project Analyst (Part-time) - 21400',
  country: 'LATAM,South Africa',
  otherCountry: '',
  job_type: 'Part Time',
  isSourcingUnit: false,
  job_industry: 'Generic',
  job_description_text: '<p>Great part-time role.</p>',
};

test('parseJobsResponse extracts result.data.json', () => {
  const page = parseJobsResponse(
    envelope({ jobs: [OPEN_JOB], totalCount: 1, nextCursor: 2, hasNextPage: true }),
  );

  assert.equal(page.jobs.length, 1);
  assert.equal(page.nextCursor, 2);
  assert.equal(page.hasNextPage, true);
});

test('parseJobsResponse throws on a malformed envelope', () => {
  assert.throws(() => parseJobsResponse('not json'));
  assert.throws(() => parseJobsResponse(JSON.stringify({ notResult: true })));
  assert.throws(() => parseJobsResponse(envelope({ totalCount: 0 })));
});

test('toRawJob maps slug to ids/urls, company, and publishedAt, and keeps raw untouched', () => {
  const rawJob = toRawJob(OPEN_JOB);

  assert.ok(rawJob);
  assert.equal(rawJob?.externalJobId, '17888881795690072484kVS');
  assert.equal(rawJob?.applicationUrl, 'https://recruitcrm.io/apply/17888881795690072484kVS');
  assert.equal(rawJob?.sourceUrl, 'https://somewhere.com/jobs/apply?slug=17888881795690072484kVS');
  assert.equal(rawJob?.description, '<p>Great role</p>');
  assert.equal(rawJob?.company, 'Somewhere');
  assert.equal(rawJob?.publishedAt?.toISOString(), '2026-09-01T00:00:00.000Z');
  assert.deepEqual(rawJob?.raw, OPEN_JOB);
});

test('toRawJob composes location from the present city and country', () => {
  const rawJob = toRawJob(OPEN_JOB);
  assert.equal(rawJob?.location, 'Lima, LATAM');
});

test('toRawJob leaves location undefined when city and country are both absent', () => {
  const rawJob = toRawJob(NO_LOCATION_JOB);
  assert.ok(rawJob);
  assert.equal(rawJob?.location, undefined);
});

test('toRawJob skips postings whose job_status.label is not Open', () => {
  assert.equal(toRawJob(ON_HOLD_JOB), null);
});

test('toRawJob skips postings without a slug', () => {
  assert.equal(toRawJob(NO_SLUG_JOB), null);
});

// --- current live payload shape (schema drift, confirmed 2026-09-22) -----------------------

test('toRawJob keeps a posting whose job_status is entirely absent (schema drift)', () => {
  // The live listing no longer always sends job_status at all. Only explicit non-Open
  // evidence should skip a row — an absent field must not be treated as evidence of
  // anything, or this source would drop every live posting (which is exactly what happened
  // before this fix: see the feature doc).
  const rawJob = toRawJob(LIVE_SHAPE_JOB);
  assert.ok(rawJob);
});

test('toRawJob maps the current live row shape to a complete RawJob', () => {
  const rawJob = toRawJob(LIVE_SHAPE_JOB);

  assert.ok(rawJob);
  assert.equal(rawJob?.externalJobId, '17897667234910072484UrK');
  assert.equal(rawJob?.title, 'Project Analyst (Part-time) - 21400');
  assert.equal(rawJob?.sourceUrl, 'https://somewhere.com/jobs/apply?slug=17897667234910072484UrK');
  // No application_form_url in the live payload, so this falls back to the slug template
  // (resolveApplicationUrl's documented fallback path).
  assert.equal(rawJob?.applicationUrl, 'https://recruitcrm.io/apply/17897667234910072484UrK');
  // country is a comma-separated bucket list with no city; composeLocation normalizes it.
  assert.equal(rawJob?.location, 'LATAM, South Africa');
  assert.equal(rawJob?.description, '<p>Great part-time role.</p>');
  assert.equal(rawJob?.company, 'Somewhere');
  // No created_on in the live payload.
  assert.equal(rawJob?.publishedAt, undefined);
});

test('toRawJob never maps Hired Monthly Salary, and salary stays absent with no posted range', () => {
  const rawJob = toRawJob(OPEN_JOB);
  assert.ok(rawJob);
  assert.ok(!('salaryMin' in rawJob));
  assert.ok(!('salaryMax' in rawJob));
});

test('toRawJob skips a null or non-object row instead of throwing', () => {
  assert.equal(toRawJob(null as unknown as Record<string, unknown>), null);
  assert.equal(toRawJob('not-an-object' as unknown as Record<string, unknown>), null);
  assert.equal(toRawJob(42 as unknown as Record<string, unknown>), null);
});

// --- readApplyPageLiveness (T1) --------------------------------------------------------------

test('readApplyPageLiveness returns open when a rendered h1 is the job title, not the bundled i18n JSON', () => {
  const bundledOnly =
    '<html><body><h1 class="mb-2 mt-4 break-words">Real Job Title</h1>' +
    '<script>self.__next_f.push([1,"...\\"applicationClosedLabel\\":\\"We are currently not ' +
    'accepting applications for this position\\"..."])</script></body></html>';

  assert.equal(readApplyPageLiveness(bundledOnly), 'open');
});

test('readApplyPageLiveness returns closed when the closed banner is the rendered h1', () => {
  const rendered =
    '<h1 class="text-xl font-bold mt-10 mb-10">We are currently not accepting applications ' +
    'for this position.</h1>';

  assert.equal(readApplyPageLiveness(rendered), 'closed');
});

test('readApplyPageLiveness returns unknown when no h1 renders at all', () => {
  // An interstitial, anti-bot challenge, or error page the provider could serve as HTTP 200
  // with no heading is not evidence of anything — it must not default to 'open' just because
  // it is not the closed banner (types.ts: "'unknown' — never a guess").
  const interstitial =
    '<html><body><div class="challenge">Verifying your browser…</div></body></html>';

  assert.equal(readApplyPageLiveness(interstitial), 'unknown');
});

// --- applicationUrl resolution (W2) ---------------------------------------------------------

test('toRawJob reads applicationUrl from the providers application_form_url when it differs from the template', () => {
  const jobWithDistinctUrl = {
    ...OPEN_JOB,
    application_form_url: 'https://ats.example.com/jobs/xyz',
  };
  const rawJob = toRawJob(jobWithDistinctUrl);
  assert.equal(rawJob?.applicationUrl, 'https://ats.example.com/jobs/xyz');
});

test('toRawJob falls back to the recruitcrm.io template when application_form_url is absent', () => {
  const { application_form_url: _application_form_url, ...jobWithoutUrl } = OPEN_JOB;
  const rawJob = toRawJob(jobWithoutUrl);
  assert.equal(rawJob?.applicationUrl, 'https://recruitcrm.io/apply/17888881795690072484kVS');
});

test('toRawJob falls back to the template when application_form_url is not a usable absolute URL', () => {
  const jobWithBadUrl = { ...OPEN_JOB, application_form_url: 'not-a-url' };
  const rawJob = toRawJob(jobWithBadUrl);
  assert.equal(rawJob?.applicationUrl, 'https://recruitcrm.io/apply/17888881795690072484kVS');
});

test('toRawJob leaves applicationUrl undefined when the application form is disabled', () => {
  const disabledJob = { ...OPEN_JOB, enable_job_application_form: 0 };
  const rawJob = toRawJob(disabledJob);
  assert.ok(rawJob);
  assert.equal(rawJob?.applicationUrl, undefined);
});

// --- SomewhereSource (HTTP + pagination) ---------------------------------------------------

function fakeQuery(overrides: Partial<SearchQuery> = {}): SearchQuery {
  return {
    id: 'query-1',
    name: 'Test query',
    source: 'SOMEWHERE',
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
    ...overrides,
  };
}

/**
 * Mirrors `linkedin/index.test.ts`: env vars are read once, at module-load time, by
 * config.ts, so setting them before a DYNAMIC import of the source — never a static one —
 * is what lets this test control them. HARNESS_MAX_JOBS_PER_QUERY=2 is small enough to
 * exercise the cap without a large fixture; HARNESS_REQUEST_DELAY_MS=0 removes the
 * politeness sleep between pages. Every test in this section shares this one config, since
 * the module (and its env read) is cached after the first dynamic import.
 */
async function importSomewhereSource() {
  process.env.HARNESS_MAX_JOBS_PER_QUERY = '2';
  process.env.HARNESS_REQUEST_DELAY_MS = '0';
  const module = await import('./index');
  return module.SomewhereSource;
}

function page(jobs: Record<string, unknown>[], hasNextPage: boolean): string {
  return envelope({ jobs, nextCursor: hasNextPage ? 1 : null, hasNextPage });
}

test('SomewhereSource stops pagination once hasNextPage is false', async () => {
  const SomewhereSource = await importSomewhereSource();

  const requestedUrls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    requestedUrls.push(String(input));
    return new Response(page([OPEN_JOB], false), { status: 200 });
  }) as typeof fetch;

  try {
    const source = new SomewhereSource();
    const outcome = await source.search(fakeQuery());

    assert.equal(outcome.jobs.length, 1);
    assert.equal(outcome.jobs[0]?.externalJobId, OPEN_JOB.slug);
    assert.equal(requestedUrls.length, 1);
    assert.equal(outcome.strategy, 'PUBLIC_GUEST');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SomewhereSource stops early at the maxJobsPerQuery cap, even mid-page', async () => {
  const SomewhereSource = await importSomewhereSource();

  const threeOpenJobs = ['cap-a', 'cap-b', 'cap-c'].map((slug) => ({ ...OPEN_JOB, slug }));

  const requestedUrls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    requestedUrls.push(String(input));
    // hasNextPage: true — pagination would keep going if the cap did not stop it first.
    return new Response(page(threeOpenJobs, true), { status: 200 });
  }) as typeof fetch;

  try {
    const source = new SomewhereSource();
    const outcome = await source.search(fakeQuery());

    // HARNESS_MAX_JOBS_PER_QUERY=2 (set in importSomewhereSource).
    assert.equal(outcome.jobs.length, 2);
    assert.equal(requestedUrls.length, 1);
    assert.ok(outcome.warnings.some((warning) => warning.includes('cap')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SomewhereSource does not warn about the cap when it lands exactly on an exhaustive final page (S1)', async () => {
  const SomewhereSource = await importSomewhereSource();

  // HARNESS_MAX_JOBS_PER_QUERY=2: exactly two rows, all processed, and the provider already
  // says there is no next page. Reaching the cap here is a coincidence of the corpus size,
  // not a truncation — there is nothing left, on this page or any other, that was cut off.
  const twoOpenJobs = ['exhaustive-a', 'exhaustive-b'].map((slug) => ({ ...OPEN_JOB, slug }));

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(page(twoOpenJobs, false), { status: 200 })) as typeof fetch;

  try {
    const source = new SomewhereSource();
    const outcome = await source.search(fakeQuery());

    assert.equal(outcome.jobs.length, 2);
    assert.ok(
      !outcome.warnings.some((warning) => warning.includes('cap')),
      `expected no cap warning, got: ${outcome.warnings.join('; ')}`,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SomewhereSource still warns about the cap when it discards rows left on an otherwise-final page (S1)', async () => {
  const SomewhereSource = await importSomewhereSource();

  // Same hasNextPage=false as the exhaustive case above, but three rows on the page instead
  // of two: the cap fires on the second row while a third is still sitting unprocessed right
  // behind it. That discarded row is exactly what "more results were available" means, even
  // though the provider itself has no further page.
  const threeOpenJobs = ['left-a', 'left-b', 'left-c'].map((slug) => ({ ...OPEN_JOB, slug }));

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(page(threeOpenJobs, false), { status: 200 })) as typeof fetch;

  try {
    const source = new SomewhereSource();
    const outcome = await source.search(fakeQuery());

    assert.equal(outcome.jobs.length, 2);
    assert.ok(outcome.warnings.some((warning) => warning.includes('cap')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SomewhereSource ignores postedWithinSeconds and returns every row, and builds the input correctly', async () => {
  const SomewhereSource = await importSomewhereSource();

  const recentJob = { ...OPEN_JOB, slug: 'recent-job', created_on: new Date().toISOString() };
  const staleJob = {
    ...OPEN_JOB,
    slug: 'stale-job',
    created_on: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString(),
  };

  const requestedUrls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    requestedUrls.push(String(input));
    return new Response(page([recentJob, staleJob], false), { status: 200 });
  }) as typeof fetch;

  try {
    const source = new SomewhereSource();
    const outcome = await source.search(
      fakeQuery({
        keywords: '',
        geoId: '55555',
        postedWithinSeconds: 7 * 24 * 60 * 60,
        extraParams: { isSourcingUnit: true },
      }),
    );

    assert.deepEqual(
      outcome.jobs.map((job) => job.externalJobId),
      ['recent-job', 'stale-job'],
    );
    assert.deepEqual(outcome.warnings, []);

    const requestedUrl = requestedUrls[0];
    assert.ok(requestedUrl);
    const input = JSON.parse(new URL(requestedUrl).searchParams.get('input') ?? '{}');
    assert.equal(input.json.query, '');
    assert.deepEqual(input.json.countries, ['55555']);
    assert.equal(input.json.isSourcingUnit, true);
    assert.equal(input.json.cursor, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SomewhereSource starts at cursor 1 and follows the providers nextCursor, not a local counter', async () => {
  const SomewhereSource = await importSomewhereSource();

  // HARNESS_MAX_JOBS_PER_QUERY=2 (set in importSomewhereSource): one job per page stays
  // under the cap through both pages, so the loop advances purely on hasNextPage. Page 1's
  // nextCursor jumps to 3, not 2 — a source that still incremented a local counter would
  // send cursor=2 for the second request; following the provider's own field sends 3.
  const requestedUrls: string[] = [];
  let callCount = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    requestedUrls.push(String(input));
    callCount += 1;
    const slug = `page-${callCount}`;
    const isLastPage = callCount >= 2;
    const body = envelope({
      jobs: [{ ...OPEN_JOB, slug }],
      nextCursor: isLastPage ? null : 3,
      hasNextPage: !isLastPage,
    });
    return new Response(body, { status: 200 });
  }) as typeof fetch;

  try {
    const source = new SomewhereSource();
    const outcome = await source.search(fakeQuery());

    assert.equal(outcome.jobs.length, 2);
    assert.equal(requestedUrls.length, 2);

    const cursorOf = (url: string) =>
      JSON.parse(new URL(url).searchParams.get('input') ?? '{}').json.cursor;
    assert.equal(cursorOf(requestedUrls[0] ?? ''), 1);
    assert.equal(cursorOf(requestedUrls[1] ?? ''), 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SomewhereSource stops and warns when the provider returns a stuck nextCursor', async () => {
  const SomewhereSource = await importSomewhereSource();

  // hasNextPage stays true but nextCursor never moves past the page just requested — a
  // provider bug, or a page still claiming more results with no way to reach them.
  const requestedUrls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    requestedUrls.push(String(input));
    return new Response(envelope({ jobs: [OPEN_JOB], nextCursor: 1, hasNextPage: true }), {
      status: 200,
    });
  }) as typeof fetch;

  try {
    const source = new SomewhereSource();
    const outcome = await source.search(fakeQuery());

    // Stops after the first page rather than looping forever on cursor 1.
    assert.equal(requestedUrls.length, 1);
    assert.equal(outcome.jobs.length, 1);
    assert.ok(outcome.warnings.some((warning) => warning.includes('stuck')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SomewhereSource stops at the hard page ceiling when the provider never runs out of empty pages', async () => {
  const SomewhereSource = await importSomewhereSource();

  // No jobs on any page, so the pre-filter `seen` bound never fires either — only the hard
  // MAX_PAGES ceiling can stop this. Exercises the belt-and-suspenders bound independently
  // of config.maxJobsPerQuery.
  const requestedUrls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    requestedUrls.push(String(input));
    const nextCursor = requestedUrls.length + 1;
    return new Response(envelope({ jobs: [], nextCursor, hasNextPage: true }), { status: 200 });
  }) as typeof fetch;

  try {
    const source = new SomewhereSource();
    const outcome = await source.search(fakeQuery());

    assert.equal(outcome.jobs.length, 0);
    assert.equal(requestedUrls.length, 300);
    assert.ok(outcome.warnings.some((warning) => warning.includes('ceiling')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SomewhereSource skips a malformed row and still maps the surrounding good rows', async () => {
  const SomewhereSource = await importSomewhereSource();

  const goodA = { ...OPEN_JOB, slug: 'good-a' };
  const goodB = { ...OPEN_JOB, slug: 'good-b' };
  const malformedRow = null as unknown as Record<string, unknown>;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(page([goodA, malformedRow, goodB], false), { status: 200 })) as typeof fetch;

  try {
    const source = new SomewhereSource();
    const outcome = await source.search(fakeQuery());

    assert.deepEqual(outcome.jobs.map((job) => job.externalJobId).sort(), ['good-a', 'good-b']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SomewhereSource throws SourceError when the whole search fails', async () => {
  const SomewhereSource = await importSomewhereSource();

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('not found', { status: 404 })) as typeof fetch;

  try {
    const source = new SomewhereSource();
    await assert.rejects(() => source.search(fakeQuery()), SourceError);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// --- checkLiveness (T1) ---------------------------------------------------------------------
//
// Unlike LinkedIn's detail endpoint, the apply page always answers HTTP 200 — even for a
// slug that never existed (verified live, 2026-09-22: see the feature doc for the evidence).
// The only positive signal is the server-rendered closed banner in the body, so these fixtures
// model that instead of a 404/410.

const OPEN_APPLY_PAGE_HTML =
  '<html><body><h1 class="mb-2 mt-4 break-words" style="font-size:25px">Founding Engineer - 21172</h1>' +
  '<script>self.__next_f.push([1,"...\\"applicationClosedLabel\\":\\"We are currently not ' +
  'accepting applications for this position\\"..."])</script></body></html>';

const CLOSED_APPLY_PAGE_HTML =
  '<html><body><h1 class="text-xl font-bold mt-10 mb-10">We are currently not accepting ' +
  'applications for this position.</h1></body></html>';

test('checkLiveness returns open on a clean 200 whose rendered h1 is the job title, even though the closed label ships bundled on every page', async () => {
  const SomewhereSource = await importSomewhereSource();

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(OPEN_APPLY_PAGE_HTML, { status: 200 })) as typeof fetch;

  try {
    const source = new SomewhereSource();
    assert.equal(await source.checkLiveness('some-slug'), 'open');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('checkLiveness returns closed when the apply page renders the closed banner as its h1', async () => {
  const SomewhereSource = await importSomewhereSource();

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(CLOSED_APPLY_PAGE_HTML, { status: 200 })) as typeof fetch;

  try {
    const source = new SomewhereSource();
    assert.equal(await source.checkLiveness('gone-slug'), 'closed');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('checkLiveness returns unknown on a clean 200 with no rendered h1 at all', async () => {
  const SomewhereSource = await importSomewhereSource();

  // An interstitial/anti-bot/error page served as HTTP 200 is not positive evidence of an
  // open posting — a 200 alone must never default to 'open' (types.ts's "never a guess" rule).
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response('<html><body>Please wait…</body></html>', { status: 200 })) as typeof fetch;

  try {
    const source = new SomewhereSource();
    assert.equal(await source.checkLiveness('some-slug'), 'unknown');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// A single-attempt liveness check (SomewhereSource.checkLiveness's own doc comment explains
// why) means a 429/500 resolves to 'unknown' immediately, with no exponential backoff to stub
// out — mirrors linkedin/index.test.ts's equivalent pair.
test('checkLiveness returns unknown on a 429 without retrying', async () => {
  const SomewhereSource = await importSomewhereSource();

  let calls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response('', { status: 429 });
  }) as typeof fetch;

  try {
    const source = new SomewhereSource();
    assert.equal(await source.checkLiveness('some-slug'), 'unknown');
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('checkLiveness returns unknown on a 500 without retrying', async () => {
  const SomewhereSource = await importSomewhereSource();

  let calls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response('', { status: 500 });
  }) as typeof fetch;

  try {
    const source = new SomewhereSource();
    assert.equal(await source.checkLiveness('some-slug'), 'unknown');
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('checkLiveness returns unknown when the fetch itself throws', async () => {
  const SomewhereSource = await importSomewhereSource();

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error('network down');
  }) as typeof fetch;

  try {
    const source = new SomewhereSource();
    assert.equal(await source.checkLiveness('some-slug'), 'unknown');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
