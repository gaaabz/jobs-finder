import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  applyProviderArgs,
  CLI_DEFAULT,
  DEFAULT_DESKTOP_PROVIDER,
  DESKTOP_PROVIDER,
  DESKTOP_PROVIDER_DRIVERS,
  DESKTOP_PROVIDERS,
  getBuiltinDesktopProviderDefinitions,
  getDesktopProviderDefinitions,
  isCustomDesktopProviderId,
  isSafeDesktopEffort,
  isSafeDesktopModel,
  parseDesktopAiChoice,
  parseDesktopAiSettings,
  parseDesktopCustomProvider,
  parseDesktopProviderDraft,
  parseDesktopSettingsDocument,
  resolveDesktopCv,
  resolveDesktopProviderDefinition,
} from './desktop-ai';

describe('desktop provider definitions', () => {
  test('exposes legacy Claude/Codex ids, OpenCode, Grok and the five drivers', () => {
    assert.equal(DESKTOP_PROVIDER.CLAUDE_LOCAL, 'CLAUDE_LOCAL');
    assert.equal(DESKTOP_PROVIDER.CODEX_LOCAL, 'CODEX_LOCAL');
    assert.equal(DESKTOP_PROVIDER.OPENCODE_LOCAL, 'opencode-local');
    assert.equal(DESKTOP_PROVIDER.GROK_LOCAL, 'GROK_LOCAL');
    assert.equal(DEFAULT_DESKTOP_PROVIDER, 'CLAUDE_LOCAL');
    assert.deepEqual(DESKTOP_PROVIDERS, [
      'CLAUDE_LOCAL',
      'CODEX_LOCAL',
      'opencode-local',
      'GROK_LOCAL',
    ]);
    assert.deepEqual(DESKTOP_PROVIDER_DRIVERS, ['claude', 'codex', 'opencode', 'grok', 'generic']);
    assert.deepEqual(
      getBuiltinDesktopProviderDefinitions().map((entry) => entry.id),
      ['CLAUDE_LOCAL', 'CODEX_LOCAL', 'opencode-local', 'GROK_LOCAL'],
    );
  });

  test('resolves built-in and custom provider definitions', () => {
    const custom = {
      id: 'my-cli',
      label: 'My CLI',
      driver: 'generic' as const,
      command: 'my-cli',
      args: ['run', '--model', '{model}'],
      modelsArgs: ['--list'],
    };
    assert.deepEqual(
      getDesktopProviderDefinitions([custom]).map((entry) => entry.id),
      ['CLAUDE_LOCAL', 'CODEX_LOCAL', 'opencode-local', 'GROK_LOCAL', 'my-cli'],
    );
    const resolved = resolveDesktopProviderDefinition('my-cli', [custom]);
    assert.equal(resolved?.builtin, false);
    assert.equal(resolved?.driver, 'generic');
    assert.deepEqual(resolved?.args, ['run', '--model', '{model}']);
    assert.deepEqual(resolved?.modelsArgs, ['--list']);
    assert.equal(resolveDesktopProviderDefinition('missing', [custom]), null);
    assert.equal(resolveDesktopProviderDefinition('CODEX_LOCAL')?.builtin, true);
  });
});

describe('desktop settings validation', () => {
  test('keeps legacy files valid and rejects unknown or malformed documents', () => {
    assert.deepEqual(parseDesktopSettingsDocument({ provider: 'CLAUDE_LOCAL' }, true), {
      settings: { provider: 'CLAUDE_LOCAL' },
      providers: [],
    });
    assert.deepEqual(
      parseDesktopSettingsDocument({ provider: 'CLAUDE_LOCAL', unknown: 1 }, true)?.settings,
      { provider: 'CLAUDE_LOCAL' },
    );
    assert.equal(
      parseDesktopSettingsDocument({ provider: 'CLAUDE_LOCAL', unknown: 1 }, false),
      null,
    );
    for (const invalid of [
      null,
      [],
      {},
      { provider: 'OPENAI' },
      { provider: 'CLAUDE_LOCAL', model: '' },
      { provider: 'CLAUDE_LOCAL', model: '--tools' },
      { provider: 'CLAUDE_LOCAL', model: 'bad\nmodel' },
      { provider: 'CLAUDE_LOCAL', model: 'x'.repeat(201) },
      { provider: 'CLAUDE_LOCAL', effort: 'high' },
      { provider: 'CLAUDE_LOCAL', model: 'm', effort: 'bad\teffort' },
      { provider: 'CLAUDE_LOCAL', model: 'm', cv: { provider: 'CODEX_LOCAL', extra: 1 } },
      { provider: 'CLAUDE_LOCAL', model: 'm', cv: null },
    ]) {
      assert.equal(parseDesktopSettingsDocument(invalid, false), null);
      assert.equal(parseDesktopAiSettings(invalid), null);
    }
  });

  test('accepts dynamic long model and effort ids without static membership', () => {
    const model = `claude-future-${'m'.repeat(120)}`;
    const effort = `effort-${'e'.repeat(80)}`;
    assert.equal(isSafeDesktopModel(model), true);
    assert.equal(isSafeDesktopEffort(effort), true);
    const settings = {
      provider: 'CLAUDE_LOCAL',
      model,
      effort,
      cv: { provider: 'opencode-local', model: 'opencode-go/model', effort: 'max' },
    };
    assert.deepEqual(parseDesktopAiSettings(settings), {
      provider: 'CLAUDE_LOCAL',
      model,
      effort,
      cv: {
        provider: 'opencode-local',
        model: 'opencode-go/model',
        effort: 'max',
      },
    });
    assert.deepEqual(
      parseDesktopAiChoice({ provider: 'CODEX_LOCAL', model: 'gpt-future', effort: 'ultra' }),
      { provider: 'CODEX_LOCAL', model: 'gpt-future', effort: 'ultra' },
    );
    assert.equal(parseDesktopAiChoice({ provider: 'CLAUDE_LOCAL', model: 'm', extra: true }), null);
  });

  test('resolves the CV override without leaking shared fields', () => {
    const shared = { provider: 'CLAUDE_LOCAL', model: 'sonnet', effort: 'high' };
    assert.deepEqual(resolveDesktopCv(shared), shared);
    const cv = { provider: 'opencode-local', model: 'opencode-go/m', effort: 'low' };
    assert.deepEqual(resolveDesktopCv({ ...shared, cv }), cv);
  });
});

describe('custom provider validation', () => {
  const draft = {
    label: 'My CLI',
    driver: 'generic' as const,
    command: 'my-cli',
    args: ['run', '--model', '{model}', '--effort', '{effort}'],
    modelsArgs: ['--list'],
  };

  test('parses safe custom provider drafts and persistence records', () => {
    assert.deepEqual(parseDesktopProviderDraft(draft), draft);
    assert.deepEqual(
      parseDesktopProviderDraft({ label: 'Native', driver: 'claude', command: 'claude-wrapper' }),
      { label: 'Native', driver: 'claude', command: 'claude-wrapper', args: [] },
    );
    assert.deepEqual(
      parseDesktopProviderDraft({ label: 'Alias', kind: 'codex', command: 'codex-alt' }),
      { label: 'Alias', driver: 'codex', command: 'codex-alt', args: [] },
    );
    assert.deepEqual(parseDesktopCustomProvider({ id: 'my-cli', ...draft }), {
      id: 'my-cli',
      ...draft,
    });
    const longLabel = `Provider ${'l'.repeat(120)}`;
    assert.equal(parseDesktopProviderDraft({ ...draft, label: longLabel })?.label, longLabel);
  });

  test('rejects malformed custom provider fields, ids and collisions', () => {
    for (const invalid of [
      { ...draft, label: '' },
      { ...draft, label: 'bad\nlabel' },
      { ...draft, driver: 'other' },
      { ...draft, command: '--flag' },
      { ...draft, command: 'bad\ncommand' },
      { ...draft, args: 'nope' },
      { ...draft, args: ['bad\narg'] },
      { ...draft, args: ['x'.repeat(5000)] },
      { ...draft, modelsArgs: 'nope' },
      { ...draft, unknown: true },
    ]) {
      assert.equal(parseDesktopProviderDraft(invalid), null);
    }
    assert.equal(isCustomDesktopProviderId('my_cli-2'), true);
    assert.equal(isCustomDesktopProviderId('CLAUDE_LOCAL'), false);
    assert.equal(isCustomDesktopProviderId('opencode-local'), false);
    assert.equal(isCustomDesktopProviderId('Bad Id'), false);
    assert.equal(isCustomDesktopProviderId('x'.repeat(129)), false);
    assert.equal(parseDesktopCustomProvider({ id: 'CLAUDE_LOCAL', ...draft }), null);
    assert.equal(parseDesktopCustomProvider({ id: 'my-cli', ...draft, extra: 1 }), null);
  });

  test('accepts custom selections only when their definition is available', () => {
    const providers = [{ id: 'my-cli', ...draft }];
    const choice = { provider: 'my-cli', model: 'm1', effort: 'fast' };
    assert.deepEqual(parseDesktopAiChoice(choice, { providers }), choice);
    assert.deepEqual(parseDesktopAiSettings(choice, false, { providers }), choice);
    assert.deepEqual(parseDesktopAiSettings(choice, false, providers), choice);
    assert.equal(parseDesktopAiSettings(choice), null);
    assert.deepEqual(
      parseDesktopSettingsDocument({ ...choice, providers }, false)?.settings,
      choice,
    );
    assert.equal(parseDesktopSettingsDocument({ provider: 'other-cli', providers }, false), null);
    assert.equal(
      parseDesktopSettingsDocument(
        { provider: 'my-cli', providers: [...providers, ...providers] },
        false,
      ),
      null,
    );
  });

  test('expands provider placeholders and drops args with missing values', () => {
    assert.deepEqual(
      applyProviderArgs(['run', '--model', '{model}', '--effort', '{effort}', '--tag={model}'], {
        model: 'm1',
        effort: 'high',
      }),
      ['run', '--model', 'm1', '--effort', 'high', '--tag=m1'],
    );
    assert.deepEqual(
      applyProviderArgs(['run', '--model', '{model}', '--effort', '{effort}'], { model: 'm1' }),
      ['run', '--model', 'm1'],
    );
    assert.deepEqual(applyProviderArgs(['run', '--model', '{model}'], { model: CLI_DEFAULT }), [
      'run',
    ]);
  });
});
