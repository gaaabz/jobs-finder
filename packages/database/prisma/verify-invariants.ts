import { loadWorkspaceEnv, prisma, type TransactionClient } from '../src/index';

loadWorkspaceEnv();

/**
 * Proves the database-level invariants actually reject bad writes.
 *
 * A constraint that was never tested against the write it is supposed to block is a
 * constraint you only believe in. Every case here MUST be rejected, and rejected for the
 * RIGHT reason — a case that fails because the connection dropped proves nothing, and
 * counting it as a pass would make this whole file a comfortable lie.
 *
 * Each case runs inside a transaction that always rolls back, so the database is left
 * exactly as it was found.
 */

/** Which constraint is expected to do the rejecting. */
type Expected = 'check' | 'unique';

interface Case {
  name: string;
  expect: Expected;
  run: (tx: TransactionClient) => Promise<unknown>;
}

/** Sentinel used to abort a transaction after the write under test wrongly succeeded. */
const ROLLBACK = new Error('__rollback__');

/** Postgres SQLSTATE 23514 is a CHECK violation; Prisma surfaces P2002 for unique ones. */
function matchesExpected(message: string, expected: Expected): boolean {
  if (expected === 'check') return message.includes('23514');
  return message.includes('Unique constraint failed') || message.includes('P2002');
}

type Result = 'held' | 'accepted' | 'wrong-reason';

async function check(testCase: Case): Promise<Result> {
  try {
    await prisma.$transaction(async (tx) => {
      await testCase.run(tx);
      throw ROLLBACK;
    });
    console.log(`  FAIL  ${testCase.name} — the write was ACCEPTED`);
    return 'accepted';
  } catch (error) {
    if (error === ROLLBACK) {
      console.log(`  FAIL  ${testCase.name} — the write was ACCEPTED`);
      return 'accepted';
    }

    const message = error instanceof Error ? error.message.replace(/\s+/g, ' ') : String(error);

    // Rejected, but by something other than the constraint under test. Reporting this as
    // a pass is exactly how a broken verification survives for months.
    if (!matchesExpected(message, testCase.expect)) {
      console.log(
        `  FAIL  ${testCase.name} — rejected, but not by a ${testCase.expect} constraint`,
      );
      console.log(`        got: ${message.slice(0, 160)}`);
      return 'wrong-reason';
    }

    console.log(`  ok    ${testCase.name} (${testCase.expect} constraint)`);
    return 'held';
  }
}

async function main(): Promise<void> {
  console.log('Verifying database invariants — every case below MUST be rejected.\n');

  const job = await prisma.job.create({
    data: { title: 'Invariant probe', company: 'probe', status: 'DISCOVERED' },
  });
  const profile = await prisma.candidateProfile.findFirstOrThrow({ where: { isActive: true } });

  const cases: Case[] = [
    {
      name: 'a second active CandidateProfile',
      expect: 'unique',
      run: (tx) =>
        tx.candidateProfile.create({
          data: {
            name: 'Second active profile',
            isActive: true,
            skills: {},
            userId: profile.userId,
          },
        }),
    },
    {
      name: 'an AppSettings row with an id other than "singleton"',
      expect: 'check',
      run: (tx) => tx.appSettings.create({ data: { id: 'not-singleton' } }),
    },
    {
      name: 'a Job that is its own potential duplicate',
      expect: 'check',
      run: (tx) =>
        tx.job.update({ where: { id: job.id }, data: { potentialDuplicateOfId: job.id } }),
    },
    {
      name: 'a Job score above 100',
      expect: 'check',
      run: (tx) => tx.job.update({ where: { id: job.id }, data: { score: 101 } }),
    },
    {
      name: 'a JobScore below 0',
      expect: 'check',
      run: (tx) =>
        tx.jobScore.create({
          data: {
            jobId: job.id,
            candidateProfileId: profile.id,
            score: -1,
            decision: 'REJECT',
            reason: 'probe',
            provider: 'probe',
            model: 'probe',
            promptVersion: 'v0',
          },
        }),
    },
    {
      name: 'a minimumScore above 100',
      expect: 'check',
      run: (tx) =>
        tx.appSettings.update({ where: { id: 'singleton' }, data: { minimumScore: 101 } }),
    },
    {
      name: 'two primary postings on the same Job',
      expect: 'unique',
      run: async (tx) => {
        await tx.jobPosting.create({
          data: {
            jobId: job.id,
            source: 'LINKEDIN',
            externalJobId: 'probe-1',
            sourceUrl: 'https://example.invalid/1',
            isPrimary: true,
          },
        });
        return tx.jobPosting.create({
          data: {
            jobId: job.id,
            source: 'LINKEDIN',
            externalJobId: 'probe-2',
            sourceUrl: 'https://example.invalid/2',
            isPrimary: true,
          },
        });
      },
    },
    {
      name: 'the same posting ingested twice (source + externalJobId)',
      expect: 'unique',
      run: async (tx) => {
        await tx.jobPosting.create({
          data: {
            jobId: job.id,
            source: 'LINKEDIN',
            externalJobId: 'probe-dup',
            sourceUrl: 'https://example.invalid/dup',
          },
        });
        return tx.jobPosting.create({
          data: {
            jobId: job.id,
            source: 'LINKEDIN',
            externalJobId: 'probe-dup',
            sourceUrl: 'https://example.invalid/dup-again',
          },
        });
      },
    },
  ];

  const results: Result[] = [];
  for (const testCase of cases) {
    results.push(await check(testCase));
  }

  await prisma.job.delete({ where: { id: job.id } });

  // Nothing should survive the rollbacks. If anything did, the transaction wrapper is
  // not doing its job and every result above is suspect.
  const leaked = await prisma.jobPosting.count({
    where: { externalJobId: { in: ['probe-1', 'probe-2', 'probe-dup'] } },
  });
  const leakedProfiles = await prisma.candidateProfile.count({
    where: { name: 'Second active profile' },
  });

  const held = results.filter((result) => result === 'held').length;
  console.log(`\n${held}/${results.length} invariants hold.`);
  console.log(`Rows leaked past the rollbacks: ${leaked + leakedProfiles} (must be 0)`);

  if (held !== results.length || leaked + leakedProfiles > 0) process.exitCode = 1;
}

main()
  .catch((error: unknown) => {
    console.error('Verification failed to run:', error);
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
