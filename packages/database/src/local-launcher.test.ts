import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildLocalLaunch } from './local-launcher';

test('Windows launcher prefers .exe over .cmd for the same command', () => {
  const files = new Set(['C:\\bin\\tool.exe', 'C:\\bin\\tool.cmd']);
  const launch = buildLocalLaunch('tool', ['--version'], {
    platform: 'win32',
    env: { PATH: 'C:\\bin', PATHEXT: '.CMD;.EXE', COMSPEC: 'cmd.exe' },
    fileExists: (path) => files.has(path),
    readTextFile: () => '',
  });
  assert.deepEqual(launch, { command: 'C:\\bin\\tool.exe', args: ['--version'] });
});

test('Windows launcher unwraps npm .cmd shims to their native executable', () => {
  const files = new Set([
    'C:\\tools\\opencode.cmd',
    'C:\\tools\\node_modules\\@opencode\\cli\\bin\\opencode.exe',
  ]);
  const shim =
    '@ECHO off\r\nGOTO start\r\n:start\r\n"%dp0%\\node_modules\\@opencode\\cli\\bin\\opencode.exe" %*\r\n';
  const launch = buildLocalLaunch('opencode', ['models'], {
    platform: 'win32',
    env: { PATH: 'C:\\tools', PATHEXT: '.EXE;.CMD', COMSPEC: 'cmd.exe' },
    fileExists: (path) => files.has(path),
    readTextFile: (path) => (path.endsWith('opencode.cmd') ? shim : ''),
  });
  assert.deepEqual(launch, {
    command: 'C:\\tools\\node_modules\\@opencode\\cli\\bin\\opencode.exe',
    args: ['models'],
  });
});

test('Windows launcher never mistakes the node.exe of an npm shim for the command', () => {
  const files = new Set(['C:\\nodejs\\grok.cmd', 'C:\\nodejs\\node.exe']);
  const launch = buildLocalLaunch('grok', ['--version'], {
    platform: 'win32',
    env: { PATH: 'C:\\nodejs', PATHEXT: '.CMD', COMSPEC: 'cmd.exe' },
    fileExists: (path) => files.has(path),
    readTextFile: () =>
      'IF EXIST "%dp0%\\node.exe" (\r\n"%_prog%"  "%dp0%\\node_modules\\grok\\bin\\grok" %*\r\n',
  });
  assert.equal(launch.command, 'cmd.exe');
  assert.match(launch.args[3] ?? '', /grok\.cmd/);
});

test('Windows launcher wraps remaining .cmd files through ComSpec with verbatim args', () => {
  const files = new Set(['C:\\bin\\wrap.cmd']);
  const launch = buildLocalLaunch('wrap', ['hello world'], {
    platform: 'win32',
    env: { PATH: 'C:\\bin', PATHEXT: '.CMD', COMSPEC: 'C:\\Windows\\System32\\cmd.exe' },
    fileExists: (path) => files.has(path),
    readTextFile: () => '@echo off\r\necho hi\r\n',
  });
  assert.equal(launch.command, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(launch.windowsVerbatimArguments, true);
  assert.equal(launch.args[0], '/d');
  assert.equal(launch.args[1], '/s');
  assert.equal(launch.args[2], '/c');
  assert.match(launch.args[3] ?? '', /wrap\.cmd/);
  assert.match(launch.args[3] ?? '', /"hello world"/);
  assert.throws(
    () =>
      buildLocalLaunch('wrap', ['bad%value'], {
        platform: 'win32',
        env: { PATH: 'C:\\bin', PATHEXT: '.CMD', COMSPEC: 'cmd.exe' },
        fileExists: (path) => files.has(path),
        readTextFile: () => '@echo off\r\n',
      }),
    /safely/,
  );
});

test('Windows launcher wraps PowerShell scripts through powershell.exe', () => {
  const files = new Set(['C:\\bin\\tool.ps1']);
  const launch = buildLocalLaunch('tool', ['-Name', 'value'], {
    platform: 'win32',
    env: { PATH: 'C:\\bin', PATHEXT: '.PS1', COMSPEC: 'cmd.exe' },
    fileExists: (path) => files.has(path),
    readTextFile: () => '',
  });
  assert.deepEqual(launch, {
    command: 'powershell.exe',
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      'C:\\bin\\tool.ps1',
      '-Name',
      'value',
    ],
  });
});

test('Windows launcher wraps Node scripts with process.execPath', () => {
  for (const extension of ['.js', '.mjs', '.cjs']) {
    const path = `C:\\bin\\tool${extension}`;
    const files = new Set([path]);
    const launch = buildLocalLaunch('tool', ['--arg'], {
      platform: 'win32',
      env: { PATH: 'C:\\bin', PATHEXT: extension.toUpperCase(), COMSPEC: 'cmd.exe' },
      fileExists: (candidate) => files.has(candidate),
      readTextFile: () => '',
    });
    assert.deepEqual(launch, { command: process.execPath, args: [path, '--arg'] });
  }
});

test('Windows launcher wraps VBScript through cscript and skips unsupported extensions', () => {
  const vbsFiles = new Set(['C:\\bin\\tool.vbs']);
  const vbs = buildLocalLaunch('tool', ['/x'], {
    platform: 'win32',
    env: { PATH: 'C:\\bin', PATHEXT: '.VBS', COMSPEC: 'cmd.exe' },
    fileExists: (path) => vbsFiles.has(path),
    readTextFile: () => '',
  });
  assert.deepEqual(vbs, {
    command: 'cscript.exe',
    args: ['//nologo', 'C:\\bin\\tool.vbs', '/x'],
  });
  const unsupported = new Set(['C:\\bin\\only.vbe']);
  const skipped = buildLocalLaunch('only', [], {
    platform: 'win32',
    env: { PATH: 'C:\\bin', PATHEXT: '.VBE', COMSPEC: 'cmd.exe' },
    fileExists: (path) => unsupported.has(path),
    readTextFile: () => '',
  });
  assert.deepEqual(skipped, { command: 'only', args: [] });
  const mixed = new Set(['C:\\bin\\tool.exe', 'C:\\bin\\tool.ps1']);
  const preferred = buildLocalLaunch('tool', [], {
    platform: 'win32',
    env: { PATH: 'C:\\bin', PATHEXT: '.PS1;.EXE', COMSPEC: 'cmd.exe' },
    fileExists: (path) => mixed.has(path),
    readTextFile: () => '',
  });
  assert.deepEqual(preferred, { command: 'C:\\bin\\tool.exe', args: [] });
});

test('non-Windows launcher passes the command through unchanged', () => {
  assert.deepEqual(buildLocalLaunch('/usr/bin/tool', ['--version'], { platform: 'linux' }), {
    command: '/usr/bin/tool',
    args: ['--version'],
  });
});
