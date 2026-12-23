import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startLocalDatabase } from '@jobs-finder/database/local';
import { DATABASE_DIR } from './lib/paths';

test('applications survive a restart and are recorded once', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'jobs-finder-apply-db-'));
  const local = await startLocalDatabase({
    userDataDir: dir,
    migrationsDir: join(DATABASE_DIR, 'prisma', 'migrations'),
  });
  process.env.DATABASE_URL = local.databaseUrl;
  const { prisma } = await import('@jobs-finder/database');
  const { AttemptStopped, prismaApplyStore: store } = await import('../../harness/src/apply/store');
  t.after(async () => {
    await prisma.$disconnect();
    await local.stop();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  const userId = local.user.id;
  const createJob = async (title: string, score: number, change = {}) => {
    const job = await prisma.job.create({ data: { title, company: 'Acme', ...change } });
    await prisma.userJob.create({ data: { userId, jobId: job.id, status: 'PASSED', score } });
    return job.id;
  };
  const low = await createJob('Low', 71);
  const best = await createJob('Best', 95);
  await createJob('Closed', 99, { closedAt: new Date() });
  const copy = await createJob('Best copy', 60, { potentialDuplicateOfId: best });

  await store.queueAutomatic();
  assert.equal(await prisma.applicationAttempt.count(), 0);

  await prisma.userSettings.create({ data: { userId, autoApply: true } });
  await store.queueAutomatic();
  await store.queueAutomatic();
  assert.equal(await prisma.applicationAttempt.count(), 1);

  await prisma.applicationAttempt.create({ data: { userId, jobId: low } });
  const manual = await store.claim();
  assert.equal(manual?.jobId, low);
  const row = await store.claim();
  assert.ok(row);
  assert.equal(row.jobId, best);
  assert.equal(await store.claim(), null);
  assert.equal(await store.blocked(row), null);

  await store.change(row.id, { status: 'SUBMITTING', submitClickedAt: new Date() }, ['FILLING']);
  await assert.rejects(
    store.change(row.id, { status: 'SUBMITTING' }, ['FILLING', 'APPROVED']),
    AttemptStopped,
  );
  await store.recover();
  assert.equal(await store.status(row.id), 'UNCERTAIN');
  assert.equal(await store.status(manual?.id ?? ''), 'QUEUED');
  assert.equal(await store.claim([manual?.id ?? '']), null);

  const answers = { f1: { question: 'Notice', value: 'Now', at: 1 } };
  await prisma.applicationAttempt.updateMany({
    where: { id: manual?.id },
    data: { status: 'NEEDS_REVIEW', browserOpen: true, answers },
  });
  assert.deepEqual(await store.given(manual?.id ?? ''), answers);
  await store.recover();
  assert.equal((await store.claim())?.id, manual?.id);
  assert.deepEqual(await store.given(manual?.id ?? ''), {});
  assert.match((await store.blocked({ ...row, jobId: copy })) ?? '', /another site/);

  for (const title of ['A', 'B', 'C', 'D', 'E']) {
    const jobId = await createJob(title, 80);
    await prisma.applicationAttempt.create({
      data: { userId, jobId, status: 'FAILED', automatic: true },
    });
  }
  await prisma.applicationAttempt.deleteMany({ where: { id: manual?.id } });
  await store.queueAutomatic();
  assert.equal(await prisma.applicationAttempt.count({ where: { status: 'QUEUED' } }), 0);

  await store.submitted(row, 'Thank you');
  await store.submitted(row, 'Thank you');
  assert.equal(await store.status(row.id), 'SUBMITTED');
  const applied = await prisma.userJob.findFirst({ where: { userId, jobId: best } });
  assert.equal(applied?.status, 'APPLIED');
  assert.equal(await prisma.pipelineEvent.count({ where: { jobId: best, type: 'APPLIED' } }), 1);
  assert.match((await store.blocked(row)) ?? '', /already applied/);

  assert.equal(await store.notes(userId), null);
  const answersFile = join(dir, 'answers.md');
  await prisma.userSettings.update({ where: { userId }, data: { answersFile } });
  await assert.rejects(store.notes(userId), /could not read your answers file/);
  await writeFile(answersFile, 'Notice period: now');
  assert.equal(await store.notes(userId), 'Notice period: now');

  const notice = (answer: string) => [{ key: 'k', question: 'Notice period', answer }];
  const recipe = (blanks: string[]) => ({ sites: ['lever'], clicks: [], blanks });
  await store.remember(userId, notice('Later'), null);
  assert.equal((await store.memory(userId, 'lever')).recipe, null);
  await store.remember(userId, notice('Now'), recipe(['text:nickname']));
  await store.remember(userId, notice('One month'), recipe(['text:phone']));
  const memory = await store.memory(userId, 'lever');
  assert.deepEqual(memory.recipe?.blanks, ['text:nickname', 'text:phone']);
  assert.deepEqual(
    memory.answers.map((entry) => entry.answer),
    ['One month'],
  );
  assert.equal((await store.memory(userId, 'ashby')).recipe, null);
});
