import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertNativeTarget, packagedAppDir, packagedExecutable } from './targets';

const RELEASE = join('release-root');

test('executables and app directories follow each platform layout', () => {
  assert.equal(
    packagedExecutable('win32', 'x64', RELEASE),
    join(RELEASE, 'Jobs Finder-win32-x64', 'Jobs Finder.exe'),
  );
  assert.equal(
    packagedExecutable('darwin', 'arm64', RELEASE),
    join(
      RELEASE,
      'Jobs Finder-darwin-arm64',
      'Jobs Finder.app',
      'Contents',
      'MacOS',
      'Jobs Finder',
    ),
  );
  assert.equal(
    packagedExecutable('linux', 'x64', RELEASE),
    join(RELEASE, 'Jobs Finder-linux-x64', 'Jobs Finder'),
  );
  assert.equal(
    packagedAppDir('darwin', 'x64', RELEASE),
    join(RELEASE, 'Jobs Finder-darwin-x64', 'Jobs Finder.app', 'Contents', 'Resources', 'app'),
  );
  assert.equal(
    packagedAppDir('linux', 'x64', RELEASE),
    join(RELEASE, 'Jobs Finder-linux-x64', 'resources', 'app'),
  );
});

test('only the native target is accepted', () => {
  assert.doesNotThrow(() => assertNativeTarget([]));
  assert.doesNotThrow(() => assertNativeTarget([`--platform=${process.platform}`]));
  const foreign = process.platform === 'win32' ? 'linux' : 'win32';
  assert.throws(() => assertNativeTarget([`--platform=${foreign}`]), /native target/);
  assert.throws(() => assertNativeTarget(['--arch=ia32x']), /native target/);
  assert.throws(() => assertNativeTarget(['--platform']), /native target/);
});
