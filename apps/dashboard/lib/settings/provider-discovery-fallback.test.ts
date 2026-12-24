import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { getDesktopProviderDefinitions } from '@jobs-finder/database/desktop-ai';
import {
  type CliRunner,
  discoverDesktopProviderCatalog,
  ProviderDiscoveryCache,
  parseClaudeModels,
  runCli,
} from './provider-discovery';

test('Claude control protocol works against a fake CLI fixture script', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jf-claude-fixture-'));
  try {
    const fixture = join(dir, 'fake-claude.mjs');
    await writeFile(
      fixture,
      `let input = '';
process.stdin.on('data', (chunk) => { input += chunk; }).on('end', () => {
  const request = input.trim().split(/\\r?\\n/).map((line) => JSON.parse(line)).find((entry) => entry.type === 'control_request');
  process.stdout.write(JSON.stringify({ type: 'system', subtype: 'hook_started' }) + '\\n');
  process.stdout.write(JSON.stringify({
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: request ? request.request_id : 'missing',
      response: {
        claude_code_version: '9.9.9',
        models: [
          {
            value: 'fixture-sonnet',
            displayName: 'Fixture Sonnet',
            supportedEffortLevels: ['low', 'high'],
            supportsThinkingOff: true,
          },
        ],
      },
    },
  }) + '\\n');
});`,
    );
    const request = `${JSON.stringify({
      type: 'control_request',
      request_id: 'models-1',
      request: { subtype: 'initialize', hooks: {}, sdkMcpServers: [] },
    })}\n`;
    const outcome = await runCli(process.execPath, [fixture], process.env, {
      input: request,
      timeoutMs: 10_000,
      cwd: dir,
    });
    assert.ok(outcome);
    assert.equal(outcome.code, 0);
    assert.deepEqual(parseClaudeModels(outcome.stdout), {
      version: '9.9.9',
      models: [
        {
          id: 'fixture-sonnet',
          label: 'Fixture Sonnet',
          efforts: ['low', 'high'],
          defaultEffort: null,
          supportsThinkingOff: true,
        },
      ],
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Claude discovery timeout and failure offer only the CLI default', async () => {
  const runner: CliRunner = async (binary, args) => {
    if (binary !== 'claude') return null;
    if (args.length === 1 && args[0] === '--version') {
      return { code: 0, stdout: '2.1.348 (Claude Code)\n', stderr: '' };
    }
    if (args.includes('--input-format')) {
      return { code: null, stdout: '', stderr: '', error: 'timed out after 150ms' };
    }
    return { code: 1, stdout: '', stderr: 'unexpected args' };
  };
  const claudeOnly = getDesktopProviderDefinitions().filter((entry) => entry.id === 'CLAUDE_LOCAL');
  const catalog = await discoverDesktopProviderCatalog(claudeOnly, {
    env: { PATH: '' },
    run: runner,
    cache: new ProviderDiscoveryCache(),
  });
  assert.equal(catalog.length, 1);
  const entry = catalog[0];
  assert.equal(entry?.status, 'error');
  assert.equal(entry?.installed, true);
  assert.match(entry?.message ?? '', /timed out/);
  assert.deepEqual(
    entry?.models.map((model) => model.id),
    ['cli-default'],
  );
});

test('missing built-in CLIs report unavailable with only the CLI default', async () => {
  const catalog = await discoverDesktopProviderCatalog(
    getDesktopProviderDefinitions().filter((entry) => entry.id === 'CODEX_LOCAL'),
    {
      env: { PATH: '' },
      run: async () => null,
      cache: new ProviderDiscoveryCache(),
    },
  );
  const codex = catalog[0];
  assert.equal(codex?.status, 'missing');
  assert.equal(codex?.installed, false);
  assert.equal(codex?.version, null);
  assert.deepEqual(
    codex?.models.map((model) => model.id),
    ['cli-default'],
  );
});

test('holds stdin open until the expected reply arrives', async () => {
  const script = `process.stdin.once('data', () => setTimeout(() => console.log('{"id":1}'), 100));
process.stdin.on('end', () => process.exit(0));`;
  const outcome = await runCli(process.execPath, ['-e', script], process.env, {
    input: 'hello\n',
    holdInputUntil: /"id":1.*\n/,
    timeoutMs: 10_000,
  });
  assert.equal(outcome?.code, 0);
  assert.equal(outcome?.stdout.trim(), '{"id":1}');
});
