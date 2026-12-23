import assert from 'node:assert/strict';
import { beforeEach, it } from 'node:test';
import { signIn, world } from '../test-support';

type Where = Record<string, unknown>;
const updates: { where: Where; data: Where }[] = [];
const upserts: { where: Where; update: Where }[] = [];

beforeEach(() => {
  signIn('one');
  updates.length = 0;
  upserts.length = 0;
  world.prisma = {
    roleCv: {
      count: async ({ where }: { where: Where }) =>
        where.userId === 'one' && where.role === 'FRONTEND' ? 1 : 0,
    },
    userJob: {
      updateMany: async (args: { where: Where; data: Where }) => {
        updates.push(args);
        return { count: args.where.userId === 'one' && args.where.jobId === 'scored' ? 1 : 0 };
      },
    },
    userSettings: {
      upsert: async (args: { where: Where; update: Where }) => {
        upserts.push(args);
        return {};
      },
    },
  };
});

it('scores a job again only with a CV its owner has', async () => {
  const { rescoreWithCv } = await import('./actions');
  assert.equal((await rescoreWithCv('scored', 'BACKEND')).ok, false);
  assert.equal((await rescoreWithCv('scored', 'NOPE')).ok, false);
  assert.equal(updates.length, 0);

  assert.deepEqual(await rescoreWithCv('scored', 'FRONTEND'), { ok: true });
  assert.deepEqual(await rescoreWithCv('scored', null), { ok: true });
  assert.deepEqual(
    updates.map(({ data }) => [data.cvRole, data.status]),
    [
      ['FRONTEND', 'DISCOVERED'],
      [null, 'DISCOVERED'],
    ],
  );
  assert.deepEqual(updates[0]?.where, {
    userId: 'one',
    jobId: 'scored',
    deletedAt: null,
    status: { in: ['PASSED', 'REJECTED'] },
  });
  assert.equal((await rescoreWithCv('waiting', 'FRONTEND')).ok, false);

  signIn('two');
  assert.equal((await rescoreWithCv('scored', 'FRONTEND')).ok, false);
  assert.equal((await rescoreWithCv('scored', null)).ok, false);
});

it('fixes one CV for every job only if the user has it', async () => {
  const { setScoringCvRole } = await import('./actions');
  assert.equal((await setScoringCvRole('BACKEND')).ok, false);
  assert.equal(upserts.length, 0);
  assert.deepEqual(await setScoringCvRole('FRONTEND'), { ok: true });
  assert.equal(upserts[0]?.update.scoringCvRole, 'FRONTEND');
  assert.deepEqual(await setScoringCvRole(null), { ok: true });
  assert.equal(upserts[1]?.update.scoringCvRole, null);
});

function rolesWorld(status = 'ACCEPTED') {
  const state = {
    settings: { targetRoles: [] as string[], scoringCvRole: 'QA' as string | null },
    cvs: ['FRONTEND', 'BACKEND', 'QA'],
    preferredRoles: ['Frontend Engineer', 'Backend Engineer', 'Design Engineer'],
    imports: [] as Where[],
  };
  const db = {
    userSettings: {
      findUnique: async () => state.settings,
      upsert: async ({ update }: { update: Where }) => Object.assign(state.settings, update),
    },
    roleCv: {
      findMany: async () => state.cvs.map((role) => ({ role })),
      deleteMany: async ({ where }: { where: { userId: string; role: { notIn: string[] } } }) => {
        assert.equal(where.userId, 'one');
        state.cvs = state.cvs.filter((role) => where.role.notIn.includes(role));
      },
    },
    candidateProfile: {
      findFirst: async () => ({ id: 'profile', preferredRoles: state.preferredRoles }),
      update: async ({ data }: { data: { preferredRoles: string[] } }) => {
        state.preferredRoles = data.preferredRoles;
      },
    },
    profileImport: {
      findFirst: async () => ({
        status,
        sourceFileName: 'cv.pdf',
        text: 'CV',
        roleNotes: [{ role: 'AI', supported: false, reason: 'No AI work.' }],
      }),
      create: async ({ data }: { data: Where }) => ({ id: `import-${state.imports.push(data)}` }),
    },
  };
  world.prisma = { ...db, $transaction: async (run: (tx: typeof db) => unknown) => run(db) };
  return state;
}

it('drops the CVs of positions the user does not want without reading the CV again', async () => {
  const { saveTargetRoles } = await import('./actions');
  const state = rolesWorld();
  assert.deepEqual(await saveTargetRoles(['FRONTEND', 'AI']), { ok: true, importId: null });
  assert.deepEqual(state.cvs, ['FRONTEND']);
  assert.deepEqual(state.settings, { targetRoles: ['FRONTEND', 'AI'], scoringCvRole: null });
  assert.deepEqual(state.preferredRoles, ['Frontend Engineer', 'Design Engineer', 'AI Engineer']);
  assert.equal(state.imports.length, 0);
});

it('reads the CV again only for a position it has not judged', async () => {
  const { saveTargetRoles } = await import('./actions');
  const state = rolesWorld();
  assert.deepEqual(await saveTargetRoles(['FRONTEND', 'MOBILE']), {
    ok: true,
    importId: 'import-1',
  });
  assert.deepEqual(state.imports, [{ userId: 'one', sourceFileName: 'cv.pdf', text: 'CV' }]);
});

it('changes nothing without a valid position or while the CV is being read', async () => {
  const { saveTargetRoles } = await import('./actions');
  const state = rolesWorld('IN_PROGRESS');
  for (const value of [[], ['NOPE'], null, ['FRONTEND']]) {
    assert.equal((await saveTargetRoles(value)).ok, false);
  }
  assert.equal(state.cvs.length, 3);
});
