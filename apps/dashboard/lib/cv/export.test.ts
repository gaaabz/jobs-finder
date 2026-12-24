import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signIn, world } from '../test-support';

const blocks = [
  { kind: 'h1', runs: [{ text: 'Engineer' }] },
  { kind: 'p', runs: [{ text: '<script>alert(1)</script> SQL & Rust' }] },
  { kind: 'li', runs: [{ text: 'Keep', bold: true }] },
];

test('only the owner on desktop can export one of their role CVs, escaped', async () => {
  process.env.JOBS_FINDER_DESKTOP = '1';
  const findUnique = async ({
    where,
  }: {
    where: { userId_role: { userId: string; role: string } };
  }) =>
    where.userId_role.userId === 'owner' && where.userId_role.role === 'FRONTEND'
      ? { blocks }
      : null;
  world.prisma.roleCv = { findUnique };
  world.prisma.savedSkill = { findMany: async () => [] };
  signIn('owner');
  const { GET } = await import('../../app/api/desktop/cv/route');
  const get = async (status: number, query: string) => {
    const response = await GET(new Request(`http://localhost/api/desktop/cv?${query}`));
    assert.equal(response.status, status);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    const body = await response.text();
    if (status !== 200) assert.equal(body, '');
    return { response, body };
  };

  const { response, body } = await get(200, 'role=FRONTEND');
  assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  assert.match(body, /<h1>Engineer<\/h1>/);
  assert.match(body, /&lt;script&gt;alert\(1\)&lt;\/script&gt; SQL &amp; Rust/);
  assert.match(body, /<strong>Keep<\/strong>/);
  assert.doesNotMatch(body, /<script/);

  await get(404, 'role=BACKEND');
  await get(404, 'role=UNKNOWN');
  await get(404, 'role=FRONTEND&path=output');
  await get(404, '');
  signIn('other');
  await get(404, 'role=FRONTEND');
  world.user = null;
  await get(401, 'role=FRONTEND');
  signIn('owner');
  process.env.JOBS_FINDER_DESKTOP = '0';
  await get(404, 'role=FRONTEND');
});
