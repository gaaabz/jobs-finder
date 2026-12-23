import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { SearchQuery } from '@jobs-finder/database';
import type { get } from '../../lib/http';
import { HowdySource } from './index';
import { parseCareersList, parseJobPosting, toRawJob } from './parser';

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');

const query = (keywords: string) => ({ name: 'q', source: 'HOWDY', keywords }) as SearchQuery;

function fakeGet(handler: (url: string) => { status: number; body: string } | Error) {
  const urls: string[] = [];
  const impl = (async (url: string) => {
    urls.push(url);
    const result = handler(url);
    if (result instanceof Error) throw result;
    return result;
  }) as unknown as typeof get;
  return { impl, urls };
}

const source = (impl: typeof get) => new HowdySource({ get: impl, delayMs: 0 });

test('parseCareersList returns unique postings with id, title and path', () => {
  const listings = parseCareersList(fixture('careers'));
  assert.equal(listings.length, 5);
  assert.deepEqual(listings[0], {
    id: 'a1ztq00000sxj1r2at',
    title: 'AI Engineer',
    path: '/careers/ai-engineer-a1ztq00000sxj1r2at',
  });
});

test('parseJobPosting ignores the breadcrumb block', () => {
  const posting = parseJobPosting(fixture('detail'));
  assert.equal(posting?.['@type'], 'JobPosting');
  assert.equal(parseJobPosting('<html><body>nothing</body></html>'), null);
});

test('parseJobPosting accepts an array @type and a posting inside @graph', () => {
  const page = (json: unknown) =>
    `<script type="application/ld+json">${JSON.stringify(json)}</script>`;
  const posting = { '@type': ['JobPosting', 'Thing'], title: 'A' };

  assert.equal(parseJobPosting(page(posting))?.title, 'A');
  assert.equal(
    parseJobPosting(page({ '@graph': [{ '@type': 'BreadcrumbList' }, posting] }))?.title,
    'A',
  );
});

test('toRawJob maps the JobPosting fields', () => {
  const [listing] = parseCareersList(fixture('careers'));
  const posting = parseJobPosting(fixture('detail'));
  assert.ok(listing && posting);

  const job = toRawJob(listing, posting);
  assert.ok(job);
  assert.equal(job.externalJobId, 'HOWDY:a1ztq00000sxj1r2at');
  assert.equal(job.sourceUrl, 'https://www.howdylatam.com/careers/ai-engineer-a1ztq00000sxj1r2at');
  assert.equal(job.company, 'Howdy');
  assert.equal(job.title, 'AI Engineer');
  assert.equal(job.workMode, 'REMOTE');
  assert.equal(job.employmentType, 'FULL_TIME');
  assert.equal(job.publishedAt?.toISOString(), '2025-08-15T18:29:40.000Z');
  assert.match(job.location ?? '', /^Argentina, Chile, Colombia/);
  assert.match(job.description ?? '', /^Summary of the Role\nWe are looking/);
  assert.doesNotMatch(job.description ?? '', /<\/?(p|ul|li)\b/);
});

test('search fetches details only for titles matching a keyword', async () => {
  const { impl, urls } = fakeGet((url) => ({
    status: 200,
    body: url.endsWith('/careers') ? fixture('careers') : fixture('detail'),
  }));

  const outcome = await source(impl).search(query('engineer, developer'));
  assert.equal(outcome.jobs.length, 3);
  assert.deepEqual(outcome.warnings, []);
  assert.equal(urls.length, 4);
  assert.ok(urls.every((url) => !/accountant|it-recruiter/.test(url)));
});

test('search with no keywords keeps every posting', async () => {
  const { impl, urls } = fakeGet((url) => ({
    status: 200,
    body: url.endsWith('/careers') ? fixture('careers') : fixture('detail'),
  }));

  const outcome = await source(impl).search(query(''));
  assert.equal(outcome.jobs.length, 5);
  assert.equal(urls.length, 6);
});

test('a failed or data-less detail becomes a warning, not a failure', async () => {
  const { impl } = fakeGet((url) => {
    if (url.endsWith('/careers')) return { status: 200, body: fixture('careers') };
    if (url.includes('ai-engineer')) return { status: 200, body: fixture('detail') };
    if (url.includes('devops')) return { status: 500, body: '' };
    if (url.includes('backend')) return new Error('socket hang up');
    return { status: 200, body: '<html></html>' };
  });

  const outcome = await source(impl).search(query(''));
  assert.equal(outcome.jobs.length, 1);
  assert.equal(outcome.warnings.length, 4);
  assert.ok(
    outcome.warnings.some((warning) => /DevOps Engineer: detail returned HTTP 500/.test(warning)),
  );
  assert.ok(outcome.warnings.some((warning) => /no JobPosting data/.test(warning)));
});

test('a failed careers page throws', async () => {
  const { impl } = fakeGet(() => ({ status: 429, body: '' }));
  await assert.rejects(() => source(impl).search(query('')), /HTTP 429/);
});
