import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { collectRuntimePackages, installPackages } from './closure';

async function scratch(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'jf-closure-'));
}

async function pkg(
  root: string,
  name: string,
  manifest: Record<string, unknown>,
  files: Record<string, string> = {},
): Promise<void> {
  const dir = join(root, 'node_modules', ...name.split('/'));
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', ...manifest }),
  );
  for (const [file, content] of Object.entries(files)) await writeFile(join(dir, file), content);
}

test('collects dependencies and optional dependencies transitively, skipping missing optionals', async () => {
  const dir = await scratch();
  try {
    await pkg(dir, 'root-pkg', {
      dependencies: { child: '^1.0.0' },
      optionalDependencies: { '@scope/present': '^1.0.0', '@scope/absent': '^1.0.0' },
    });
    await pkg(dir, 'child', { dependencies: { leaf: '^1.0.0' } });
    await pkg(dir, 'leaf', {});
    await pkg(dir, '@scope/present', {});
    const found = collectRuntimePackages(['root-pkg'], dir);
    assert.deepEqual(found.map((p) => p.name).sort(), [
      '@scope/present',
      'child',
      'leaf',
      'root-pkg',
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('fails when a required dependency cannot be resolved', async () => {
  const dir = await scratch();
  try {
    await pkg(dir, 'root-pkg', { dependencies: { gone: '^1.0.0' } });
    assert.throws(() => collectRuntimePackages(['root-pkg'], dir), /gone/);
    assert.throws(() => collectRuntimePackages(['nope'], dir), /nope/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('installPackages copies each package once into a flat node_modules without forbidden files', async () => {
  const dir = await scratch();
  try {
    await pkg(dir, 'a', { dependencies: { b: '1.0.0' } }, { 'index.js': 'a', '.env': 'SECRET=1' });
    await pkg(dir, 'b', {}, { 'index.js': 'b' });
    const target = join(dir, 'out', 'node_modules');
    await installPackages(collectRuntimePackages(['a'], dir), target);
    assert.equal(await readFile(join(target, 'a', 'index.js'), 'utf8'), 'a');
    assert.equal(await readFile(join(target, 'b', 'index.js'), 'utf8'), 'b');
    await assert.rejects(readFile(join(target, 'a', '.env')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('installPackages rejects two versions of the same package', async () => {
  await assert.rejects(
    installPackages(
      [
        { name: 'dup', version: '1.0.0', dir: '/unused/one' },
        { name: 'dup', version: '2.0.0', dir: '/unused/two' },
      ],
      join(tmpdir(), 'jf-closure-never'),
    ),
    /dup/,
  );
});
