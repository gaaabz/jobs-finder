import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDesktopScorer, isDesktopScoringProvider } from './desktop-provider';

test('only local providers are accepted', () => {
  assert.equal(isDesktopScoringProvider('JEV'), false);
  assert.equal(isDesktopScoringProvider('CODEX_LOCAL'), true);
  assert.equal(isDesktopScoringProvider(undefined), false);
});

test('the local scorers have distinct provider names', () => {
  assert.equal(createDesktopScorer('CLAUDE_LOCAL').provider, 'claude-local');
  assert.equal(createDesktopScorer('CODEX_LOCAL').provider, 'codex-local');
  assert.equal(createDesktopScorer('CODEX_LOCAL', { model: 'gpt-x' }).model, 'gpt-x');
});

test('local scorers need no cloud credentials to construct', () => {
  const saved = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  try {
    assert.doesNotThrow(() => createDesktopScorer('CLAUDE_LOCAL'));
  } finally {
    if (saved !== undefined) process.env.CLAUDE_CODE_OAUTH_TOKEN = saved;
  }
});
