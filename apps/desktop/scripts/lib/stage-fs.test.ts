import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { auditTree, copyTree, isForbiddenName } from './stage-fs';

async function scratch(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'jf-stage-'));
}

async function tryLink(target: string, path: string, type: 'file' | 'dir'): Promise<boolean> {
  try {
    await symlink(target, path, type === 'dir' ? 'junction' : 'file');
    return true;
  } catch {
    return false;
  }
}

test('forbidden names cover environment files, credentials and private keys', () => {
  for (const name of [
    '.env',
    '.env.local',
    '.env.production',
    '.git',
    '.npmrc',
    '.netrc',
    'id_rsa',
    'server.pem',
    'server.key',
    'bundle.p12',
    'credentials.json',
    '.claude',
    '.agents',
  ]) {
    assert.equal(isForbiddenName(name), true, name);
  }
  for (const name of ['package.json', 'server.js', 'environment.js', 'keys.ts', 'migration.sql']) {
    assert.equal(isForbiddenName(name), false, name);
  }
});

test('copyTree copies allowed files, skips forbidden names and honours the extra filter', async () => {
  const dir = await scratch();
  try {
    const src = join(dir, 'src');
    const dest = join(dir, 'dest');
    await mkdir(join(src, 'nested'), { recursive: true });
    await writeFile(join(src, 'a.txt'), 'a');
    await writeFile(join(src, '.env'), 'SECRET=1');
    await writeFile(join(src, 'nested', 'b.txt'), 'b');
    await writeFile(join(src, 'nested', 'skip.log'), 'x');
    await writeFile(join(src, 'nested', 'id_rsa'), 'key');
    const stats = await copyTree(src, dest, { skip: (rel) => rel.endsWith('.log') });
    assert.equal(await readFile(join(dest, 'a.txt'), 'utf8'), 'a');
    assert.equal(await readFile(join(dest, 'nested', 'b.txt'), 'utf8'), 'b');
    assert.deepEqual(await auditTree(dest), []);
    assert.equal(stats.files, 2);
    await assert.rejects(readFile(join(dest, '.env')));
    await assert.rejects(readFile(join(dest, 'nested', 'skip.log')));
    await assert.rejects(readFile(join(dest, 'nested', 'id_rsa')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('copyTree writes real files for symlinks and survives symlink cycles', async (t) => {
  const dir = await scratch();
  try {
    const src = join(dir, 'src');
    const dest = join(dir, 'dest');
    await mkdir(join(src, 'real'), { recursive: true });
    await writeFile(join(src, 'real', 'data.txt'), 'payload');
    const fileLinked = await tryLink(
      join(src, 'real', 'data.txt'),
      join(src, 'file-link.txt'),
      'file',
    );
    const dirLinked = await tryLink(join(src, 'real'), join(src, 'dir-link'), 'dir');
    const cycleLinked = await tryLink(src, join(src, 'real', 'loop'), 'dir');
    if (!fileLinked && !dirLinked && !cycleLinked) {
      t.skip('symlinks are not permitted on this host');
      return;
    }
    await copyTree(src, dest, {});
    if (fileLinked) assert.equal(await readFile(join(dest, 'file-link.txt'), 'utf8'), 'payload');
    if (dirLinked)
      assert.equal(await readFile(join(dest, 'dir-link', 'data.txt'), 'utf8'), 'payload');
    assert.deepEqual(await auditTree(dest), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('auditTree reports forbidden names and symlinks', async (t) => {
  const dir = await scratch();
  try {
    await mkdir(join(dir, 'deep'), { recursive: true });
    await writeFile(join(dir, 'deep', '.env.local'), 'SECRET=1');
    await writeFile(join(dir, 'ok.txt'), 'ok');
    const linked = await tryLink(join(dir, 'ok.txt'), join(dir, 'link.txt'), 'file');
    const findings = await auditTree(dir);
    assert.ok(findings.some((f) => f.reason === 'forbidden-name' && f.path.endsWith('.env.local')));
    if (linked)
      assert.ok(findings.some((f) => f.reason === 'symlink' && f.path.endsWith('link.txt')));
    else t.diagnostic('symlinks are not permitted on this host');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
