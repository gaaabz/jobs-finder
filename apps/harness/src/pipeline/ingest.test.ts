import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SearchQuery } from '@jobs-finder/database';
import type { JobSource } from '../sources/types';
import { PipelineEvents } from './events';
import {
  discoverSource,
  emptyDiscoverProgress,
  fromQueueCard,
  settlePosting,
  toQueueCard,
} from './ingest';
import type { NormalizedJob } from './normalize';
import type { PersistResult } from './persist';
import { type EnqueueDb, enqueueCards } from './scrape-queue';
import {
  eventRecorder,
  FakeCardSource,
  fakeQuery,
  listingSource,
  memoryQueue,
  rawCard,
} from './test-fakes';

test('a run enqueues new cards, announces them, and skips known ones', async () => {
  const queue = memoryQueue();
  queue.known.add('LINKEDIN:2');
  const rec = eventRecorder();
  const source = new FakeCardSource([rawCard('1'), rawCard('2'), rawCard('3')]);

  const outcome = await discoverSource(source, fakeQuery(), {
    enqueue: (entries) => queue.enqueue(entries),
    events: rec.sink,
  });

  assert.equal(outcome.seen, 3);
  assert.equal(outcome.enqueued, 2);
  assert.deepEqual(
    [...queue.rows.values()].map((row) => row.postingKey),
    ['LINKEDIN:1', 'LINKEDIN:3'],
  );
  assert.deepEqual(
    rec.events.map((event) => `${event.type}:${event.postingKey}`),
    ['CARD_FOUND:LINKEDIN:1', 'CARD_FOUND:LINKEDIN:3'],
  );
  assert.deepEqual(rec.events[0]?.payload, {
    title: 'Frontend Engineer',
    company: 'Acme',
    location: 'Remote',
    source: 'LINKEDIN',
  });
  assert.deepEqual(source.fetched, [], 'a run never fetches a detail page');
});

test('a card from an excluded company is dropped before it is queued, announced or counted', async () => {
  const queue = memoryQueue();
  const rec = eventRecorder();
  const source = new FakeCardSource([{ ...rawCard('1'), company: 'ORBI Staffing' }, rawCard('2')]);

  const outcome = await discoverSource(source, fakeQuery(), {
    enqueue: (entries) => queue.enqueue(entries),
    events: rec.sink,
    excludedCompanies: ['ORBI'],
  });

  assert.equal(outcome.seen, 1);
  assert.deepEqual(
    [...queue.rows.values()].map((row) => row.postingKey),
    ['LINKEDIN:2'],
  );
  assert.deepEqual(
    rec.events.map((event) => event.postingKey),
    ['LINKEDIN:2'],
  );
});

test('a card already in the queue is not enqueued twice', async () => {
  const queue = memoryQueue();
  const deps = {
    enqueue: (entries: Parameters<typeof queue.enqueue>[0]) => queue.enqueue(entries),
  };
  const rec = eventRecorder();

  await discoverSource(new FakeCardSource([rawCard('1')]), fakeQuery(), {
    ...deps,
    events: rec.sink,
  });
  const again = await discoverSource(new FakeCardSource([rawCard('1')]), fakeQuery(), {
    ...deps,
    events: rec.sink,
  });

  assert.equal(again.enqueued, 0);
  assert.equal(queue.rows.size, 1);
  assert.equal(rec.events.length, 1);
});

test('the queued card round-trips with its phase and dates', async () => {
  const queue = memoryQueue();
  await discoverSource(new FakeCardSource([rawCard('1')]), fakeQuery(), {
    enqueue: (entries) => queue.enqueue(entries),
    events: eventRecorder().sink,
  });

  const row = [...queue.rows.values()][0];
  const { phase, job } = fromQueueCard(row?.card);
  assert.equal(phase, 'card-only');
  assert.deepEqual(job.publishedAt, new Date('2026-09-29T10:00:00Z'));
  assert.equal(job.title, 'Frontend Engineer');
});

test('a listing-only source enqueues complete postings', async () => {
  const queue = memoryQueue();
  await discoverSource(listingSource(['a']), fakeQuery({ source: 'SOMEWHERE' }), {
    enqueue: (entries) => queue.enqueue(entries),
    events: eventRecorder().sink,
  });

  const row = [...queue.rows.values()][0];
  assert.equal(row?.postingKey, 'SOMEWHERE:a');
  assert.equal(fromQueueCard(row?.card).phase, 'listing');
});

test('postings a source never reported through onJob are still enqueued', async () => {
  const queue = memoryQueue();
  const silent: JobSource = {
    ...listingSource([]),
    search: async () => ({ strategy: 'PUBLIC_GUEST', jobs: [rawCard('a')], warnings: [] }),
  };

  const outcome = await discoverSource(silent, fakeQuery({ source: 'SOMEWHERE' }), {
    enqueue: (entries) => queue.enqueue(entries),
    events: eventRecorder().sink,
  });

  assert.equal(outcome.enqueued, 1);
});

test('progress survives a search that throws midway', async () => {
  const queue = memoryQueue();
  const controller = new AbortController();
  const progress = emptyDiscoverProgress();
  const source = new FakeCardSource([rawCard('1'), rawCard('2'), rawCard('3')], {
    beforeCard: (index) => {
      if (index === 2) controller.abort();
    },
  });

  await assert.rejects(
    discoverSource(
      source,
      fakeQuery(),
      { enqueue: (entries) => queue.enqueue(entries), events: eventRecorder().sink },
      { signal: controller.signal, progress },
    ),
  );
  assert.deepEqual(progress, { seen: 2, enqueued: 2, warnings: [] });
});

function settleDeps(
  events: PipelineEvents,
  store: ReturnType<typeof persistRecorder>,
  query: SearchQuery = fakeQuery(),
) {
  return {
    persist: store.persist,
    matchers: async () => [{ userId: 'user-1', searchQueryId: query.id }],
    loadQuery: async () => query,
    markFiltered: async () => undefined,
    linkUsers: async () => undefined,
    events,
  };
}

function persistRecorder() {
  const persisted: string[] = [];
  return {
    persisted,
    persist: async (job: NormalizedJob): Promise<PersistResult> => {
      persisted.push(job.externalJobId);
      return { result: 'created', jobId: `job-${job.externalJobId}` };
    },
  };
}

test('settlePosting persists a posting that passes the criteria', async () => {
  const rec = eventRecorder();
  const store = persistRecorder();
  const outcome = await settlePosting(
    rawCard('1'),
    new FakeCardSource([]),
    settleDeps(rec.sink, store),
  );

  assert.deepEqual(outcome, { status: 'persisted', jobId: 'job-1' });
  assert.deepEqual(rec.events[0]?.payload, { isNew: true, potentialDuplicate: false });
});

test('settlePosting filters a posting the criteria drop and does not persist it', async () => {
  const rec = eventRecorder();
  const store = persistRecorder();
  const outcome = await settlePosting(
    { ...rawCard('1'), seniority: 'DIRECTOR' },
    new FakeCardSource([]),
    settleDeps(rec.sink, store, fakeQuery({ seniorities: ['MID_SENIOR'] })),
  );

  assert.deepEqual(outcome, { status: 'filtered', reason: 'seniority' });
  assert.deepEqual(
    rec.events.map((event) => event.type),
    ['FILTERED_OUT'],
  );
  assert.deepEqual(store.persisted, []);
});

test('settlePosting drops an excluded company revealed only by the description', async () => {
  const rec = eventRecorder();
  const store = persistRecorder();
  const outcome = await settlePosting(
    { ...rawCard('1'), company: 'Confidential', description: 'ORBI is hiring.' },
    new FakeCardSource([]),
    {
      ...settleDeps(rec.sink, store),
      matchers: async () => [
        { userId: 'user-1', searchQueryId: null, excludedCompanies: ['ORBI'] },
      ],
    },
  );

  assert.deepEqual(outcome, { status: 'filtered', reason: 'excludedCompany' });
  assert.deepEqual(store.persisted, []);
});

test('a failing event write never fails settling', async () => {
  const store = persistRecorder();
  const failing = new PipelineEvents('run-1', async () => {
    throw new Error('database unavailable');
  });

  const outcome = await settlePosting(
    rawCard('1'),
    new FakeCardSource([]),
    settleDeps(failing, store),
  );

  assert.equal(outcome.status, 'persisted');
});

function countingDb(known: string[] = [], alreadyQueued: string[] = []) {
  const calls = { match: 0, find: 0, link: 0, reopen: 0, insert: 0 };
  const db: EnqueueDb = {
    recordMatches: async (rows) => {
      calls.match += 1;
      return rows.map((row) => row.postingKey);
    },
    markFiltered: async () => undefined,
    reopenFiltered: async () => {
      calls.reopen += 1;
    },
    findKnownPostings: async (pairs) => {
      calls.find += 1;
      return pairs
        .filter((pair) => known.includes(`${pair.source}:${pair.externalJobId}`))
        .map((pair) => ({
          ...pair,
          jobId: `job-${pair.externalJobId}`,
          seniority: null,
          employmentType: null,
        }));
    },
    linkUserJobs: async () => {
      calls.link += 1;
    },
    insertSkippingDuplicates: async (rows) => {
      calls.insert += 1;
      return rows
        .filter((row) => !alreadyQueued.includes(row.postingKey))
        .map((row) => ({ postingKey: row.postingKey }));
    },
  };
  return { db, calls };
}

test('a page of 10 cards costs a constant number of queries', async () => {
  const ids = Array.from({ length: 10 }, (_, index) => `${index}`);
  const { db, calls } = countingDb();
  let writes = 0;
  const events = new PipelineEvents('run-1', async () => {
    writes += 1;
  });

  const outcome = await discoverSource(
    listingSource(ids, 'card-only'),
    fakeQuery({ source: 'SOMEWHERE' }),
    { enqueue: (entries) => enqueueCards(entries, 'run-1', 'user-1', db), events },
  );

  assert.equal(outcome.enqueued, 10);
  assert.deepEqual(calls, { match: 1, find: 1, link: 0, reopen: 1, insert: 1 });
  assert.equal(writes, 1, 'every CARD_FOUND of the page goes out in one write');
});

test('enqueueCards skips known postings and rows already queued', async () => {
  const entries = ['1', '2', '3', '4'].map((id) => ({
    postingKey: `LINKEDIN:${id}`,
    source: 'LINKEDIN' as const,
    externalJobId: id,
    searchQueryId: 'query-1',
    card: toQueueCard(rawCard(id), 'card-only'),
  }));
  const { db, calls } = countingDb(['LINKEDIN:1'], ['LINKEDIN:2']);

  const created = await enqueueCards(entries, 'run-1', 'user-1', db);

  assert.deepEqual([...created].sort(), ['LINKEDIN:3', 'LINKEDIN:4']);
  assert.deepEqual(calls, { match: 1, find: 1, link: 1, reopen: 1, insert: 1 });
});

test('enqueueCards makes no insert when every card is already known', async () => {
  const { db, calls } = countingDb(['LINKEDIN:1']);
  const created = await enqueueCards(
    [
      {
        postingKey: 'LINKEDIN:1',
        source: 'LINKEDIN',
        externalJobId: '1',
        searchQueryId: 'query-1',
        card: toQueueCard(rawCard('1'), 'card-only'),
      },
    ],
    'run-1',
    'user-1',
    db,
  );

  assert.equal(created.size, 0);
  assert.deepEqual(calls, { match: 1, find: 1, link: 1, reopen: 0, insert: 0 });
});

test('CARD_FOUND is emitted only for the keys actually created', async () => {
  const { db } = countingDb(['SOMEWHERE:a'], ['SOMEWHERE:b']);
  const rec = eventRecorder();

  const outcome = await discoverSource(
    listingSource(['a', 'b', 'c']),
    fakeQuery({ source: 'SOMEWHERE' }),
    { enqueue: (entries) => enqueueCards(entries, 'run-1', 'user-1', db), events: rec.sink },
  );

  assert.deepEqual(outcome, {
    seen: 3,
    enqueued: 1,
    strategy: 'PUBLIC_GUEST',
    warnings: [],
  });
  assert.deepEqual(
    rec.events.map((event) => `${event.type}:${event.postingKey}`),
    ['CARD_FOUND:SOMEWHERE:c'],
  );
});

/** A source that reports each page through `onJobs` and logs when each page is requested. */
function pagedSource(pages: string[][], options: { settles?: boolean } = {}) {
  const log: string[] = [];
  const source: JobSource = {
    name: 'LINKEDIN',
    pushdown: new FakeCardSource([]).pushdown,
    ...(options.settles === false ? {} : { settlesPagesBeforeNext: true as const }),
    search: async (_query, searchOptions = {}) => {
      const jobs = [];
      for (const [index, page] of pages.entries()) {
        log.push(`page ${index + 1} requested`);
        const cards = page.map((id) => rawCard(id));
        jobs.push(...cards);
        await searchOptions.observer?.onJobs?.(cards, 'card-only');
      }
      return { strategy: 'PUBLIC_GUEST', jobs, warnings: [] };
    },
  };
  return { source, log };
}

test('an opted-in source waits for each page to settle before the next one is requested', async () => {
  const queue = memoryQueue();
  queue.known.add('LINKEDIN:2');
  const { source, log } = pagedSource([['1', '2'], ['3']]);

  const outcome = await discoverSource(source, fakeQuery(), {
    enqueue: (entries) => queue.enqueue(entries),
    events: eventRecorder().sink,
    settle: async (keys) => {
      log.push(`settle ${keys.join(',')}`);
      return true;
    },
  });

  assert.deepEqual(log, [
    'page 1 requested',
    'settle LINKEDIN:1',
    'page 2 requested',
    'settle LINKEDIN:3',
  ]);
  assert.equal(outcome.enqueued, 2);
  assert.deepEqual(outcome.warnings, []);
});

test('the final report of the outcome does not make the source wait again', async () => {
  const queue = memoryQueue();
  const { source } = pagedSource([['1'], ['2']]);
  let settles = 0;

  await discoverSource(source, fakeQuery(), {
    enqueue: (entries) => queue.enqueue(entries),
    events: eventRecorder().sink,
    settle: async () => {
      settles += 1;
      return true;
    },
  });

  assert.equal(settles, 2);
});

test('a page with nothing newly queued is not waited for', async () => {
  const queue = memoryQueue();
  queue.known.add('LINKEDIN:1');
  const { source } = pagedSource([['1']]);
  let settles = 0;

  await discoverSource(source, fakeQuery(), {
    enqueue: (entries) => queue.enqueue(entries),
    events: eventRecorder().sink,
    settle: async () => {
      settles += 1;
      return true;
    },
  });

  assert.equal(settles, 0);
});

test('a source that did not opt in is never waited for', async () => {
  const queue = memoryQueue();
  const { source } = pagedSource([['1'], ['2']], { settles: false });
  let settles = 0;

  const outcome = await discoverSource(source, fakeQuery(), {
    enqueue: (entries) => queue.enqueue(entries),
    events: eventRecorder().sink,
    settle: async () => {
      settles += 1;
      return true;
    },
  });

  assert.equal(settles, 0);
  assert.equal(outcome.enqueued, 2);
});

test('an opted-in source without a settle dependency runs as before', async () => {
  const queue = memoryQueue();
  const { source } = pagedSource([['1'], ['2']]);

  const outcome = await discoverSource(source, fakeQuery(), {
    enqueue: (entries) => queue.enqueue(entries),
    events: eventRecorder().sink,
  });

  assert.equal(outcome.enqueued, 2);
});

test('a page that does not settle adds one warning and the search moves on', async () => {
  const queue = memoryQueue();
  const { source, log } = pagedSource([['1'], ['2'], ['3']]);

  const outcome = await discoverSource(source, fakeQuery(), {
    enqueue: (entries) => queue.enqueue(entries),
    events: eventRecorder().sink,
    settle: async () => false,
  });

  assert.equal(log.filter((entry) => entry.endsWith('requested')).length, 3);
  assert.equal(outcome.enqueued, 3);
  assert.equal(outcome.warnings.length, 1);
  assert.match(outcome.warnings[0] ?? '', /3 pages did not settle/);
});

test('cancelling while a page settles stops the search', async () => {
  const queue = memoryQueue();
  const { source, log } = pagedSource([['1'], ['2']]);

  await assert.rejects(
    discoverSource(source, fakeQuery(), {
      enqueue: (entries) => queue.enqueue(entries),
      events: eventRecorder().sink,
      settle: async () => {
        throw new Error('aborted');
      },
    }),
    /aborted/,
  );
  assert.deepEqual(log, ['page 1 requested']);
});

test('the timeout warning is on the progress when the search throws afterwards', async () => {
  const queue = memoryQueue();
  const { source } = pagedSource([['1'], ['2']]);
  const failing: JobSource = {
    ...source,
    search: async (query, options) => {
      await source.search(query, options);
      throw new Error('LinkedIn search returned HTTP 429');
    },
  };
  const progress = emptyDiscoverProgress();

  await assert.rejects(
    discoverSource(
      failing,
      fakeQuery(),
      {
        enqueue: (entries) => queue.enqueue(entries),
        events: eventRecorder().sink,
        settle: async () => false,
      },
      { progress },
    ),
    /429/,
  );

  assert.equal(progress.enqueued, 2);
  assert.deepEqual(progress.warnings, ['2 pages did not settle in time; the search moved on']);
});
