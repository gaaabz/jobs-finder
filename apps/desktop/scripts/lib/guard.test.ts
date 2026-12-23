import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { preserveBytes } from './guard';

async function scratch(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'jf-guard-'));
}

test('restores the exact original bytes when the action rewrites the file', async () => {
  const dir = await scratch();
  try {
    const file = join(dir, 'next-env.d.ts');
    const original = Buffer.from('/// <reference types="next" />\r\n// no trailing newline');
    await writeFile(file, original);
    await preserveBytes(file, async () => {
      await writeFile(
        file,
        '/// <reference types="next" />\nimport "./.next/types/routes.d.ts";\n',
      );
    });
    assert.ok((await readFile(file)).equals(original));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('restores the original bytes when the action throws and rethrows the error', async () => {
  const dir = await scratch();
  try {
    const file = join(dir, 'next-env.d.ts');
    const original = Buffer.from('original');
    await writeFile(file, original);
    await assert.rejects(
      preserveBytes(file, async () => {
        await writeFile(file, 'changed');
        throw new Error('build failed');
      }),
      /build failed/,
    );
    assert.ok((await readFile(file)).equals(original));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('leaves an untouched file alone and returns the action result', async () => {
  const dir = await scratch();
  try {
    const file = join(dir, 'next-env.d.ts');
    await writeFile(file, 'same');
    const result = await preserveBytes(file, async () => 42);
    assert.equal(result, 42);
    assert.equal(await readFile(file, 'utf8'), 'same');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('refuses to run when the guarded file does not exist', async () => {
  const dir = await scratch();
  try {
    let ran = false;
    await assert.rejects(
      preserveBytes(join(dir, 'missing.d.ts'), async () => {
        ran = true;
      }),
      /missing\.d\.ts/,
    );
    assert.equal(ran, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
