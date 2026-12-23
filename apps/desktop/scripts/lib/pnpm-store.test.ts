import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { placeStore, readStore } from './pnpm-store';
import { auditTree } from './stage-fs';

async function realPackage(
  store: string,
  id: string,
  name: string,
  version: string,
): Promise<string> {
  const dir = join(store, id, 'node_modules', ...name.split('/'));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name, version }));
  await writeFile(join(dir, 'index.js'), `module.exports = '${name}@${version}';`);
  return dir;
}

async function link(store: string, id: string, name: string, targetId: string): Promise<boolean> {
  const from = join(store, id, 'node_modules', ...name.split('/'));
  await mkdir(join(from, '..'), { recursive: true });
  try {
    await symlink(join(store, targetId, 'node_modules', ...name.split('/')), from, 'junction');
    return true;
  } catch {
    return false;
  }
}

test('places each package once at the top and nests only conflicting versions', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'jf-pnpm-'));
  try {
    const store = join(dir, '.pnpm');
    await realPackage(store, 'a@1.0.0', 'a', '1.0.0');
    await realPackage(store, 'b@1.0.0', 'b', '1.0.0');
    await realPackage(store, 'c@1.0.0', 'c', '1.0.0');
    await realPackage(store, 'c@2.0.0', 'c', '2.0.0');
    await realPackage(store, '@s+d@1.0.0', '@s/d', '1.0.0');
    const linked =
      (await link(store, 'a@1.0.0', 'b', 'b@1.0.0')) &&
      (await link(store, 'a@1.0.0', 'c', 'c@2.0.0')) &&
      (await link(store, 'b@1.0.0', 'c', 'c@1.0.0')) &&
      (await link(store, 'b@1.0.0', '@s/d', '@s+d@1.0.0'));
    if (!linked) {
      t.skip('symlinks are not permitted on this host');
      return;
    }

    const target = join(dir, 'out', 'node_modules');
    await placeStore(readStore(store), target, []);

    const version = async (path: string): Promise<string> =>
      (JSON.parse(await readFile(join(path, 'package.json'), 'utf8')) as { version: string })
        .version;
    assert.equal(await version(join(target, 'a')), '1.0.0');
    assert.equal(await version(join(target, 'b')), '1.0.0');
    assert.equal(await version(join(target, 'c')), '1.0.0');
    assert.equal(await version(join(target, '@s', 'd')), '1.0.0');
    assert.equal(await version(join(target, 'a', 'node_modules', 'c')), '2.0.0');
    await assert.rejects(readFile(join(target, 'b', 'node_modules', 'c', 'package.json')));
    assert.deepEqual(await auditTree(join(dir, 'out')), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('extra destinations receive a package with the same nesting rules', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'jf-pnpm-'));
  try {
    const store = join(dir, '.pnpm');
    await realPackage(store, 'c@1.0.0', 'c', '1.0.0');
    await realPackage(store, 'c@2.0.0', 'c', '2.0.0');
    await realPackage(store, 'a@1.0.0', 'a', '1.0.0');
    if (!(await link(store, 'a@1.0.0', 'c', 'c@2.0.0'))) {
      t.skip('symlinks are not permitted on this host');
      return;
    }
    const target = join(dir, 'out', 'node_modules');
    const alias = join(dir, 'out', 'alias-a');
    const parsed = readStore(store);
    const sourceA = [...parsed.values()].find((pkg) => pkg.name === 'a');
    assert.ok(sourceA);
    await placeStore(parsed, target, [{ destination: alias, source: sourceA.dir }]);
    assert.equal(await readFile(join(alias, 'index.js'), 'utf8'), "module.exports = 'a@1.0.0';");
    assert.equal(
      (
        JSON.parse(await readFile(join(alias, 'node_modules', 'c', 'package.json'), 'utf8')) as {
          version: string;
        }
      ).version,
      '2.0.0',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
