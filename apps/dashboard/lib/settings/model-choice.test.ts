import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { DesktopProviderCatalogEntry } from '@jobs-finder/database/desktop-ai';
import {
  describeChoice,
  modelKey,
  modelRows,
  pickModel,
  searchModels,
  suggestedChoice,
} from './model-choice';

const model = (id: string, label = id, efforts: string[] = []) => ({
  id,
  label,
  efforts,
  defaultEffort: null,
  supportsThinkingOff: false,
});

const entry = (
  id: string,
  label: string,
  models: ReturnType<typeof model>[],
  installed = true,
): DesktopProviderCatalogEntry => ({
  id,
  label,
  driver: 'generic',
  command: id,
  args: [],
  builtin: true,
  custom: false,
  status: installed ? 'installed' : 'missing',
  installed,
  version: null,
  message: null,
  models,
  defaultModel: 'cli-default',
});

const entries = [
  entry('CLAUDE_LOCAL', 'Claude Code', [
    model('haiku', 'Haiku 5.5', ['low', 'high']),
    model('old', 'Old one'),
  ]),
  entry('opencode-local', 'OpenCode', [
    model('cli-default', 'CLI default'),
    model('go/deepseek-v4', 'go/deepseek-v4'),
  ]),
  entry('GROK_LOCAL', 'Grok', [model('cli-default', 'CLI default')], false),
];
const claude = { provider: 'CLAUDE_LOCAL', model: 'haiku', effort: 'low' };

it('lists the models of the installed providers, each once and with its own default', () => {
  const rows = modelRows(entries, claude);
  assert.deepEqual(
    rows.map((row) => row.key),
    [
      'CLAUDE_LOCAL:cli-default',
      'CLAUDE_LOCAL:haiku',
      'CLAUDE_LOCAL:old',
      'opencode-local:cli-default',
      'opencode-local:go/deepseek-v4',
    ],
  );
  assert.deepEqual([rows[4]?.name, rows[4]?.group], ['deepseek-v4', 'go']);
});

it('keeps showing a saved model that its CLI does not list or has no CLI', () => {
  const gone = { provider: 'CLAUDE_LOCAL', model: 'gone', effort: 'max' };
  const [first] = modelRows(entries, gone);
  assert.deepEqual([first?.key, first?.model.efforts], ['CLAUDE_LOCAL:gone', ['max']]);
  assert.ok(
    modelRows(entries, { provider: 'GROK_LOCAL' }).some((row) => row.name === 'CLI default'),
  );
  assert.equal(modelKey({ provider: 'GROK_LOCAL' }), 'GROK_LOCAL:cli-default');
});

it('searches every provider by name, id or provider', () => {
  const found = (query: string) =>
    searchModels(modelRows(entries, claude), query).map((row) => row.key);
  assert.deepEqual(found('HAIKU 5'), ['CLAUDE_LOCAL:haiku']);
  assert.deepEqual(found('opencode deep'), ['opencode-local:go/deepseek-v4']);
  assert.deepEqual(found('nothing'), []);
});

it('keeps the effort only when the new model has it', () => {
  const rows = modelRows(entries, claude);
  const pick = (key: string) => {
    const row = rows.find((candidate) => candidate.key === key);
    assert.ok(row);
    return pickModel(claude, row);
  };
  assert.deepEqual(pick('CLAUDE_LOCAL:haiku'), claude);
  assert.deepEqual(pick('CLAUDE_LOCAL:old'), { provider: 'CLAUDE_LOCAL', model: 'old' });
});

it('names the choice before and after the list of models loads', () => {
  const custom = [
    { id: 'mine', label: 'My CLI', driver: 'codex' as const, command: 'x', args: [] },
  ];
  const name = (choice: Parameters<typeof describeChoice>[0], loaded = true) =>
    describeChoice(choice, loaded ? entries : null, custom);
  assert.equal(name(claude, false).name, 'haiku');
  assert.equal(name(claude).name, 'Haiku 5.5');
  assert.equal(name(claude).effort, 'Low');
  assert.equal(name(claude).unlisted, false);
  assert.equal(name({ ...claude, model: 'gone' }).unlisted, true);
  assert.equal(name({ ...claude, model: 'gone' }, false).unlisted, false);
  assert.equal(name({ provider: 'CLAUDE_LOCAL' }).name, 'Claude Code default');
  assert.deepEqual(
    [name({ provider: 'mine' }).name, name({ provider: 'mine' }).driver],
    ['My CLI default', 'codex'],
  );
});

it('suggests a fast model of an installed provider only when nothing was chosen', () => {
  assert.deepEqual(suggestedChoice(claude, entries), claude);
  assert.deepEqual(suggestedChoice(null, entries), { provider: 'CLAUDE_LOCAL', model: 'haiku' });
  assert.deepEqual(suggestedChoice({ provider: 'GROK_LOCAL' }, entries.slice(1)), {
    provider: 'opencode-local',
    model: 'cli-default',
  });
});
