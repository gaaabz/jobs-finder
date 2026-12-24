import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { envValue } from '@jobs-finder/database/grok-env';

const RENEWAL_WINDOW_MS = 5 * 60_000;

const renewals = new Map<string, Promise<unknown>>();

interface CodexAuth {
  tokens?: { access_token?: string; refresh_token?: string } | null;
}

function readAuth(home: string): CodexAuth | null {
  try {
    return JSON.parse(readFileSync(join(home, 'auth.json'), 'utf8')) as CodexAuth | null;
  } catch {
    return null;
  }
}

function expiresSoon(auth: CodexAuth): boolean {
  if (!auth.tokens?.refresh_token) return false;
  try {
    const payload = auth.tokens.access_token?.split('.')[1] ?? '';
    const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      exp?: number;
    };
    return exp !== undefined && exp * 1000 <= Date.now() + RENEWAL_WINDOW_MS;
  } catch {
    return false;
  }
}

function renewOnce(home: string, renew: () => Promise<unknown>): Promise<unknown> {
  const running = renewals.get(home);
  if (running) return running;
  const renewal = renew().finally(() => renewals.delete(home));
  renewals.set(home, renewal);
  return renewal;
}

export async function prepareIsolatedCodexEnv(
  env: NodeJS.ProcessEnv,
  root: string,
  renew: () => Promise<unknown>,
): Promise<NodeJS.ProcessEnv> {
  const userHome = envValue(env, 'USERPROFILE') ?? envValue(env, 'HOME');
  const realHome = envValue(env, 'CODEX_HOME') ?? (userHome && join(userHome, '.codex'));
  const home = join(root, 'codex-home');
  mkdirSync(home);
  let auth = realHome ? readAuth(realHome) : null;
  if (realHome && auth && expiresSoon(auth)) {
    await renewOnce(realHome, renew);
    auth = readAuth(realHome);
  }
  if (auth) {
    const copy = auth.tokens?.refresh_token
      ? {
          ...auth,
          tokens: { ...auth.tokens, refresh_token: '' },
          last_refresh: new Date().toISOString(),
        }
      : auth;
    writeFileSync(join(home, 'auth.json'), JSON.stringify(copy), { mode: 0o600 });
  }
  const isolated = Object.fromEntries(
    Object.entries(env).filter(([name]) => name.toUpperCase() !== 'CODEX_HOME'),
  );
  return { ...isolated, CODEX_HOME: home } as unknown as NodeJS.ProcessEnv;
}
