import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DesktopProviderDefinition } from '@jobs-finder/database/desktop-ai';
import { type DesktopSettingsResult, readDesktopSettings } from '../scoring/desktop-settings';
import { FakeScorer } from '../scoring/fake';
import { PipelineEvents } from './events';
import {
  createWorkerScorer,
  resolveSystemScoring,
  type ScoringStore,
  ScoringWorker,
} from './scoring-worker';
import { silentLog } from './test-fakes';

const valid = (provider: 'CLAUDE_LOCAL' | 'CODEX_LOCAL'): DesktopSettingsResult => ({
  ok: true,
  provider,
  source: 'file',
});

test('desktop mode takes the provider from the settings file', async () => {
  const row = { scoringPaused: false, scoringConcurrency: 2 };
  assert.deepEqual(
    await resolveSystemScoring({
      row,
      readDesktop: async () => valid('CODEX_LOCAL'),
    }),
    { paused: false, concurrency: 2, provider: 'CODEX_LOCAL' },
  );
  assert.deepEqual(
    await resolveSystemScoring({
      row: null,
      readDesktop: async () => valid('CLAUDE_LOCAL'),
    }),
    { paused: false, concurrency: 3, provider: 'CLAUDE_LOCAL' },
  );
});

test('desktop mode keeps an admin pause from the row', async () => {
  const row = { scoringPaused: true, scoringConcurrency: 2 };
  const result = await resolveSystemScoring({
    row,
    readDesktop: async () => valid('CLAUDE_LOCAL'),
  });
  assert.equal(result.paused, true);
});

test('desktop mode pauses and reports when the settings are malformed', async () => {
  const reasons: string[] = [];
  const row = { scoringPaused: false, scoringConcurrency: 4 };
  const result = await resolveSystemScoring({
    row,
    readDesktop: async () => ({ ok: false, reason: 'bad file' }),
    onInvalid: (reason) => reasons.push(reason),
  });
  assert.equal(result.paused, true);
  assert.equal(result.concurrency, 4);
  assert.deepEqual(reasons, ['bad file']);
});

test('createWorkerScorer builds the local scorers for desktop providers', () => {
  assert.equal(createWorkerScorer('CLAUDE_LOCAL').provider, 'claude-local');
  assert.equal(createWorkerScorer('CODEX_LOCAL').provider, 'codex-local');
  assert.equal(createWorkerScorer('opencode-local').provider, 'opencode-local');
  const definition: DesktopProviderDefinition = {
    id: 'my-cli',
    label: 'My CLI',
    driver: 'generic',
    command: 'my-cli',
    args: ['run', '--model', '{model}'],
    builtin: false,
  };
  const custom = createWorkerScorer('my-cli', { model: 'm1', effort: 'fast' }, definition);
  assert.equal(custom.provider, 'my-cli');
  assert.equal(custom.model, 'm1');
  assert.throws(() => createWorkerScorer('unknown-cli'), /unknown/);
});

test('the worker asks for the desktop provider the settings name', async () => {
  const provider: { current: 'CLAUDE_LOCAL' | 'CODEX_LOCAL' } = { current: 'CODEX_LOCAL' };
  const requested: string[] = [];
  const store = {
    saveHold: async () => undefined,
    readSystemSettings: async () => ({ paused: false, concurrency: 1, provider: provider.current }),
    readUserSettings: async () => ({ minimumScore: 70, prefilterEnabled: false }),
    loadProfile: async () => null,
    claim: async () => null,
  } as unknown as ScoringStore;
  const worker = new ScoringWorker({
    store,
    createScorer: (selected) => {
      requested.push(selected);
      return new FakeScorer({ fixedScore: 90 });
    },
    events: new PipelineEvents(null),
    log: silentLog,
  });
  await worker.tick();
  provider.current = 'CLAUDE_LOCAL';
  await worker.tick();
  assert.deepEqual(requested, ['CODEX_LOCAL', 'CLAUDE_LOCAL']);
});

test('refreshes scoring on same-provider model or effort changes but not CV changes', async () => {
  const requested: unknown[] = [];
  let raw = '';
  const store = {
    saveHold: async () => undefined,
    readSystemSettings: () =>
      resolveSystemScoring({
        row: null,
        readDesktop: () =>
          readDesktopSettings({ JOBS_FINDER_DESKTOP_SETTINGS: process.cwd() }, async () => raw),
      }),
    claim: async () => null,
  } as unknown as ScoringStore;
  const worker = new ScoringWorker({
    store,
    createScorer: (provider, options) => {
      requested.push([provider, options]);
      return createWorkerScorer(provider, options);
    },
    events: new PipelineEvents(null),
    log: silentLog,
  });
  const first = { model: 'gpt-5.4', effort: 'low' };
  const second = { ...first, effort: 'high' };
  const third = { ...second, model: 'gpt-5.3-codex' };
  for (const choice of [first, second, third, { ...third, cv: { provider: 'CLAUDE_LOCAL' } }]) {
    raw = JSON.stringify({ provider: 'CODEX_LOCAL', ...choice });
    await worker.tick();
  }
  assert.deepEqual(
    requested,
    [first, second, third].map((choice) => ['CODEX_LOCAL', choice]),
  );
});

test('worker rebuilds a custom provider scorer when its command or args change', async () => {
  const requested: { provider: string; options: unknown; config?: DesktopProviderDefinition }[] =
    [];
  let raw = '';
  const store = {
    saveHold: async () => undefined,
    readSystemSettings: () =>
      resolveSystemScoring({
        row: null,
        readDesktop: () =>
          readDesktopSettings({ JOBS_FINDER_DESKTOP_SETTINGS: process.cwd() }, async () => raw),
      }),
    claim: async () => null,
  } as unknown as ScoringStore;
  const worker = new ScoringWorker({
    store,
    createScorer: (provider, options, providerConfig) => {
      requested.push({ provider, options, config: providerConfig });
      return new FakeScorer({ fixedScore: 90 });
    },
    events: new PipelineEvents(null),
    log: silentLog,
  });
  const base = {
    provider: 'my-cli',
    model: 'm1',
    effort: 'fast',
    providers: [
      {
        id: 'my-cli',
        label: 'My CLI',
        driver: 'generic',
        command: 'my-cli',
        args: ['run'],
        modelsArgs: ['--list'],
      },
    ],
  };
  raw = JSON.stringify(base);
  await worker.tick();
  raw = JSON.stringify({ ...base, cv: { provider: 'CLAUDE_LOCAL' } });
  await worker.tick();
  raw = JSON.stringify({
    ...base,
    providers: [{ ...base.providers[0], command: 'my-cli-2' }],
  });
  await worker.tick();
  raw = JSON.stringify({
    ...base,
    providers: [{ ...base.providers[0], args: ['run', '--flag'] }],
  });
  await worker.tick();
  assert.equal(requested.length, 3);
  assert.equal(requested[0]?.provider, 'my-cli');
  assert.deepEqual(requested[0]?.options, { model: 'm1', effort: 'fast' });
  assert.equal(requested[0]?.config?.builtin, false);
  assert.equal(requested[0]?.config?.command, 'my-cli');
  assert.equal(requested[1]?.config?.command, 'my-cli-2');
  assert.deepEqual(requested[2]?.config?.args, ['run', '--flag']);
});
