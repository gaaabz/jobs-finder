import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT } from './lib/paths';

const CONFIG_PATH =
  process.env.NEXT_CONFIG_UNDER_TEST ??
  new URL('../../dashboard/next.config.ts', import.meta.url).pathname;

async function loadConfig(
  buildFlag: string | undefined,
  tag: string,
): Promise<Record<string, unknown>> {
  const previous = process.env.JOBS_FINDER_DESKTOP_BUILD;
  if (buildFlag === undefined) delete process.env.JOBS_FINDER_DESKTOP_BUILD;
  else process.env.JOBS_FINDER_DESKTOP_BUILD = buildFlag;
  try {
    const url = `${pathToFileURL(CONFIG_PATH.replace(/^\/([A-Za-z]:)/, '$1')).href}?case=${tag}`;
    const loaded = (await import(url)) as { default: Record<string, unknown> };
    const { redirects, ...config } = loaded.default;
    assert.equal(typeof redirects, 'function');
    return config;
  } finally {
    if (previous === undefined) delete process.env.JOBS_FINDER_DESKTOP_BUILD;
    else process.env.JOBS_FINDER_DESKTOP_BUILD = previous;
  }
}

const WEB_CONFIG = {
  transpilePackages: ['@jobs-finder/database'],
  serverExternalPackages: ['@prisma/client', '@prisma/adapter-pg', 'pg'],
  experimental: { serverActions: { bodySizeLimit: '6mb' } },
};

test('without the desktop build flag the web configuration is unchanged', async () => {
  assert.deepEqual(await loadConfig(undefined, 'unset'), WEB_CONFIG);
  assert.deepEqual(await loadConfig('0', 'zero'), WEB_CONFIG);
  assert.deepEqual(await loadConfig('true', 'word'), WEB_CONFIG);
});

test('the desktop build flag adds a standalone output rooted at the workspace', async () => {
  const config = await loadConfig('1', 'one');
  assert.equal(config.output, 'standalone');
  assert.equal(
    String(config.outputFileTracingRoot).replaceAll('\\', '/').replace(/\/$/, ''),
    REPO_ROOT.replaceAll('\\', '/').replace(/\/$/, ''),
  );
  const { output, outputFileTracingRoot, ...rest } = config;
  assert.ok(output && outputFileTracingRoot);
  assert.deepEqual(rest, WEB_CONFIG);
});
