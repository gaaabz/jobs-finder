import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SearchQuery, WorkMode } from '@jobs-finder/database';

const SEARCH_PAGE_HTML = `
<ul>
  <li data-entity-urn="urn:li:jobPosting:1234567890">
    <a href="https://www.linkedin.com/jobs/view/frontend-engineer-1234567890">
      <h3 class="base-search-card__title">Frontend Engineer</h3>
    </a>
    <h4 class="base-search-card__subtitle">Acme Corp</h4>
  </li>
</ul>`;

function fakeQuery(): SearchQuery {
  return {
    id: 'query-1',
    name: 'Test query',
    source: 'LINKEDIN',
    keywords: 'frontend',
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

/**
 * Env vars are read once, at module-load time, by config.ts (see its own comment on why
 * that laziness matters). Setting them before a DYNAMIC import of the source — never a
 * static one — is what lets this test control them: a static import is hoisted above any
 * statement in this file and would already have read the defaults.
 *
 * HARNESS_MAX_JOBS_PER_QUERY=1 keeps this to exactly one search-page fetch: the cap check
 * runs before the second page would be requested, so there is no pagination retry/backoff
 * to also stub out. HARNESS_REQUEST_DELAY_MS=0 removes the politeness sleep between pages.
 */
async function importLinkedInSource() {
  process.env.HARNESS_MAX_JOBS_PER_QUERY = '1';
  process.env.HARNESS_REQUEST_DELAY_MS = '0';
  const module = await import('./index');
  return module.LinkedInSource;
}

/**
 * Pulls the f_WT value straight off the search request's own URL, never the raw string —
 * URLSearchParams decides how a comma gets encoded (it does not escape it), and asserting
 * on the parsed value is what keeps this test correct regardless of that encoding choice.
 */
async function searchParamFor(query: SearchQuery, param: string): Promise<string | null> {
  const LinkedInSource = await importLinkedInSource();

  const requestedUrls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    requestedUrls.push(String(input));
    return new Response(SEARCH_PAGE_HTML, { status: 200 });
  }) as typeof fetch;

  try {
    const source = new LinkedInSource();
    await source.search(query);
    const searchUrl = requestedUrls.find((url) => url.includes('seeMoreJobPostings'));
    return new URL(searchUrl ?? '').searchParams.get(param);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('buildSearchUrl sends f_WT=2 as a guard for a REMOTE-only query', async () => {
  const query: SearchQuery = { ...fakeQuery(), workModes: ['REMOTE'] as WorkMode[] };
  assert.equal(await searchParamFor(query, 'f_WT'), '2');
});

test('buildSearchUrl comma-joins f_WT in stable ascending order for multiple work modes', async () => {
  // ONSITE (code 1) is listed second in the query, REMOTE (code 2) first — the output must
  // still come out "1,2", proving the order is derived from the codes, not query.workModes.
  const query: SearchQuery = { ...fakeQuery(), workModes: ['REMOTE', 'ONSITE'] as WorkMode[] };
  assert.equal(await searchParamFor(query, 'f_WT'), '1,2');
});

test('buildSearchUrl omits f_WT when the query has no work modes', async () => {
  const query: SearchQuery = { ...fakeQuery(), workModes: [] };
  assert.equal(await searchParamFor(query, 'f_WT'), null);
});

test('buildSearchUrl sends geoId and no location for a geoId query', async () => {
  const query: SearchQuery = { ...fakeQuery(), geoId: '91000011', locationLabel: 'Latin America' };
  assert.equal(await searchParamFor(query, 'geoId'), '91000011');
  assert.equal(await searchParamFor(query, 'location'), null);
});

test('buildSearchUrl sends the label as location when there is no geoId', async () => {
  const query: SearchQuery = { ...fakeQuery(), locationLabel: 'Peru' };
  assert.equal(await searchParamFor(query, 'location'), 'Peru');
  assert.equal(await searchParamFor(query, 'geoId'), null);
});

test('search lists card-only postings without requesting any detail page', async () => {
  const LinkedInSource = await importLinkedInSource();

  const requestedUrls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    requestedUrls.push(String(input));
    return new Response(SEARCH_PAGE_HTML, { status: 200 });
  }) as typeof fetch;

  try {
    const source = new LinkedInSource();
    const phases: string[] = [];
    const outcome = await source.search(fakeQuery(), {
      observer: { onJobs: async (_jobs, phase) => void phases.push(phase) },
    });

    assert.equal(outcome.jobs.length, 1);
    assert.equal(outcome.jobs[0]?.title, 'Frontend Engineer');
    assert.equal(outcome.jobs[0]?.company, 'Acme Corp');
    assert.deepEqual(phases, ['card-only']);
    assert.equal(requestedUrls.length, 1);
    assert.ok(requestedUrls[0]?.includes('seeMoreJobPostings'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

/** A card-only posting exactly as `search` reports it. */
async function listedCard() {
  const LinkedInSource = await importLinkedInSource();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(SEARCH_PAGE_HTML, { status: 200 })) as typeof fetch;
  try {
    const source = new LinkedInSource();
    const outcome = await source.search(fakeQuery());
    const card = outcome.jobs[0];
    assert.ok(card);
    return { source, card };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function withDetailResponse<T>(response: () => Response, fn: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => response()) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('fetchDetail treats a detail 404 as closed and keeps the card fields', async () => {
  const { source, card } = await listedCard();
  const job = await withDetailResponse(
    () => new Response('', { status: 404 }),
    () => source.fetchDetail(card),
  );

  assert.equal(job.closed, true);
  assert.equal(job.title, 'Frontend Engineer');
  assert.equal(job.company, 'Acme Corp');
});

test('fetchDetail treats a detail 410 as closed', async () => {
  const { source, card } = await listedCard();
  const job = await withDetailResponse(
    () => new Response('', { status: 410 }),
    () => source.fetchDetail(card),
  );
  assert.equal(job.closed, true);
});

test('fetchDetail throws on an ordinary detail failure so the queue retries it', async () => {
  const { source, card } = await listedCard();
  // 403 is neither closed (404/410) nor retried by http.ts (429/5xx).
  await assert.rejects(
    withDetailResponse(
      () => new Response('', { status: 403 }),
      () => source.fetchDetail(card),
    ),
    /HTTP 403/,
  );
});

test('fetchDetail fills the detail fields', async () => {
  const { source, card } = await listedCard();
  const job = await withDetailResponse(
    () => new Response('<div class="description__text">A great role</div>', { status: 200 }),
    () => source.fetchDetail(card),
  );

  assert.equal(job.description, 'A great role');
  assert.equal(job.closed, undefined);
});

test('checkLiveness returns closed on a detail 404', async () => {
  const LinkedInSource = await importLinkedInSource();

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('', { status: 404 })) as typeof fetch;

  try {
    const source = new LinkedInSource();
    assert.equal(await source.checkLiveness('1234567890'), 'closed');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('checkLiveness returns closed on a detail 410', async () => {
  const LinkedInSource = await importLinkedInSource();

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('', { status: 410 })) as typeof fetch;

  try {
    const source = new LinkedInSource();
    assert.equal(await source.checkLiveness('1234567890'), 'closed');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('checkLiveness returns closed when the detail page carries the closed banner', async () => {
  const LinkedInSource = await importLinkedInSource();

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      '<figure class="closed-job closed-job__flavor topcard__flavor-row">' +
        '<figcaption>No longer accepting applications</figcaption></figure>',
      { status: 200 },
    )) as typeof fetch;

  try {
    const source = new LinkedInSource();
    assert.equal(await source.checkLiveness('1234567890'), 'closed');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('checkLiveness returns open on a clean 200 with no closed banner', async () => {
  const LinkedInSource = await importLinkedInSource();

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response('<div class="description__text">Still hiring.</div>', {
      status: 200,
    })) as typeof fetch;

  try {
    const source = new LinkedInSource();
    assert.equal(await source.checkLiveness('1234567890'), 'open');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// A single-attempt liveness check (LinkedInSource.checkLiveness's own doc comment explains
// why) means a 429/500 resolves to 'unknown' immediately, with no exponential backoff to
// stub out — this is what keeps the next two tests fast without touching http.ts.
test('checkLiveness returns unknown on a 429 without retrying', async () => {
  const LinkedInSource = await importLinkedInSource();

  let calls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response('', { status: 429 });
  }) as typeof fetch;

  try {
    const source = new LinkedInSource();
    assert.equal(await source.checkLiveness('1234567890'), 'unknown');
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('checkLiveness returns unknown on a 500 without retrying', async () => {
  const LinkedInSource = await importLinkedInSource();

  let calls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response('', { status: 500 });
  }) as typeof fetch;

  try {
    const source = new LinkedInSource();
    assert.equal(await source.checkLiveness('1234567890'), 'unknown');
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('checkLiveness returns unknown when the fetch itself throws', async () => {
  const LinkedInSource = await importLinkedInSource();

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error('network down');
  }) as typeof fetch;

  try {
    const source = new LinkedInSource();
    assert.equal(await source.checkLiveness('1234567890'), 'unknown');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

/** A gate that records how many requests went through it and runs them as given. */
function recordingGate() {
  const state = { runs: 0 };
  const gate = {
    run: async <T>(fn: () => Promise<T>): Promise<T> => {
      state.runs += 1;
      return fn();
    },
  };
  return { gate, state };
}

test('search, detail and liveness requests all go through the gate', async () => {
  const LinkedInSource = await importLinkedInSource();
  const { gate, state } = recordingGate();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(SEARCH_PAGE_HTML, { status: 200 })) as typeof fetch;

  try {
    const source = new LinkedInSource(gate);
    const outcome = await source.search(fakeQuery());
    assert.equal(state.runs, 1);

    const card = outcome.jobs[0];
    assert.ok(card);
    await source.fetchDetail(card);
    assert.equal(state.runs, 2);

    await source.checkLiveness('1234567890');
    assert.equal(state.runs, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('every empty-page retry is a separate gated request', async () => {
  const LinkedInSource = await importLinkedInSource();
  const { gate, state } = recordingGate();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('', { status: 200 })) as typeof fetch;

  try {
    const source = new LinkedInSource(gate);
    const outcome = await source.search(fakeQuery());
    assert.equal(outcome.jobs.length, 0);
    assert.equal(state.runs, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a gate rejection surfaces as a failed search', async () => {
  const LinkedInSource = await importLinkedInSource();
  const gate = {
    run: async <T>(_fn: () => Promise<T>): Promise<T> => {
      throw new Error('aborted');
    },
  };
  const source = new LinkedInSource(gate);
  await assert.rejects(source.search(fakeQuery()), /LinkedIn search failed at start=0/);
});
