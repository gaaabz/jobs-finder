import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CV_ROLES, type ProfileProposal } from '@jobs-finder/database';
import { silentLog } from '../pipeline/test-fakes';
import { QuotaExhaustedError } from '../scoring/types';
import { readCoveredSkills } from './covered-skills';
import type { ProfileExtractor } from './extraction';
import {
  IMPORT_MAX_ATTEMPTS,
  type ImportRow,
  type ProfileImportStore,
  processNextImport,
} from './worker';

const validOutput = {
  name: 'Ada Lovelace',
  summary: null,
  yearsExperience: 7,
  preferredRoles: [],
  preferredLocations: [],
  workModes: [],
  languages: [],
  skills: [{ category: 'frontend', names: ['React'] }],
  salaryMin: null,
  salaryCurrency: null,
  distilled: {
    skills: [{ name: 'React', years: 6, level: 'expert' }],
    highlights: [],
    fundamentals: [],
    domains: [],
    seniority: null,
    leadership: null,
  },
};

interface MemoryImport extends ImportRow {
  status: 'QUEUED' | 'IN_PROGRESS' | 'PROPOSED' | 'FAILED';
  leaseUntil: number | null;
  proposal: ProfileProposal | null;
  error: string | null;
  model: string | null;
}

/** ProfileImport in memory with the Prisma store's claim rule; claims are atomic up to their first await. */
function memoryImports(ids: string[]) {
  const rows = new Map<string, MemoryImport>(
    ids.map((id) => [
      id,
      {
        id,
        text: `CV ${id}`,
        attempts: 0,
        roles: CV_ROLES,
        status: 'QUEUED',
        leaseUntil: null,
        proposal: null,
        error: null,
        model: null,
      },
    ]),
  );
  const store: ProfileImportStore = {
    claim: async (leaseMs) => {
      const now = Date.now();
      for (const row of rows.values()) {
        const expired = row.status === 'IN_PROGRESS' && (row.leaseUntil ?? 0) < now;
        if (row.status === 'QUEUED' || expired) {
          Object.assign(row, { status: 'IN_PROGRESS', leaseUntil: now + leaseMs });
          return { id: row.id, text: row.text, attempts: row.attempts, roles: row.roles };
        }
      }
      return null;
    },
    propose: async (id, proposal, model) => {
      Object.assign(rows.get(id) as MemoryImport, {
        status: 'PROPOSED',
        proposal,
        model,
        leaseUntil: null,
      });
    },
    retry: async (id, error, attempts) => {
      Object.assign(rows.get(id) as MemoryImport, {
        status: 'QUEUED',
        error,
        attempts,
        leaseUntil: null,
      });
    },
    fail: async (id, error, attempts) => {
      Object.assign(rows.get(id) as MemoryImport, {
        status: 'FAILED',
        error,
        attempts,
        leaseUntil: null,
      });
    },
    release: async (id) => {
      const row = rows.get(id) as MemoryImport;
      if (row.status === 'IN_PROGRESS') Object.assign(row, { status: 'QUEUED', leaseUntil: null });
    },
  };
  return { rows, store };
}

function extractor(extract: ProfileExtractor['extract']): ProfileExtractor & { seen: string[] } {
  const seen: string[] = [];
  return {
    model: 'haiku',
    promptVersion: 'cv-extract-test',
    seen,
    extract: (text, signal) => {
      seen.push(text);
      return extract(text, signal);
    },
  };
}

test('a valid extraction is stored as the proposal and the import becomes PROPOSED', async () => {
  const { rows, store } = memoryImports(['a']);
  const fake = extractor(async () => validOutput);

  assert.equal(await processNextImport(store, fake, undefined, silentLog), 'proposed');

  const row = rows.get('a');
  assert.equal(row?.status, 'PROPOSED');
  assert.equal(row?.model, 'haiku');
  assert.deepEqual(row?.proposal?.skills, { frontend: ['React'] });
  assert.equal(await processNextImport(store, fake, undefined, silentLog), 'idle');
});

test('an invalid extraction is retried once and then FAILED with the error', async () => {
  const { rows, store } = memoryImports(['a']);
  const fake = extractor(async () => ({ ...validOutput, yearsExperience: 'seven' }));

  assert.equal(await processNextImport(store, fake, undefined, silentLog), 'retry');
  assert.equal(rows.get('a')?.status, 'QUEUED');
  assert.equal(rows.get('a')?.attempts, 1);

  assert.equal(await processNextImport(store, fake, undefined, silentLog), 'failed');
  const row = rows.get('a');
  assert.equal(row?.status, 'FAILED');
  assert.equal(row?.attempts, IMPORT_MAX_ATTEMPTS);
  assert.match(row?.error ?? '', /yearsExperience/);
  assert.equal(row?.proposal, null);
});

test('a CLI failure counts as an attempt too', async () => {
  const { rows, store } = memoryImports(['a']);
  const fake = extractor(async () => {
    throw new Error('claude CLI exited with a failure: exit code 1');
  });

  await processNextImport(store, fake, undefined, silentLog);
  assert.equal(rows.get('a')?.attempts, 1);
  assert.match(rows.get('a')?.error ?? '', /exit code 1/);
});

test('two workers never take the same import', async () => {
  const { rows, store } = memoryImports(['a', 'b', 'c']);
  const fake = extractor(async () => validOutput);

  const drain = async () => {
    while ((await processNextImport(store, fake, undefined, silentLog)) !== 'idle') {}
  };
  await Promise.all([drain(), drain()]);

  assert.deepEqual([...fake.seen].sort(), ['CV a', 'CV b', 'CV c']);
  assert.ok([...rows.values()].every((row) => row.status === 'PROPOSED'));
});

test('quota exhaustion hands the import back without counting an attempt', async () => {
  const { rows, store } = memoryImports(['a']);
  const fake = extractor(async () => {
    throw new QuotaExhaustedError('usage limit');
  });

  assert.equal(await processNextImport(store, fake, undefined, silentLog), 'quota');
  assert.equal(rows.get('a')?.status, 'QUEUED');
  assert.equal(rows.get('a')?.attempts, 0);
});

test('shutdown mid-extraction hands the import back without counting an attempt', async () => {
  const { rows, store } = memoryImports(['a']);
  const controller = new AbortController();
  const fake = extractor(
    (_text, signal) =>
      new Promise((_resolve, reject) =>
        signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
      ),
  );

  const processing = processNextImport(store, fake, controller.signal, silentLog);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(rows.get('a')?.status, 'IN_PROGRESS');
  controller.abort();

  assert.equal(await processing, 'released');
  assert.equal(rows.get('a')?.status, 'QUEUED');
  assert.equal(rows.get('a')?.attempts, 0);
});

test('the role CVs built from the same text are stored with the proposal', async () => {
  const { rows, store } = memoryImports(['a']);
  Object.assign(rows.get('a') as MemoryImport, { roles: ['AI'] });
  const set = { cvs: [], notes: [{ role: 'AI', supported: false, reason: 'No AI work.' }] };
  const stored: unknown[] = [];
  const outcome = await processNextImport(
    { ...store, propose: async (...args) => void stored.push(args[4]) },
    {
      ...extractor(async () => validOutput),
      buildRoleCvs: async (text, roles) => {
        assert.equal(text, 'CV a');
        assert.deepEqual(roles, ['AI']);
        return set as never;
      },
    },
    undefined,
    silentLog,
  );
  assert.equal(outcome, 'proposed');
  assert.deepEqual(stored, [set]);
});

const savedSkills = [
  { id: 's1', name: 'shadcn/ui' },
  { id: 's2', name: 'Zod' },
];

async function checkedWith(coveredSkills: ProfileExtractor['coveredSkills'], skills = savedSkills) {
  const { rows, store } = memoryImports(['a']);
  Object.assign(rows.get('a') as MemoryImport, { text: 'Built forms with Zod.' });
  let checked: unknown;
  const outcome = await processNextImport(
    {
      ...store,
      claim: async (leaseMs) => {
        const row = await store.claim(leaseMs);
        return row && { ...row, skills };
      },
      propose: async (...args) => {
        checked = args[5];
      },
    },
    { ...extractor(async () => validOutput), ...(coveredSkills ? { coveredSkills } : {}) },
    undefined,
    silentLog,
  );
  return { outcome, checked };
}

test('a new CV is checked for every saved skill', async () => {
  const result = await checkedWith(async (_text, names) =>
    names.map((name) => name === 'shadcn/ui'),
  );
  assert.deepEqual(result, {
    outcome: 'proposed',
    checked: [
      { id: 's1', covered: true },
      { id: 's2', covered: false },
    ],
  });
});

test('a failed skill check compares by name and never fails the import', async () => {
  const result = await checkedWith(async () => {
    throw new Error('bad output');
  });
  assert.deepEqual(result, {
    outcome: 'proposed',
    checked: [
      { id: 's1', covered: false },
      { id: 's2', covered: true },
    ],
  });
});

test('nothing is checked without saved skills', async () => {
  const result = await checkedWith(async () => assert.fail('no call expected'), []);
  assert.deepEqual(result, { outcome: 'proposed', checked: [] });
});

test('a skill the model does not answer for counts as missing', () => {
  const output = { skills: [{ number: 2, covered: true }] };
  assert.deepEqual(readCoveredSkills(output, ['a', 'b', 'c']), [false, true, false]);
  assert.throws(() => readCoveredSkills({}, ['a']));
});
