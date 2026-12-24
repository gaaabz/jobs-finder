import assert from 'node:assert/strict';
import { beforeEach, it } from 'node:test';
import { signIn, world } from '../test-support';

type Row = Record<string, unknown> & { id: string; userId: string; name: string };
type Where = { id?: string; userId: string; name?: { equals: string } };

let rows: Row[] = [];
const blocks = [{ kind: 'h3', runs: [{ text: 'Acme, 2022' }] }];
const matches = (row: Row, where: Where) =>
  row.userId === where.userId &&
  (where.id === undefined || row.id === where.id) &&
  (where.name === undefined || row.name.toLowerCase() === where.name.equals.toLowerCase());

beforeEach(() => {
  signIn('one');
  rows = [];
  world.prisma = {
    roleCv: {
      findMany: async ({ where }: { where: { userId: string; role: { in: string[] } } }) =>
        ['FRONTEND', 'BACKEND']
          .filter((role) => where.userId === 'one' && where.role.in.includes(role))
          .map((role) => ({ role, blocks })),
    },
    savedSkill: {
      findFirst: async ({ where }: { where: Where }) =>
        rows.find((row) => matches(row, where)) ?? null,
      create: async ({ data }: { data: Omit<Row, 'id'> }) =>
        rows.push({ ...data, id: `s${rows.length + 1}` } as Row),
      updateMany: async ({ where, data }: { where: Where; data: object }) => {
        const found = rows.filter((row) => matches(row, where));
        for (const row of found) Object.assign(row, data);
        return { count: found.length };
      },
      deleteMany: async ({ where }: { where: Where }) => {
        rows = rows.filter((row) => !matches(row, where));
      },
    },
  };
});

const inCv = {
  name: ' shadcn/ui ',
  roles: ['FRONTEND'],
  entry: 'Acme, 2022',
  detail: 'Moved the UI\nto shadcn/ui.',
};

it('saves a skill into the chosen CV, and adding it again updates it', async () => {
  const { saveSkill } = await import('./actions');
  assert.deepEqual(await saveSkill(inCv), { ok: true });
  assert.deepEqual(rows[0], {
    id: 's1',
    userId: 'one',
    name: 'shadcn/ui',
    roles: ['FRONTEND'],
    entry: 'Acme, 2022',
    detail: 'Moved the UI to shadcn/ui.',
    status: 'IN_CV',
  });
  assert.deepEqual(await saveSkill({ name: 'Shadcn/UI', roles: [], entry: 'Acme, 2022' }), {
    ok: true,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.status, 'SAVED');
  assert.equal(rows[0]?.entry, null, 'a skill outside the CV keeps no job');
});

it('refuses a blank skill, a CV or a job the user does not have, and a job without a line', async () => {
  const { saveSkill } = await import('./actions');
  for (const bad of [
    null,
    { ...inCv, name: '  ' },
    { ...inCv, name: 'x'.repeat(61) },
    { ...inCv, roles: ['QA'] },
    { ...inCv, entry: 'Globex' },
    { ...inCv, detail: ' ' },
    { ...inCv, id: 'missing' },
  ]) {
    assert.equal((await saveSkill(bad)).ok, false, JSON.stringify(bad));
  }
  assert.equal(rows.length, 0);
});

it('never touches the skills of another user', async () => {
  const { leaveSkillOut, removeSkill, saveSkill } = await import('./actions');
  await saveSkill(inCv);
  signIn('two');
  await leaveSkillOut('s1');
  await removeSkill('s1');
  assert.equal((await saveSkill({ id: 's1', name: 'Stolen', roles: [] })).ok, false);
  assert.equal(rows[0]?.name, 'shadcn/ui');
  assert.equal(rows[0]?.status, 'IN_CV');

  signIn('one');
  await leaveSkillOut('s1');
  assert.equal(rows[0]?.status, 'SAVED');
  await removeSkill('s1');
  assert.equal(rows.length, 0);
});
