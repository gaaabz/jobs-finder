import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadWorkspaceEnv } from '../../../packages/database/src/env';

function withMode<T>(value: string | undefined, run: () => T): T {
  const previous = process.env.JOBS_FINDER_DESKTOP;
  if (value === undefined) delete process.env.JOBS_FINDER_DESKTOP;
  else process.env.JOBS_FINDER_DESKTOP = value;
  try {
    return run();
  } finally {
    if (previous === undefined) delete process.env.JOBS_FINDER_DESKTOP;
    else process.env.JOBS_FINDER_DESKTOP = previous;
  }
}

describe('loadWorkspaceEnv', () => {
  it('loads nothing and returns null in desktop mode', () => {
    const before = Object.keys(process.env).sort();
    const result = withMode('1', () => loadWorkspaceEnv());
    assert.equal(result, null);
    assert.deepEqual(Object.keys(process.env).sort(), before);
  });

  it('behaves the same for every non desktop value', () => {
    const results = [undefined, '0', 'true', ''].map((value) =>
      withMode(value, () => loadWorkspaceEnv()),
    );
    for (const result of results) assert.equal(result, results[0]);
  });
});
