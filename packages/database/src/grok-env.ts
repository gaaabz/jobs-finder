import { join } from 'node:path';

export function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find((entry) => entry.toUpperCase() === name);
  return key === undefined ? undefined : env[key] || undefined;
}

export function buildIsolatedGrokEnv(env: NodeJS.ProcessEnv, root: string): NodeJS.ProcessEnv {
  const home = envValue(env, 'USERPROFILE') ?? envValue(env, 'HOME');
  const grokHome = envValue(env, 'GROK_HOME') ?? (home ? join(home, '.grok') : undefined);
  const isolated = Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => !['HOME', 'USERPROFILE', 'GROK_HOME'].includes(name.toUpperCase()),
    ),
  );
  return {
    ...isolated,
    HOME: root,
    USERPROFILE: root,
    GROK_HOME: join(root, '.grok'),
    ...(grokHome ? { GROK_AUTH_PATH: join(grokHome, 'auth.json') } : {}),
    GROK_TELEMETRY_ENABLED: '0',
    GROK_TURN_SUMMARY: '0',
    GROK_WORKFLOWS: '0',
    GROK_DISABLE_AUTOUPDATER: '1',
  } as unknown as NodeJS.ProcessEnv;
}
