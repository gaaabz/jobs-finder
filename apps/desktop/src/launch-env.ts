import { randomBytes } from 'node:crypto';

export type EnvSource = Readonly<Record<string, string | undefined>>;
export type ChildEnv = Record<string, string>;

export const DESKTOP_ENV = {
  FLAG: 'JOBS_FINDER_DESKTOP',
  TOKEN: 'JOBS_FINDER_DESKTOP_TOKEN',
  ORIGIN: 'JOBS_FINDER_DESKTOP_ORIGIN',
  SETTINGS: 'JOBS_FINDER_DESKTOP_SETTINGS',
  BUILD: 'JOBS_FINDER_DESKTOP_BUILD',
} as const;

export const TOKEN_HEADER = 'x-jobs-finder-desktop';
export const LOOPBACK_HOST = '127.0.0.1';
export const TOKEN_BYTES = 32;

const SYSTEM_ENV_ALLOWLIST: readonly string[] = [
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'PROGRAMW6432',
  'SYSTEMDRIVE',
  'TEMP',
  'TMP',
  'TMPDIR',
  'USER',
  'USERNAME',
  'LOGNAME',
  'LANG',
  'LANGUAGE',
  'TZ',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_STATE_HOME',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'CODEX_HOME',
  'GROK_HOME',
  'CLAUDE_CONFIG_DIR',
];

const SYSTEM_ENV_NAMES = new Set(SYSTEM_ENV_ALLOWLIST.map((name) => name.toUpperCase()));

const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

export function createSessionToken(): string {
  return randomBytes(TOKEN_BYTES).toString('hex');
}

export function isSessionToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

export function desktopOrigin(port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid loopback port: ${port}`);
  }
  return `http://${LOOPBACK_HOST}:${port}`;
}

export function systemEnv(source: EnvSource): ChildEnv {
  const picked: ChildEnv = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (SYSTEM_ENV_NAMES.has(name.toUpperCase())) picked[name] = value;
  }
  return picked;
}

const RUN_MODE = {
  PRODUCTION: 'production',
  DEVELOPMENT: 'development',
} as const;

type RunMode = (typeof RUN_MODE)[keyof typeof RUN_MODE];

export interface ServerEnvInput {
  base: EnvSource;
  port: number;
  token: string;
  databaseUrl: string;
  settingsPath: string;
}

function buildServerEnvFor(mode: RunMode, input: ServerEnvInput): ChildEnv {
  if (!isSessionToken(input.token)) throw new Error('The desktop token must be 64 hex characters.');
  return {
    ...systemEnv(input.base),
    ELECTRON_RUN_AS_NODE: '1',
    NODE_ENV: mode,
    NEXT_TELEMETRY_DISABLED: '1',
    PORT: String(input.port),
    HOSTNAME: LOOPBACK_HOST,
    DATABASE_URL: input.databaseUrl,
    [DESKTOP_ENV.FLAG]: '1',
    [DESKTOP_ENV.TOKEN]: input.token,
    [DESKTOP_ENV.ORIGIN]: desktopOrigin(input.port),
    [DESKTOP_ENV.SETTINGS]: input.settingsPath,
  };
}

export function buildServerEnv(input: ServerEnvInput): ChildEnv {
  return buildServerEnvFor(RUN_MODE.PRODUCTION, input);
}

export function buildDevServerEnv(input: ServerEnvInput): ChildEnv {
  return buildServerEnvFor(RUN_MODE.DEVELOPMENT, input);
}

export interface HarnessEnvInput {
  base: EnvSource;
  databaseUrl: string;
  settingsPath: string;
}

function buildHarnessEnvFor(mode: RunMode, input: HarnessEnvInput): ChildEnv {
  return {
    ...systemEnv(input.base),
    ELECTRON_RUN_AS_NODE: '1',
    NODE_ENV: mode,
    DATABASE_URL: input.databaseUrl,
    HARNESS_POLL_INTERVAL_MS: '2000',
    [DESKTOP_ENV.FLAG]: '1',
    [DESKTOP_ENV.SETTINGS]: input.settingsPath,
  };
}

export function buildHarnessEnv(input: HarnessEnvInput): ChildEnv {
  return buildHarnessEnvFor(RUN_MODE.PRODUCTION, input);
}

export function buildDevHarnessEnv(input: HarnessEnvInput): ChildEnv {
  return buildHarnessEnvFor(RUN_MODE.DEVELOPMENT, input);
}

export function buildToolEnv(
  base: EnvSource,
  extra: Readonly<Record<string, string>> = {},
): ChildEnv {
  return { ...systemEnv(base), NEXT_TELEMETRY_DISABLED: '1', ...extra };
}
