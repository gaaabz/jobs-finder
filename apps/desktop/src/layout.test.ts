import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { resolveLayout } from './layout';

test('layout is derived from the bundle location with no other input', () => {
  const root = join(process.cwd(), 'fixture-app');
  const layout = resolveLayout(pathToFileURL(join(root, 'dist', 'main.mjs')).href);
  assert.equal(layout.root, root);
  assert.equal(layout.serverEntry, join(root, 'server', 'apps', 'dashboard', 'server.js'));
  assert.equal(layout.harnessLauncher, join(root, 'harness', 'launcher.mjs'));
  assert.equal(layout.migrationsDir, join(root, 'migrations'));
});
