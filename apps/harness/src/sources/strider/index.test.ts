import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { SearchQuery } from '@jobs-finder/database';
import { SOURCES } from '../registry';
import { createOfficialGet, type OfficialGet } from './http';
import { StriderSource } from './index';
import { parseJobPosting, parseJobsList, toRawJob } from './parser';

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');

const query = (keywords: string) => ({ name: 'q', source: 'STRIDER', keywords }) as SearchQuery;

const LIST_URL = 'https://www.onstrider.com/jobs';
const DETAIL_URL = 'https://www.onstrider.com/jobs/senior-full-stack-engineer-997a5b03';
const ID = 'STRIDER:senior-full-stack-engineer-997a5b03';

function fakeGet(handler: (url: string) => { status: number; body: string } | Error) {
  const urls: string[] = [];
  const impl: OfficialGet = async (url) => {
    urls.push(url);
    const result = handler(url);
    if (result instanceof Error) throw result;
    return result;
  };
  return { impl, urls };
}

const source = (impl: OfficialGet) => new StriderSource({ get: impl, delayMs: 0 });

const detailFor = (url: string): string =>
  fixture('detail').replace('997a5b03-b626', `${url.slice(-8)}-b626`);

const servePages = (url: string) => ({
  status: 200,
  body: url === LIST_URL ? fixture('jobs') : detailFor(url),
});

test('parseJobsList keeps unique postings on the official origin only', () => {
  const listings = parseJobsList(fixture('jobs'));
  assert.deepEqual(
    listings.map((listing) => listing.path),
    [
      '/jobs/senior-full-stack-engineer-997a5b03',
      '/jobs/lead-database-data-platform-engineer-9bdcdc8f',
      '/jobs/senior-product-manager-efbdb155',
      '/jobs/integration-engineer-2278c93e',
    ],
  );
  assert.deepEqual(listings[0], {
    id: 'senior-full-stack-engineer-997a5b03',
    title: 'Senior Full-stack Engineer',
    path: '/jobs/senior-full-stack-engineer-997a5b03',
  });
  assert.equal(
    listings[1]?.title,
    'Lead Database & Data Platform Engineer - Microsoft SQL Server, MySQL, AWS',
  );
  assert.deepEqual(
    parseJobsList('<html><body><a href="/jobs/skills/go-developer">x</a></body></html>'),
    [],
  );
});

test('parseJobPosting ignores the organization block', () => {
  const posting = parseJobPosting(fixture('detail'));
  assert.equal(posting?.['@type'], 'JobPosting');
  assert.equal(parseJobPosting('<html><body>nothing</body></html>'), null);
});

test('toRawJob maps the JobPosting fields', () => {
  const [listing] = parseJobsList(fixture('jobs'));
  const posting = parseJobPosting(fixture('detail'));
  assert.ok(listing && posting);

  const job = toRawJob(listing, posting);
  assert.ok(job);
  assert.equal(job.externalJobId, ID);
  assert.equal(job.sourceUrl, DETAIL_URL);
  assert.equal(job.company, 'Strider');
  assert.equal(job.title, 'Senior Full-stack Engineer');
  assert.equal(job.workMode, 'REMOTE');
  assert.equal(job.employmentType, 'FULL_TIME');
  assert.equal(job.publishedAt?.toISOString(), '2026-10-01T00:00:00.000Z');
  assert.equal(job.location, 'Argentina, Brazil, Colombia');
  assert.match(job.description ?? '', /Kafka, Node\.js, NestJS/);
  assert.doesNotMatch(job.description ?? '', /<\/?(p|ul|li)\b/);
  assert.equal(job.salaryMin, undefined);
  assert.equal(job.applicationUrl, undefined);
});

test('toRawJob refuses a page whose identifier belongs to another posting', () => {
  const [listing] = parseJobsList(fixture('jobs'));
  assert.ok(listing);
  const other = { '@type': 'JobPosting', title: 'X', identifier: { value: 'ffffffff-0000' } };
  assert.equal(toRawJob(listing, other), null);
});

test('search fetches details only for titles matching a keyword', async () => {
  const { impl, urls } = fakeGet(servePages);

  const outcome = await source(impl).search(query('engineer'));
  assert.equal(outcome.strategy, 'PUBLIC_GUEST');
  assert.equal(outcome.jobs.length, 3);
  assert.deepEqual(outcome.warnings, []);
  assert.equal(urls.length, 4);
  assert.ok(urls.every((url) => url.startsWith('https://www.onstrider.com/jobs')));
  assert.ok(urls.every((url) => !/product-manager/.test(url)));
});

test('search with no keywords keeps every posting', async () => {
  const { impl, urls } = fakeGet(servePages);

  const outcome = await source(impl).search(query(''));
  assert.equal(outcome.jobs.length, 4);
  assert.equal(urls.length, 5);
});

test('a failed or data-less detail becomes a warning, not a failure', async () => {
  const { impl } = fakeGet((url) => {
    if (url === LIST_URL) return { status: 200, body: fixture('jobs') };
    if (url === DETAIL_URL) return { status: 200, body: fixture('detail') };
    if (url.includes('lead-database')) return { status: 500, body: '' };
    if (url.includes('integration')) return new Error('socket hang up');
    return { status: 200, body: '<html></html>' };
  });

  const outcome = await source(impl).search(query(''));
  assert.equal(outcome.jobs.length, 1);
  assert.equal(outcome.warnings.length, 3);
  assert.ok(outcome.warnings.some((warning) => /detail returned HTTP 500/.test(warning)));
  assert.ok(outcome.warnings.some((warning) => /no JobPosting data/.test(warning)));
});

test('a failed or empty listing throws', async () => {
  const blocked = fakeGet(() => ({ status: 429, body: '' }));
  await assert.rejects(() => source(blocked.impl).search(query('')), /HTTP 429/);

  const empty = fakeGet(() => ({ status: 200, body: '<html></html>' }));
  await assert.rejects(() => source(empty.impl).search(query('')), /listed no postings/);

  const down = fakeGet(() => new Error('ENOTFOUND'));
  await assert.rejects(() => source(down.impl).search(query('')), /listing request failed/);
});

test('the source is registered once and pushes nothing down', () => {
  const registered = SOURCES.filter((entry) => entry.name === 'STRIDER');
  assert.equal(registered.length, 1);
  assert.deepEqual(registered[0]?.pushdown, {
    keywords: true,
    location: false,
    postedWithin: false,
    workModes: false,
    seniorities: false,
    employmentTypes: false,
  });
  assert.deepEqual(
    SOURCES.slice(0, 5).map((entry) => entry.name),
    ['LINKEDIN', 'SOMEWHERE', 'GETONBOARD', 'ATS', 'HOWDY'],
  );
});

test('checkLiveness closes only on a 404 or 410 of the posting page', async () => {
  for (const status of [404, 410]) {
    const { impl, urls } = fakeGet(() => ({ status, body: '' }));
    assert.equal(await source(impl).checkLiveness(ID), 'closed');
    assert.deepEqual(urls, [DETAIL_URL]);
  }
});

test('checkLiveness is open only when the page carries the same JobPosting', async () => {
  const open = fakeGet(() => ({ status: 200, body: fixture('detail') }));
  assert.equal(await source(open.impl).checkLiveness(ID), 'open');

  const noPosting = fakeGet(() => ({
    status: 200,
    body: '<html><h1>Checking your browser</h1></html>',
  }));
  assert.equal(await source(noPosting.impl).checkLiveness(ID), 'unknown');

  const otherPosting = fakeGet(() => ({ status: 200, body: fixture('detail') }));
  assert.equal(
    await source(otherPosting.impl).checkLiveness('STRIDER:lead-engineer-9bdcdc8f'),
    'unknown',
  );
});

test('checkLiveness answers unknown for every inconclusive outcome', async () => {
  for (const status of [301, 302, 401, 403, 429, 500, 503]) {
    const { impl } = fakeGet(() => ({ status, body: '' }));
    assert.equal(await source(impl).checkLiveness(ID), 'unknown', `HTTP ${status}`);
  }
  const failing = fakeGet(() => new Error('socket hang up'));
  assert.equal(await source(failing.impl).checkLiveness(ID), 'unknown');
});

test('checkLiveness never requests anything for an id that is not a Strider posting', async () => {
  const ids = [
    'HOWDY:a1ztq00000sxj1r2at',
    'STRIDER:',
    'STRIDER:997a5b03',
    'STRIDER:../../etc-997a5b03',
    'STRIDER:a/b-997a5b03',
    'STRIDER:slug-997A5B03',
    'STRIDER:slug-997a5b03?x=1',
    'STRIDER:@evil.example-997a5b03',
  ];
  for (const id of ids) {
    const { impl, urls } = fakeGet(() => ({ status: 404, body: '' }));
    assert.equal(await source(impl).checkLiveness(id), 'unknown', id);
    assert.deepEqual(urls, [], id);
  }
});

test('checkLiveness rethrows an abort instead of answering', async () => {
  const controller = new AbortController();
  controller.abort();
  const impl: OfficialGet = async () => {
    throw new Error('aborted');
  };
  await assert.rejects(() => source(impl).checkLiveness(ID, controller.signal), /aborted/);
});

interface FakeFetchCall {
  url: string;
  init: RequestInit;
}

function fakeFetch(responses: Array<{ status: number; body?: string; location?: string }>) {
  const calls: FakeFetchCall[] = [];
  const impl = (async (input: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    const next = responses.shift();
    if (!next) throw new Error('unexpected request');
    const headers = new Headers();
    if (next.location) headers.set('location', next.location);
    return new Response(next.body ?? '', { status: next.status, headers });
  }) as typeof fetch;
  return { impl, calls };
}

test('officialGet refuses any URL outside the official origin without a request', async () => {
  const { impl, calls } = fakeFetch([{ status: 200 }]);
  const get = createOfficialGet(impl);
  for (const url of [
    'https://evil.example/jobs',
    'http://www.onstrider.com/jobs',
    'https://onstrider.com/jobs',
    'https://www.onstrider.com.evil.example/jobs',
    'https://user:pass@www.onstrider.com/jobs',
    'https://www.onstrider.com:8443/jobs',
    'not a url',
  ]) {
    await assert.rejects(() => get(url, { maxAttempts: 1 }), /official/, url);
  }
  assert.equal(calls.length, 0);
});

test('officialGet follows same-origin redirects and stops at any other origin', async () => {
  const same = fakeFetch([
    { status: 301, location: '/jobs/' },
    { status: 200, body: 'ok' },
  ]);
  const result = await createOfficialGet(same.impl)(LIST_URL, { maxAttempts: 1 });
  assert.deepEqual(result, { status: 200, body: 'ok' });
  assert.deepEqual(
    same.calls.map((call) => call.url),
    [LIST_URL, 'https://www.onstrider.com/jobs/'],
  );

  const foreign = fakeFetch([
    { status: 302, location: 'https://evil.example/steal' },
    { status: 200, body: 'must not be requested' },
  ]);
  await assert.rejects(
    () => createOfficialGet(foreign.impl)(LIST_URL, { maxAttempts: 1 }),
    /official/,
  );
  assert.equal(foreign.calls.length, 1);

  const loop = fakeFetch(Array.from({ length: 10 }, () => ({ status: 302, location: '/jobs' })));
  await assert.rejects(
    () => createOfficialGet(loop.impl)(LIST_URL, { maxAttempts: 1 }),
    /redirect/,
  );
});

test('officialGet sends no credentials and never follows redirects on its own', async () => {
  const { impl, calls } = fakeFetch([{ status: 200, body: 'ok' }]);
  await createOfficialGet(impl)(LIST_URL, { maxAttempts: 1 });
  const init = calls[0]?.init;
  assert.equal(init?.redirect, 'manual');
  assert.equal(init?.credentials, 'omit');
  const names = Object.keys((init?.headers ?? {}) as Record<string, string>).map((name) =>
    name.toLowerCase(),
  );
  assert.ok(
    names.every((name) => ['user-agent', 'accept', 'accept-language'].includes(name)),
    names.join(),
  );
});

test('officialGet retries a transient status and returns the final one', async () => {
  const { impl, calls } = fakeFetch([{ status: 503 }, { status: 200, body: 'ok' }]);
  const result = await createOfficialGet(impl, { backoffMs: 0 })(LIST_URL, { maxAttempts: 2 });
  assert.equal(result.status, 200);
  assert.equal(calls.length, 2);

  const dead = fakeFetch([{ status: 503 }]);
  const last = await createOfficialGet(dead.impl, { backoffMs: 0 })(LIST_URL, { maxAttempts: 1 });
  assert.equal(last.status, 503);
});
