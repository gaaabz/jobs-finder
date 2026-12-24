import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { describe, test } from 'node:test';
import {
  getDesktopProviderDefinitions,
  parseDesktopAiSettings,
  parseDesktopSettingsDocument,
} from '@jobs-finder/database/desktop-ai';
import {
  type CliRunner,
  discoverDesktopProviderCatalog,
  ProviderDiscoveryCache,
  parseClaudeModels,
  parseCodexModels,
  parseGenericModels,
  parseGrokModels,
  parseOpencodeMetadata,
  parseOpencodeModelList,
} from './provider-discovery';

const CLAUDE_OUTPUT = JSON.stringify({
  type: 'control_response',
  response: {
    subtype: 'success',
    request_id: 'models-1',
    response: {
      claude_code_version: '2.1.348',
      models: [
        {
          value: 'sonnet',
          displayName: 'Sonnet 5.5',
          supportedEffortLevels: ['low', 'medium', 'high'],
          supportsEffort: true,
          supportsThinkingOff: false,
        },
        {
          value: 'claude-haiku-4-5-20251001',
          displayName: 'Haiku 4.5',
          supportsThinkingOff: true,
        },
      ],
    },
  },
});

const CODEX_OUTPUT = JSON.stringify({
  models: [
    {
      slug: 'gpt-5.6-luna',
      display_name: 'GPT-5.6-Luna',
      visibility: 'list',
      supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }],
      default_reasoning_level: 'high',
    },
    {
      slug: 'hidden-model',
      display_name: 'Hidden',
      visibility: 'hide',
      supported_reasoning_levels: [{ effort: 'low' }],
    },
  ],
});

const GROK_OUTPUT = `${JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  result: {
    _meta: {
      modelState: {
        currentModelId: 'grok-4.6',
        availableModels: [
          {
            modelId: 'grok-4.6',
            name: 'Grok 4.6',
            _meta: {
              supportsReasoningEffort: true,
              reasoningEfforts: [
                { value: 'high', default: true },
                { value: 'low', default: false },
              ],
            },
          },
          { modelId: 'grok-plain' },
        ],
      },
    },
  },
})}\n${JSON.stringify({ jsonrpc: '2.0', method: '_x.ai/mcp/servers_updated' })}\n`;

const OPENCODE_MODELS = 'opencode-go/deepseek-v4.1-flash\nopencode/plain-model\n\n';
const OPENCODE_CONFIG = JSON.stringify([
  {
    type: 'document',
    info: {
      providers: {
        'opencode-go': {
          models: {
            'deepseek-v4.1-flash': {
              capabilities: { reasoning: { supported: true, effort: ['low', 'high', 'max'] } },
            },
          },
        },
      },
    },
  },
]);

describe('provider discovery parsers', () => {
  test('parses Claude control response models, versions, efforts and thinking-off metadata', () => {
    const parsed = parseClaudeModels(CLAUDE_OUTPUT);
    assert.equal(parsed.version, '2.1.348');
    assert.deepEqual(parsed.models, [
      {
        id: 'sonnet',
        label: 'Sonnet 5.5',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: null,
        supportsThinkingOff: false,
      },
      {
        id: 'claude-haiku-4-5-20251001',
        label: 'Haiku 4.5',
        efforts: [],
        defaultEffort: null,
        supportsThinkingOff: true,
      },
    ]);
    assert.throws(() => parseClaudeModels('{}'), /model list/i);
    assert.throws(
      () =>
        parseClaudeModels(
          JSON.stringify({
            type: 'control_response',
            response: { subtype: 'error', request_id: 'models-1', error: { message: 'nope' } },
          }),
        ),
      /nope/,
    );
  });

  test('parses Codex debug models, filters hidden entries and maps efforts and defaults', () => {
    assert.deepEqual(parseCodexModels(CODEX_OUTPUT), [
      {
        id: 'gpt-5.6-luna',
        label: 'GPT-5.6-Luna',
        efforts: ['low', 'high'],
        defaultEffort: 'high',
        supportsThinkingOff: false,
      },
    ]);
    assert.throws(() => parseCodexModels('not json'), /non-JSON/i);
  });

  test('parses Grok models and efforts from the ACP initialize response', () => {
    assert.deepEqual(parseGrokModels(GROK_OUTPUT), [
      {
        id: 'grok-4.6',
        label: 'Grok 4.6',
        efforts: ['high', 'low'],
        defaultEffort: 'high',
        supportsThinkingOff: false,
      },
      {
        id: 'grok-plain',
        label: 'grok-plain',
        efforts: [],
        defaultEffort: null,
        supportsThinkingOff: false,
      },
    ]);
    assert.throws(() => parseGrokModels('not json'), /model list/);
    assert.throws(
      () => parseGrokModels(JSON.stringify({ id: 1, error: { message: 'nope' } })),
      /nope/,
    );
  });

  test('parses OpenCode model lines and config efforts, tolerating missing metadata', () => {
    assert.deepEqual(parseOpencodeModelList(OPENCODE_MODELS), [
      'opencode-go/deepseek-v4.1-flash',
      'opencode/plain-model',
    ]);
    const metadata = parseOpencodeMetadata(OPENCODE_CONFIG);
    assert.deepEqual(metadata['opencode-go/deepseek-v4.1-flash'], {
      label: null,
      efforts: ['low', 'high', 'max'],
      defaultEffort: null,
    });
    assert.deepEqual(parseOpencodeMetadata('[]'), {});
  });

  test('parses generic model lists from JSON metadata and plain lines', () => {
    assert.deepEqual(
      parseGenericModels(
        JSON.stringify({
          models: [
            { id: 'fast', label: 'Fast', efforts: ['low', 'high'], defaultEffort: 'low' },
            'slow',
          ],
        }),
      ),
      [
        {
          id: 'fast',
          label: 'Fast',
          efforts: ['low', 'high'],
          defaultEffort: 'low',
          supportsThinkingOff: false,
        },
        {
          id: 'slow',
          label: 'slow',
          efforts: [],
          defaultEffort: null,
          supportsThinkingOff: false,
        },
      ],
    );
    assert.deepEqual(
      parseGenericModels('alpha  Alpha Model\nbeta\n').map((model) => [model.id, model.label]),
      [
        ['alpha', 'Alpha Model'],
        ['beta', 'beta'],
      ],
    );
  });
});

describe('desktop provider catalog discovery', () => {
  function makeRunner(state: {
    claudeVersion: string;
    claudeFail?: boolean;
    codexVersion?: string;
    opencodeVersion?: string;
    missing?: string[];
    calls: { binary: string; args: string[]; input?: string }[];
  }): CliRunner {
    return async (binary, args, env, options) => {
      state.calls.push({ binary, args: [...args], input: options?.input });
      if (state.missing?.includes(binary)) return null;
      if (args.length === 1 && args[0] === '--version') {
        if (binary === 'claude') {
          return { code: 0, stdout: `${state.claudeVersion} (Claude Code)\n`, stderr: '' };
        }
        if (binary === 'codex') {
          return { code: 0, stdout: `${state.codexVersion ?? '0.178.0'}\n`, stderr: '' };
        }
        if (binary === 'opencode') {
          return { code: 0, stdout: `opencode v${state.opencodeVersion ?? '2.5.1'}\n`, stderr: '' };
        }
        if (binary === 'my-cli') return { code: 0, stdout: 'my-cli 1.0.0\n', stderr: '' };
        return { code: 0, stdout: '1.0.0\n', stderr: '' };
      }
      if (binary === 'claude') {
        if (state.claudeFail) return { code: 1, stdout: '', stderr: 'boom' };
        return { code: 0, stdout: `${CLAUDE_OUTPUT}\n`, stderr: '' };
      }
      if (binary === 'codex') {
        if (args[0] === 'debug' && args[1] === 'models') {
          return { code: 0, stdout: CODEX_OUTPUT, stderr: '' };
        }
        return { code: 1, stdout: '', stderr: 'unexpected args' };
      }
      if (binary === 'opencode') {
        if (args[0] === 'models') return { code: 0, stdout: OPENCODE_MODELS, stderr: '' };
        if (args[0] === 'debug' && args[1] === 'config') {
          return { code: 0, stdout: OPENCODE_CONFIG, stderr: '' };
        }
        return { code: 1, stdout: '', stderr: 'unexpected args' };
      }
      if (binary === 'grok') {
        assert.notEqual(env.HOME, '/home/u');
        assert.match(env.GROK_AUTH_PATH ?? '', /auth\.json$/);
        return { code: 0, stdout: GROK_OUTPUT, stderr: '' };
      }
      if (binary === 'my-cli') {
        if (args[0] === '--list') {
          return {
            code: 0,
            stdout: JSON.stringify([{ id: 'custom-a', label: 'Custom A', efforts: ['fast'] }]),
            stderr: '',
          };
        }
        return { code: 1, stdout: '', stderr: 'model list failed' };
      }
      return null;
    };
  }

  test('returns every configured provider with models, versions and status', async () => {
    const calls: { binary: string; args: string[]; input?: string }[] = [];
    const runner = makeRunner({ claudeVersion: '2.1.348', calls });
    const providers = getDesktopProviderDefinitions([
      {
        id: 'my-cli',
        label: 'My CLI',
        driver: 'generic',
        command: 'my-cli',
        args: ['run', '--model', '{model}'],
        modelsArgs: ['--list'],
      },
    ]);
    const catalog = await discoverDesktopProviderCatalog(providers, {
      env: { PATH: '/bin', HOME: '/home/u', OPENAI_API_KEY: 'secret' },
      run: runner,
      cache: new ProviderDiscoveryCache(),
    });
    assert.deepEqual(
      catalog.map((entry) => [entry.id, entry.status, entry.installed, entry.version]),
      [
        ['CLAUDE_LOCAL', 'installed', true, '2.1.348 (Claude Code)'],
        ['CODEX_LOCAL', 'installed', true, '0.178.0'],
        ['opencode-local', 'installed', true, 'opencode v2.5.1'],
        ['GROK_LOCAL', 'installed', true, '1.0.0'],
        ['my-cli', 'installed', true, 'my-cli 1.0.0'],
      ],
    );
    const claude = catalog[0];
    assert.deepEqual(
      claude?.models.map((model) => model.id),
      ['sonnet', 'claude-haiku-4-5-20251001'],
    );
    const codex = catalog[1];
    assert.deepEqual(
      codex?.models.map((model) => model.id),
      ['gpt-5.6-luna'],
    );
    const opencode = catalog[2];
    assert.deepEqual(
      opencode?.models.map((model) => model.id),
      ['opencode-go/deepseek-v4.1-flash', 'opencode/plain-model'],
    );
    assert.deepEqual(
      opencode?.models.find((model) => model.id === 'opencode-go/deepseek-v4.1-flash'),
      {
        id: 'opencode-go/deepseek-v4.1-flash',
        label: 'opencode-go/deepseek-v4.1-flash',
        efforts: ['low', 'high', 'max'],
        defaultEffort: null,
        supportsThinkingOff: false,
      },
    );
    assert.ok(opencode?.models.some((model) => model.id === 'opencode/plain-model'));
    assert.deepEqual(
      catalog[3]?.models.map((model) => model.id),
      ['grok-4.6', 'grok-plain'],
    );
    const custom = catalog[4];
    assert.equal(custom?.custom, true);
    assert.deepEqual(custom?.models.find((model) => model.id === 'custom-a')?.efforts, ['fast']);
    assert.deepEqual(
      custom?.models.map((model) => model.id),
      ['custom-a'],
    );
    const claudeCall = calls.find(
      (call) => call.binary === 'claude' && call.args.includes('--input-format'),
    );
    assert.ok(claudeCall?.input?.includes('"control_request"'));
    assert.ok(claudeCall?.input?.includes('"initialize"'));
    for (const call of calls) {
      assert.equal(call.binary, call.binary.trim());
    }
  });

  test('caches by config and version, re-discovers on version or config change and refresh', async () => {
    const calls: { binary: string; args: string[]; input?: string }[] = [];
    const state = { claudeVersion: '2.1.348', calls };
    const runner = makeRunner(state);
    const cache = new ProviderDiscoveryCache();
    const claudeOnly = getDesktopProviderDefinitions().filter(
      (entry) => entry.id === 'CLAUDE_LOCAL',
    );
    const claudeModels = () =>
      calls.filter((call) => call.binary === 'claude' && call.args.includes('--input-format'))
        .length;
    const versionProbes = () =>
      calls.filter((call) => call.binary === 'claude' && call.args[0] === '--version').length;
    await discoverDesktopProviderCatalog(claudeOnly, { env: { PATH: '' }, run: runner, cache });
    await discoverDesktopProviderCatalog(claudeOnly, { env: { PATH: '' }, run: runner, cache });
    assert.equal(claudeModels(), 1);
    assert.equal(versionProbes(), 2);
    state.claudeVersion = '2.1.349';
    await discoverDesktopProviderCatalog(claudeOnly, { env: { PATH: '' }, run: runner, cache });
    assert.equal(claudeModels(), 2);
    await discoverDesktopProviderCatalog(claudeOnly, {
      env: { PATH: '' },
      run: runner,
      cache,
      refresh: true,
    });
    assert.equal(claudeModels(), 3);
    const changed = claudeOnly.map((entry) => ({ ...entry, args: ['--extra'] }));
    await discoverDesktopProviderCatalog(changed, { env: { PATH: '' }, run: runner, cache });
    assert.equal(claudeModels(), 4);
  });

  test('runs version and discovery probes in fresh temporary directories and cleans them up', async () => {
    const calls: { binary: string; args: string[]; input?: string }[] = [];
    const inner = makeRunner({ claudeVersion: '2.1.348', calls });
    const cwds = new Set<string>();
    const runner: CliRunner = async (binary, args, env, options) => {
      const cwd = options?.cwd;
      assert.ok(cwd);
      assert.notEqual(cwd, process.cwd());
      assert.equal(existsSync(cwd), true);
      cwds.add(cwd);
      return inner(binary, args, env, options);
    };
    const providers = getDesktopProviderDefinitions([
      {
        id: 'my-cli',
        label: 'My CLI',
        driver: 'generic',
        command: 'my-cli',
        args: [],
        modelsArgs: ['--list'],
      },
    ]);
    await discoverDesktopProviderCatalog(providers, {
      env: { PATH: '' },
      run: runner,
      cache: new ProviderDiscoveryCache(),
    });
    assert.equal(cwds.size, providers.length);
    for (const cwd of cwds) assert.equal(existsSync(cwd), false);
    assert.ok(calls.length >= providers.length * 2);
  });

  test('tries a failed discovery again on the next read', async () => {
    const calls: { binary: string; args: string[]; input?: string }[] = [];
    const runner = makeRunner({ claudeVersion: '2.1.348', claudeFail: true, calls });
    const cache = new ProviderDiscoveryCache();
    const claudeOnly = getDesktopProviderDefinitions().filter(
      (entry) => entry.id === 'CLAUDE_LOCAL',
    );
    const failureCalls = () =>
      calls.filter((call) => call.binary === 'claude' && call.args.includes('--input-format'))
        .length;
    const first = await discoverDesktopProviderCatalog(claudeOnly, {
      env: { PATH: '' },
      run: runner,
      cache,
    });
    const second = await discoverDesktopProviderCatalog(claudeOnly, {
      env: { PATH: '' },
      run: runner,
      cache,
    });
    assert.equal(first[0]?.status, 'error');
    assert.equal(second[0]?.status, 'error');
    assert.equal(failureCalls(), 2);
    assert.equal(cache.size, 0);
  });

  test('reports missing and failed providers with fallback models', async () => {
    const calls: { binary: string; args: string[]; input?: string }[] = [];
    const runner = makeRunner({
      claudeVersion: '2.1.348',
      claudeFail: true,
      missing: ['my-cli'],
      calls,
    });
    const providers = getDesktopProviderDefinitions([
      {
        id: 'my-cli',
        label: 'My CLI',
        driver: 'generic',
        command: 'my-cli',
        args: [],
      },
    ]);
    const catalog = await discoverDesktopProviderCatalog(providers, {
      env: { PATH: '' },
      run: runner,
      cache: new ProviderDiscoveryCache(),
    });
    const claude = catalog.find((entry) => entry.id === 'CLAUDE_LOCAL');
    assert.equal(claude?.status, 'error');
    assert.equal(claude?.installed, true);
    assert.match(claude?.message ?? '', /boom/);
    assert.deepEqual(
      claude?.models.map((model) => model.id),
      ['cli-default'],
    );
    const custom = catalog.find((entry) => entry.id === 'my-cli');
    assert.equal(custom?.status, 'missing');
    assert.equal(custom?.installed, false);
    assert.deepEqual(
      custom?.models.map((model) => model.id),
      ['cli-default'],
    );
  });

  test('validates legacy and custom settings structurally', () => {
    assert.deepEqual(
      parseDesktopAiSettings({ provider: 'CLAUDE_LOCAL', model: 'long-'.repeat(40) }),
      {
        provider: 'CLAUDE_LOCAL',
        model: 'long-'.repeat(40),
      },
    );
    assert.deepEqual(
      parseDesktopAiSettings({
        provider: 'my-cli',
        model: 'custom-model',
        effort: 'fast',
        providers: [
          {
            id: 'my-cli',
            label: 'My CLI',
            driver: 'generic',
            command: 'my-cli',
            args: [],
          },
        ],
      }),
      { provider: 'my-cli', model: 'custom-model', effort: 'fast' },
    );
    assert.equal(parseDesktopAiSettings({ provider: 'my-cli' }), null);
    assert.equal(parseDesktopAiSettings({ provider: 'OPENAI' }), null);
    assert.equal(parseDesktopAiSettings({ provider: 'CLAUDE_LOCAL', model: 'bad\nmodel' }), null);
    assert.equal(parseDesktopAiSettings({ provider: 'CLAUDE_LOCAL', effort: 'high' }), null);
    assert.equal(
      parseDesktopSettingsDocument({ provider: 'CLAUDE_LOCAL', unknown: 1 }, false),
      null,
    );
  });
});
