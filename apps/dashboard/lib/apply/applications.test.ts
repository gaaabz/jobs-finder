import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApplyDb } from './applications';
import { giveAnswer, moveApplication, queueApplication } from './applications';

function database(attempt: Record<string, unknown> | null, job: string | null = 'PASSED') {
  const calls: { created: number; where: { userId?: string; status?: unknown }[] } = {
    created: 0,
    where: [],
  };
  const db = {
    userJob: { findFirst: async () => (job ? { status: job } : null) },
    applicationAttempt: {
      findUnique: async () => attempt,
      findFirst: async () => attempt,
      create: async () => {
        calls.created += 1;
      },
      updateMany: async ({ where }: { where: (typeof calls.where)[number] }) => {
        calls.where.push(where);
        return { count: 1 };
      },
    },
  } as unknown as ApplyDb;
  return { db, calls };
}

const statuses = (where: { status?: unknown } | undefined): string[] => {
  assert.ok(where);
  return (where.status as { in: string[] }).in;
};

test('a job is applied to once', async () => {
  const applied = database(null, 'APPLIED');
  assert.match((await queueApplication(applied.db, 'u', 'j')) ?? '', /already applied/);
  assert.equal(applied.calls.created, 0);

  const fresh = database(null);
  assert.equal(await queueApplication(fresh.db, 'u', 'j'), null);
  assert.equal(fresh.calls.created, 1);

  const again = database({ id: 'a' });
  await queueApplication(again.db, 'u', 'j');
  assert.equal(again.calls.created, 0);
  const allowed = statuses(again.calls.where[0]);
  for (const status of ['SUBMITTED', 'SUBMITTING', 'APPROVED', 'FILLING'])
    assert.equal(allowed.includes(status), false);
});

test('approval needs an open form of the same user, and sending cannot be cancelled', async () => {
  const { db, calls } = database({ id: 'a' });
  await moveApplication(db, 'u', 'a', 'APPROVED');
  await moveApplication(db, 'u', 'a', 'CANCELLED');
  assert.deepEqual(calls.where[0], {
    id: 'a',
    userId: 'u',
    status: 'NEEDS_REVIEW',
    browserOpen: true,
  });
  assert.equal(calls.where[1]?.userId, 'u');
  const stoppable = statuses(calls.where[1]);
  assert.equal(stoppable.includes('SUBMITTING'), false);
  assert.equal(stoppable.includes('UNCERTAIN'), false);
});

test('an answer is stored only for a question the page is asking', async () => {
  const ask = { id: 'f1', kind: 'choice', options: ['Yes', 'No'], refused: 0 };
  const fields = [{ label: 'Visa?', required: true, value: '', source: 'missing', ask }];
  const { db, calls } = database({ fields, answers: {} });
  assert.match((await giveAnswer(db, 'u', 'a', 'other', 'Yes')) ?? '', /page changed/);
  assert.match((await giveAnswer(db, 'u', 'a', 'f1', 'Maybe')) ?? '', /options/);
  assert.match((await giveAnswer(db, 'u', 'a', 'f1', ' ')) ?? '', /Write an answer/);
  assert.equal(calls.where.length, 0);
  assert.equal(await giveAnswer(db, 'u', 'a', 'f1', 'Yes'), null);
  assert.deepEqual(calls.where[0], {
    id: 'a',
    userId: 'u',
    status: 'NEEDS_REVIEW',
    browserOpen: true,
  });
  assert.match((await giveAnswer(database(null).db, 'u', 'a', 'f1', 'Yes')) ?? '', /page changed/);
});
