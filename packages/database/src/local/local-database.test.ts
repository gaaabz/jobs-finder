import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseDataSelection } from '../data-reset';
import type { PrismaClient } from '../generated/client';
import { clusterPaths } from './cluster';
import { createLocalClient, LOCAL_USER, type LocalDatabase, startLocalDatabase } from './index';
import { applyMigrations } from './migrations';
import { ApplicationSending, assertNothingSending, deleteLocalData, resetLocalData } from './reset';

const PACKAGE_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const MIGRATIONS_DIR = join(PACKAGE_ROOT, 'prisma', 'migrations');
const SENTINEL_URL = 'postgresql://workspace:workspace@127.0.0.1:1/workspace';
const TIMEOUT = { timeout: 240_000 };

interface Started {
  db: LocalDatabase;
  log: string[];
}

async function start(userDataDir: string, migrationsDir?: string): Promise<Started> {
  const log: string[] = [];
  const db = await startLocalDatabase({
    userDataDir,
    migrationsDir,
    onLog: (line) => log.push(line),
  });
  return { db, log };
}

function probe(host: string, port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 3000 });
    socket.once('connect', () => {
      socket.destroy();
      resolve('connected');
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve('timeout');
    });
    socket.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? 'error'));
  });
}

async function rejects(url: string): Promise<boolean> {
  const client = createLocalClient(url);
  try {
    await client.$queryRawUnsafe('SELECT 1');
    return false;
  } catch {
    return true;
  } finally {
    await client.$disconnect().catch(() => undefined);
  }
}

async function counts(client: PrismaClient) {
  return {
    users: await client.user.count(),
    profiles: await client.candidateProfile.count(),
    queries: await client.searchQuery.count(),
    jobs: await client.job.count(),
    postings: await client.jobPosting.count(),
    runs: await client.executionRun.count(),
    settings: await client.userSettings.count(),
    systemSettings: await client.systemSettings.count(),
    appSettings: await client.appSettings.count(),
    atsCompanies: await client.atsCompany.count(),
    imports: await client.profileImport.count(),
    cvs: await client.candidateCV.count(),
  };
}

describe('local database', () => {
  let workDir = '';
  let dirA = '';
  let dirB = '';
  let originalDatabaseUrl: string | undefined;
  let a: Started;
  let b: Started;
  let clientA: PrismaClient;
  let clientB: PrismaClient;
  let portA = 0;
  let userCreatedAt = new Date(0);

  before(async () => {
    originalDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = SENTINEL_URL;
    workDir = await mkdtemp(join(tmpdir(), 'jobs-finder-local-db-'));
    dirA = join(workDir, 'user-a');
    dirB = join(workDir, 'user-b');
    [a, b] = await Promise.all([start(dirA), start(dirB)]);
    clientA = createLocalClient(a.db.databaseUrl);
    clientB = createLocalClient(b.db.databaseUrl);
    portA = a.db.port;
  });

  after(async () => {
    await clientA?.$disconnect().catch(() => undefined);
    await clientB?.$disconnect().catch(() => undefined);
    await a?.db.stop();
    await b?.db.stop();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (workDir) await rm(workDir, { recursive: true, force: true });
  });

  test(
    'fresh install creates the cluster and applies every existing migration',
    TIMEOUT,
    async () => {
      const expected = (await readdir(MIGRATIONS_DIR, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();

      assert.equal(a.db.freshInstall, true);
      assert.deepEqual(a.db.appliedMigrations, expected);
      assert.equal(a.db.clusterDir, clusterPaths(dirA).cluster);
      assert.ok(existsSync(join(a.db.clusterDir, 'PG_VERSION')));

      const history = await clientA.$queryRawUnsafe<
        { migration_name: string; finished_at: Date | null }[]
      >(
        'SELECT "migration_name", "finished_at" FROM "_prisma_migrations" ORDER BY "migration_name"',
      );
      assert.deepEqual(
        history.map((row) => row.migration_name),
        expected,
      );
      assert.ok(history.every((row) => row.finished_at !== null));
    },
  );

  test('fresh install holds one local user and nothing else', TIMEOUT, async () => {
    assert.equal(a.db.user.id, LOCAL_USER.id);
    assert.equal(a.db.user.email, LOCAL_USER.email);
    userCreatedAt = a.db.user.createdAt;

    assert.deepEqual(await counts(clientA), {
      users: 1,
      profiles: 0,
      queries: 0,
      jobs: 0,
      postings: 0,
      runs: 0,
      settings: 0,
      systemSettings: 0,
      appSettings: 0,
      atsCompanies: 0,
      imports: 0,
      cvs: 0,
    });
  });

  test(
    'the database is private to the app: loopback only, authenticated, random port',
    TIMEOUT,
    async () => {
      const url = new URL(a.db.databaseUrl);
      assert.equal(url.hostname, '127.0.0.1');
      assert.equal(Number(url.port), a.db.port);
      assert.notEqual(a.db.port, 5432);
      assert.notEqual(a.db.port, b.db.port);

      const wrongPassword = new URL(a.db.databaseUrl);
      wrongPassword.password = 'not-the-password';
      assert.equal(await rejects(wrongPassword.toString()), true);

      const wrongUser = new URL(a.db.databaseUrl);
      wrongUser.username = 'postgres';
      assert.equal(await rejects(wrongUser.toString()), true);

      assert.equal(await probe('127.0.0.1', a.db.port), 'connected');
      assert.notEqual(await probe('::1', a.db.port), 'connected');
      const external = Object.values(networkInterfaces())
        .flat()
        .filter((entry) => entry !== undefined && entry.family === 'IPv4' && !entry.internal)
        .map((entry) => entry?.address ?? '');
      for (const address of external) {
        assert.equal(await probe(address, a.db.port), 'ECONNREFUSED', `reachable on ${address}`);
      }

      const credentials = JSON.parse(await readFile(clusterPaths(dirA).credentials, 'utf8')) as {
        password: string;
      };
      assert.ok(credentials.password.length >= 32);
      assert.equal(a.db.databaseUrl.includes(credentials.password), true);
      assert.equal(
        a.log.some((line) => line.includes(credentials.password)),
        false,
      );
    },
  );

  test('never touches the workspace database or the workspace .env', TIMEOUT, async () => {
    assert.equal(process.env.DATABASE_URL, SENTINEL_URL);
    assert.equal(a.db.databaseUrl.includes('workspace'), false);
    assert.equal(
      a.log.some((line) => line.includes('workspace:workspace')),
      false,
    );
    assert.equal(a.db.clusterDir.startsWith(workDir), true);
    assert.equal(a.db.logTail().length > 0, true);
  });

  test('two installs are isolated from each other', TIMEOUT, async () => {
    assert.notEqual(a.db.port, b.db.port);
    assert.notEqual(clusterPaths(dirA).cluster, clusterPaths(dirB).cluster);

    const credentialsA = await readFile(clusterPaths(dirA).credentials, 'utf8');
    const credentialsB = await readFile(clusterPaths(dirB).credentials, 'utf8');
    assert.notEqual(credentialsA, credentialsB);

    const crossed = new URL(a.db.databaseUrl);
    crossed.password = new URL(b.db.databaseUrl).password;
    assert.equal(await rejects(crossed.toString()), true);

    await clientA.candidateProfile.create({
      data: { name: 'Only in A', isActive: true, userId: LOCAL_USER.id },
    });
    assert.equal(await clientA.candidateProfile.count(), 1);
    assert.equal(await clientB.candidateProfile.count(), 0);
  });

  test(
    'a restart keeps the data, reuses the credentials and does not re-apply migrations',
    TIMEOUT,
    async () => {
      const credentialsBefore = await readFile(clusterPaths(dirA).credentials, 'utf8');
      const pidFile = join(a.db.clusterDir, 'postmaster.pid');
      assert.ok(existsSync(pidFile));
      const postmasterPid = Number((await readFile(pidFile, 'utf8')).split(/\r?\n/)[0]);

      await clientA.$disconnect();
      await a.db.stop();
      await a.db.stop();

      assert.equal(existsSync(pidFile), false);
      assert.notEqual(await probe('127.0.0.1', portA), 'connected');
      assert.throws(() => process.kill(postmasterPid, 0));
      assert.ok(a.log.some((line) => line.includes('database system is shut down')));

      const second = await start(dirA);
      a = second;
      clientA = createLocalClient(second.db.databaseUrl);

      assert.equal(second.db.freshInstall, false);
      assert.deepEqual(second.db.appliedMigrations, []);
      assert.equal(await readFile(clusterPaths(dirA).credentials, 'utf8'), credentialsBefore);
      assert.equal(second.db.user.id, LOCAL_USER.id);
      assert.equal(second.db.user.createdAt.getTime(), userCreatedAt.getTime());
      assert.equal((await counts(clientA)).users, 1);
      assert.equal(await clientA.candidateProfile.count(), 1);
      assert.equal((await clientA.candidateProfile.findFirstOrThrow()).name, 'Only in A');
      assert.equal(
        second.log.some((line) => /automatic recovery|not properly shut down/.test(line)),
        false,
      );
    },
  );

  test('a second start of the same directory in one process is refused', TIMEOUT, async () => {
    await assert.rejects(start(dirA), /already running in this process/);
    assert.equal(await clientA.candidateProfile.count(), 1);
  });

  test('a stopped database leaves no process or listener behind', TIMEOUT, async () => {
    const port = b.db.port;
    await clientB.$disconnect();
    await b.db.stop();
    assert.notEqual(await probe('127.0.0.1', port), 'connected');
    assert.equal(existsSync(join(b.db.clusterDir, 'postmaster.pid')), false);
    const info = await stat(b.db.clusterDir);
    assert.ok(info.isDirectory());
    b = await start(dirB);
    clientB = createLocalClient(b.db.databaseUrl);
    assert.equal(b.db.freshInstall, false);
  });

  test('each kind of data is deleted without touching the rest', TIMEOUT, async () => {
    const userId = LOCAL_USER.id;
    assert.equal(parseDataSelection([]), null);
    assert.equal(parseDataSelection(['good', 'user']), null);
    assert.deepEqual(parseDataSelection(['good', 'good']), ['good']);

    const profile = await clientB.candidateProfile.create({
      data: { name: 'In B', isActive: true, userId },
    });
    const statuses = ['PASSED', 'REJECTED', 'DISMISSED', 'APPLIED', 'SCORING_PENDING'] as const;
    for (const status of statuses) {
      const postingKey = `LINKEDIN:${status}`;
      const job = await clientB.job.create({
        data: {
          title: status,
          company: 'Lab',
          postings: {
            create: { source: 'LINKEDIN', externalJobId: status, sourceUrl: 'https://a.test' },
          },
          userJobs: { create: { userId, status } },
          scores: {
            create: {
              candidateProfileId: profile.id,
              score: 80,
              decision: 'PASS',
              reason: 'r',
              provider: 'p',
              model: 'm',
              promptVersion: 'v',
            },
          },
          pipelineEvents: { create: { userId, postingKey, type: 'PERSISTED' } },
        },
      });
      await clientB.scrapeQueue.create({
        data: { postingKey, source: 'LINKEDIN', card: {}, status: 'DONE', jobId: job.id },
      });
      await clientB.postingMatch.create({ data: { userId, postingKey } });
      if (status === 'APPLIED' || status === 'PASSED')
        await clientB.applicationAttempt.create({
          data: { userId, jobId: job.id, status: status === 'APPLIED' ? 'SUBMITTED' : 'FAILED' },
        });
    }
    await clientB.scrapeQueue.create({
      data: { postingKey: 'LINKEDIN:card', source: 'LINKEDIN', card: {} },
    });
    await clientB.postingMatch.create({ data: { userId, postingKey: 'LINKEDIN:card' } });
    await clientB.executionRun.create({ data: { trigger: 'MANUAL', userId } });
    await clientB.searchQuery.create({
      data: { name: 'Search', source: 'LINKEDIN', keywords: 'k', userId },
    });
    await clientB.roleCv.create({
      data: { userId, role: 'FRONTEND', sourceFileName: 'a', blocks: [], text: 't' },
    });
    await clientB.profileImport.create({ data: { userId, sourceFileName: 'a', text: 't' } });
    await clientB.approvedAnswer.create({
      data: { userId, key: 'k', question: 'Question', answer: 'Answer' },
    });
    await clientB.applyRecipe.create({ data: { userId, site: 'a.test' } });
    await clientB.userSettings.create({
      data: { userId, autoApply: true, scoringCvRole: 'FRONTEND', answersFile: 'C:/a.md' },
    });

    const state = async () => {
      const settings = await clientB.userSettings.findUniqueOrThrow({ where: { userId } });
      const keys = (rows: { postingKey: string }[]) =>
        [...new Set(rows.map((row) => row.postingKey.replace('LINKEDIN:', '')))].sort().join();
      return {
        jobs: (await clientB.job.findMany())
          .map((job) => job.title)
          .sort()
          .join(),
        scores: await clientB.jobScore.count(),
        queue: keys(await clientB.scrapeQueue.findMany()),
        matches: keys(await clientB.postingMatch.findMany()),
        events: await clientB.pipelineEvent.count(),
        applications: await clientB.applicationAttempt.count(),
        runs: await clientB.executionRun.count(),
        searches: await clientB.searchQuery.count(),
        cvs: (await clientB.roleCv.count()) + (await clientB.profileImport.count()),
        answers: (await clientB.approvedAnswer.count()) + (await clientB.applyRecipe.count()),
        profiles: await clientB.candidateProfile.count(),
        autoApply: settings.autoApply,
        pinned: settings.scoringCvRole,
        file: settings.answersFile,
      };
    };

    let expected = await state();
    const remove = async (
      part: Parameters<typeof deleteLocalData>[1][number],
      change: Partial<typeof expected>,
    ) => {
      await clientB.userSettings.update({ where: { userId }, data: { autoApply: true } });
      await deleteLocalData(b.db.databaseUrl, [part]);
      expected = { ...expected, autoApply: true, ...change };
      assert.deepEqual(await state(), expected, part);
    };
    const all = 'APPLIED,DISMISSED,PASSED,REJECTED,SCORING_PENDING';
    assert.equal(expected.jobs, all);
    assert.equal(expected.queue, `${all},card`);

    await remove('cvs', { cvs: 0, pinned: null });
    await remove('answers', { answers: 0, file: null });
    await remove('searches', { searches: 0 });
    const good = 'APPLIED,DISMISSED,REJECTED,SCORING_PENDING';
    await remove('good', {
      jobs: good,
      queue: `${good},card`,
      matches: `${good},card`,
      scores: 4,
      events: 4,
      applications: 1,
      autoApply: false,
    });
    const rejected = 'APPLIED,SCORING_PENDING';
    await remove('rejected', {
      jobs: rejected,
      queue: `${rejected},card`,
      matches: `${rejected},card`,
      scores: 2,
      events: 2,
      autoApply: false,
    });
    await remove('waiting', {
      jobs: 'APPLIED',
      queue: 'APPLIED',
      matches: 'APPLIED',
      scores: 1,
      events: 0,
      runs: 0,
    });
    await remove('applied', {
      jobs: '',
      queue: '',
      matches: '',
      scores: 0,
      applications: 0,
      autoApply: false,
    });
  });

  test('deleting the data leaves the database as a fresh install', TIMEOUT, async () => {
    const userId = LOCAL_USER.id;
    const job = await clientB.job.create({
      data: {
        title: 'Engineer',
        company: 'Lab',
        postings: {
          create: { source: 'LINKEDIN', externalJobId: '1', sourceUrl: 'https://a.test' },
        },
        userJobs: { create: { userId, status: 'PASSED' } },
        applications: { create: { userId, status: 'SUBMITTING' } },
      },
    });
    await clientB.executionRun.create({ data: { trigger: 'MANUAL' } });
    await clientB.scrapeQueue.create({
      data: { postingKey: 'LINKEDIN:1', source: 'LINKEDIN', card: {} },
    });
    await clientB.approvedAnswer.create({
      data: { userId, key: 'k', question: 'Question', answer: 'Answer' },
    });
    await clientB.atsCompany.create({ data: { provider: 'LEVER', slug: 'lab', name: 'Lab' } });

    await assert.rejects(assertNothingSending(b.db.databaseUrl), ApplicationSending);
    await clientB.applicationAttempt.updateMany({ data: { status: 'SUBMITTED' } });
    await assertNothingSending(b.db.databaseUrl);
    assert.equal(await clientB.job.count({ where: { id: job.id } }), 1);

    await resetLocalData(b.db.databaseUrl);

    const tables = await clientB.$queryRaw<{ name: string }[]>`
      SELECT quote_ident(tablename) AS name FROM pg_tables WHERE schemaname = 'public'`;
    const filled: string[] = [];
    for (const { name } of tables) {
      const rows = await clientB.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM ${name} LIMIT 1`);
      if (rows.length > 0) filled.push(name);
    }
    assert.deepEqual(filled.sort(), ['"user"', '_prisma_migrations']);
    assert.equal((await clientB.user.findFirstOrThrow()).id, userId);

    await clientB.$disconnect();
    await b.db.stop();
    b = await start(dirB);
    clientB = createLocalClient(b.db.databaseUrl);
    assert.deepEqual(b.db.appliedMigrations, []);
  });
});

describe('migration runner', () => {
  let workDir = '';
  let started: Started;
  let client: PrismaClient;
  let migrations = '';

  before(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'jobs-finder-local-migrations-'));
    migrations = join(workDir, 'migrations');
    await mkdir(join(migrations, '20260101000000_first'), { recursive: true });
    await writeFile(
      join(migrations, '20260101000000_first', 'migration.sql'),
      'CREATE TABLE "t_first" ("id" TEXT PRIMARY KEY);\nINSERT INTO "t_first" VALUES (\'a\');\n',
    );
    started = await start(join(workDir, 'data'));
    client = createLocalClient(started.db.databaseUrl);
  });

  after(async () => {
    await client?.$disconnect().catch(() => undefined);
    await started?.db.stop();
    if (workDir) await rm(workDir, { recursive: true, force: true });
  });

  test(
    'applies once and reports already applied migrations on a second pass',
    TIMEOUT,
    async () => {
      const first = await applyMigrations(client, migrations);
      assert.deepEqual(first, { applied: ['20260101000000_first'], alreadyApplied: [] });
      const again = await applyMigrations(client, migrations);
      assert.deepEqual(again, { applied: [], alreadyApplied: ['20260101000000_first'] });
      const rows = await client.$queryRawUnsafe<{ count: bigint }[]>(
        'SELECT count(*) FROM "t_first"',
      );
      assert.equal(Number(rows[0]?.count), 1);
    },
  );

  test('a failing migration rolls back and is not recorded', TIMEOUT, async () => {
    await mkdir(join(migrations, '20260102000000_broken'), { recursive: true });
    await writeFile(
      join(migrations, '20260102000000_broken', 'migration.sql'),
      'CREATE TABLE "t_broken" ("id" TEXT);\nSELECT * FROM "missing_table";\n',
    );
    await assert.rejects(applyMigrations(client, migrations));
    const tables = await client.$queryRawUnsafe<{ name: string }[]>(
      `SELECT table_name AS name FROM information_schema.tables WHERE table_name = 't_broken'`,
    );
    assert.equal(tables.length, 0);
    const rows = await client.$queryRawUnsafe<{ name: string }[]>(
      `SELECT migration_name AS name FROM "_prisma_migrations" WHERE migration_name = '20260102000000_broken'`,
    );
    assert.equal(rows.length, 0);
  });

  test('a migration edited after it was applied is rejected', TIMEOUT, async () => {
    await rm(join(migrations, '20260102000000_broken'), { recursive: true, force: true });
    await writeFile(
      join(migrations, '20260101000000_first', 'migration.sql'),
      'CREATE TABLE "t_first" ("id" TEXT PRIMARY KEY, "extra" TEXT);\n',
    );
    await assert.rejects(
      applyMigrations(client, migrations),
      /20260101000000_first changed after it was applied/,
    );
  });
});

describe('existing surface is preserved', () => {
  test('the main entry does not load the embedded database', async () => {
    const entry = await readFile(join(PACKAGE_ROOT, 'src', 'index.ts'), 'utf8');
    assert.equal(entry.includes('./local'), false);
    assert.equal(entry.includes('embedded-postgres'), false);
    const manifest = JSON.parse(await readFile(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
      exports: Record<string, string>;
    };
    assert.equal(manifest.exports['.'], './src/index.ts');
    assert.equal(manifest.exports['./local'], './src/local/index.ts');
  });
});
