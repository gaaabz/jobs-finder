import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import {
  DEFAULT_DESKTOP_PROVIDER,
  DESKTOP_PROVIDERS,
  type DesktopAiSettings,
  type DesktopCustomProvider,
  type DesktopProvider,
  isCustomDesktopProviderId,
  isDesktopProvider,
  MAX_CUSTOM_PROVIDERS,
  parseDesktopAiSettings,
  parseDesktopCustomProvider,
  parseDesktopProviderDraft,
  parseDesktopSettingsDocument,
} from '@jobs-finder/database/desktop-ai';
import { buildLocalLaunch } from '@jobs-finder/database/local-launcher';

export type DesktopEnv = Readonly<Record<string, string | undefined>>;

export const DESKTOP_SETTINGS_ENV = 'JOBS_FINDER_DESKTOP_SETTINGS';
export const PROBE_TIMEOUT_MS = 15_000;

export {
  DEFAULT_DESKTOP_PROVIDER,
  DESKTOP_PROVIDER,
  DESKTOP_PROVIDERS,
  type DesktopProvider,
  isDesktopProvider,
} from '@jobs-finder/database/desktop-ai';

const PROBE_BINARY: Record<DesktopProvider, string> = {
  CLAUDE_LOCAL: 'claude',
  CODEX_LOCAL: 'codex',
  'opencode-local': 'opencode',
  GROK_LOCAL: 'grok',
};

const PROBE_OUTPUT_MAX_BYTES = 64 * 1024;

const PROBE_ENV_ALLOWLIST = new Set(
  [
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
  ].map((name) => name.toUpperCase()),
);

export function buildProbeEnv(base: DesktopEnv): DesktopEnv {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined) continue;
    const upper = name.toUpperCase();
    if (PROBE_ENV_ALLOWLIST.has(upper) || upper.startsWith('LC_')) env[name] = value;
  }
  return env;
}

export const DESKTOP_SETTINGS_SOURCE = {
  FILE: 'file',
  DEFAULT: 'default',
} as const;

export type DesktopSettingsSource =
  (typeof DESKTOP_SETTINGS_SOURCE)[keyof typeof DESKTOP_SETTINGS_SOURCE];

export interface DesktopProviderValid extends DesktopAiSettings {
  ok: true;
  source: DesktopSettingsSource;
  providers?: DesktopCustomProvider[];
}

export interface DesktopProviderInvalid {
  ok: false;
  reason: string;
}

export type DesktopProviderRead = DesktopProviderValid | DesktopProviderInvalid;

export type DesktopProviderWrite = { ok: true } | { ok: false; message: string };

export interface DesktopCliStatus {
  provider: string;
  available: boolean;
  version: string | null;
}

export interface ProbeOutcome {
  code: number | null;
  stdout: string;
}

export type ProbeRunner = (
  binary: string,
  args: readonly string[],
  env: DesktopEnv,
) => Promise<ProbeOutcome | null>;

function configuredPath(env: DesktopEnv): string | null {
  const path = env[DESKTOP_SETTINGS_ENV];
  return path !== undefined && path !== '' ? path : null;
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function defaultRead(): DesktopProviderValid {
  return { ok: true, provider: DEFAULT_DESKTOP_PROVIDER, source: DESKTOP_SETTINGS_SOURCE.DEFAULT };
}

type PersistedDesktopSettings = DesktopAiSettings & { providers?: DesktopCustomProvider[] };

function settingsFromReadable(read: DesktopProviderValid): PersistedDesktopSettings {
  const settings: PersistedDesktopSettings = { provider: read.provider };
  if (read.model !== undefined) settings.model = read.model;
  if (read.effort !== undefined) settings.effort = read.effort;
  if (read.cv !== undefined) settings.cv = read.cv;
  return settings;
}

export async function readDesktopProvider(
  env: DesktopEnv = process.env,
): Promise<DesktopProviderRead> {
  const path = configuredPath(env);
  if (path === null) return defaultRead();
  if (!isAbsolute(path)) {
    return { ok: false, reason: `${DESKTOP_SETTINGS_ENV} must be an absolute path.` };
  }
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    if (isMissingFile(error)) return defaultRead();
    return { ok: false, reason: 'The desktop settings file could not be read.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'The desktop settings file is not valid JSON.' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: 'The desktop settings file must contain a JSON object.' };
  }
  const document = parseDesktopSettingsDocument(parsed, true);
  if (!document) return { ok: false, reason: 'Invalid desktop AI settings.' };
  return {
    ok: true,
    ...document.settings,
    ...(document.providers.length > 0 ? { providers: document.providers } : {}),
    source: DESKTOP_SETTINGS_SOURCE.FILE,
  };
}

export async function writeDesktopProvider(
  env: DesktopEnv,
  provider: string,
): Promise<DesktopProviderWrite> {
  if (
    typeof provider !== 'string' ||
    (!isDesktopProvider(provider) && !isCustomDesktopProviderId(provider))
  ) {
    return { ok: false, message: 'Choose a supported provider.' };
  }
  const current = await readDesktopProvider(env);
  const customProviders = current.ok ? (current.providers ?? []) : [];
  const known =
    isDesktopProvider(provider) || customProviders.some((entry) => entry.id === provider);
  if (!known) return { ok: false, message: 'Choose a supported provider.' };
  if (current.ok && current.provider === provider) {
    const settings = settingsFromReadable(current);
    if (customProviders.length > 0) settings.providers = customProviders;
    return persistDesktopSettings(env, settings, providerSaveError);
  }
  const next: PersistedDesktopSettings = { provider };
  if (current.ok && current.cv) next.cv = current.cv;
  if (customProviders.length > 0) next.providers = customProviders;
  return persistDesktopSettings(env, next, providerSaveError);
}

function providerSaveError(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  return `Could not save the provider: ${detail}.`;
}

function stripProviders(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const copy: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'providers') continue;
    copy[key] = entry;
  }
  return copy;
}

export async function writeDesktopAiSettings(
  env: DesktopEnv,
  value: unknown,
): Promise<DesktopProviderWrite> {
  const embedded =
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.hasOwn(value, 'providers');
  if (embedded) {
    const document = parseDesktopSettingsDocument(value, false);
    if (!document) return { ok: false, message: 'Invalid desktop AI settings.' };
    const persisted: PersistedDesktopSettings = {
      ...document.settings,
      ...(document.providers.length > 0 ? { providers: document.providers } : {}),
    };
    return persistDesktopSettings(env, persisted, () => 'Could not save desktop AI settings.');
  }
  const current = await readDesktopProvider(env);
  const customProviders = current.ok ? (current.providers ?? []) : [];
  const settings = parseDesktopAiSettings(stripProviders(value), false, {
    providers: customProviders,
  });
  if (!settings) return { ok: false, message: 'Invalid desktop AI settings.' };
  const persisted: PersistedDesktopSettings = { ...settings };
  if (customProviders.length > 0) persisted.providers = customProviders;
  return persistDesktopSettings(env, persisted, () => 'Could not save desktop AI settings.');
}

export function slugifyProviderLabel(label: string): string {
  const ascii = label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const base = ascii
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return base.length > 0 ? base : 'provider';
}

function uniqueProviderId(label: string, existing: readonly DesktopCustomProvider[]): string {
  const base = slugifyProviderLabel(label);
  const taken = new Set<string>([...DESKTOP_PROVIDERS, ...existing.map((provider) => provider.id)]);
  if (!taken.has(base) && isCustomDesktopProviderId(base)) return base;
  let suffix = 2;
  for (;;) {
    const suffixText = `-${suffix}`;
    const trimmed = base.slice(0, 64 - suffixText.length).replace(/-+$/g, '') || 'provider';
    const candidate = `${trimmed}${suffixText}`;
    if (!taken.has(candidate) && isCustomDesktopProviderId(candidate)) return candidate;
    suffix += 1;
  }
}

export async function addDesktopProvider(
  env: DesktopEnv,
  value: unknown,
): Promise<DesktopProviderWrite> {
  const draft = parseDesktopProviderDraft(value);
  if (!draft) return { ok: false, message: 'Invalid custom provider settings.' };
  const current = await readDesktopProvider(env);
  if (!current.ok) return { ok: false, message: 'The desktop settings file is invalid.' };
  const existing = current.providers ?? [];
  if (existing.length >= MAX_CUSTOM_PROVIDERS) {
    return {
      ok: false,
      message: `No more than ${MAX_CUSTOM_PROVIDERS} custom providers can be saved.`,
    };
  }
  const provider = parseDesktopCustomProvider({
    id: uniqueProviderId(draft.label, existing),
    ...draft,
  });
  if (!provider) return { ok: false, message: 'Invalid custom provider settings.' };
  const settings = settingsFromReadable(current);
  settings.providers = [...existing, provider];
  return persistDesktopSettings(env, settings, providerSaveError);
}

export async function removeDesktopProvider(
  env: DesktopEnv,
  id: string,
): Promise<DesktopProviderWrite> {
  if (typeof id !== 'string' || !isCustomDesktopProviderId(id)) {
    return { ok: false, message: 'Unknown custom provider.' };
  }
  const current = await readDesktopProvider(env);
  if (!current.ok) return { ok: false, message: 'The desktop settings file is invalid.' };
  const existing = current.providers ?? [];
  if (!existing.some((provider) => provider.id === id)) {
    return { ok: false, message: 'Unknown custom provider.' };
  }
  if (current.provider === id || current.cv?.provider === id) {
    return { ok: false, message: 'Switch to another provider before removing this one.' };
  }
  const settings = settingsFromReadable(current);
  const remaining = existing.filter((provider) => provider.id !== id);
  if (remaining.length > 0) settings.providers = remaining;
  return persistDesktopSettings(env, settings, providerSaveError);
}

async function persistDesktopSettings(
  env: DesktopEnv,
  settings: DesktopAiSettings & { providers?: DesktopCustomProvider[] },
  saveError: (error: unknown) => string,
): Promise<DesktopProviderWrite> {
  const path = configuredPath(env);
  if (path === null || !isAbsolute(path)) {
    return {
      ok: false,
      message: `${DESKTOP_SETTINGS_ENV} must be an absolute path before a provider can be saved.`,
    };
  }
  const temporary = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await mkdir(dirname(path), { recursive: true });
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(settings)}\n`, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
    return { ok: true };
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    return { ok: false, message: saveError(error) };
  }
}

const runProbe: ProbeRunner = (binary, args, env) =>
  new Promise((resolve) => {
    let launch: ReturnType<typeof buildLocalLaunch>;
    try {
      launch = buildLocalLaunch(binary, args, { env: env as NodeJS.ProcessEnv });
    } catch {
      resolve(null);
      return;
    }
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(launch.command, launch.args, {
        env: env as NodeJS.ProcessEnv,
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments: launch.windowsVerbatimArguments,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      resolve(null);
      return;
    }
    let stdout = '';
    let bytes = 0;
    let settled = false;
    const finish = (value: ProbeOutcome | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        undefined;
      }
      finish(null);
    }, PROBE_TIMEOUT_MS);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > PROBE_OUTPUT_MAX_BYTES) {
        try {
          child.kill();
        } catch {
          undefined;
        }
        finish(null);
        return;
      }
      stdout += chunk;
    });
    child.stderr?.resume();
    child.on('error', () => finish(null));
    child.on('close', (code) => {
      if (code === 0) finish({ code: 0, stdout });
      else finish(typeof code === 'number' ? { code, stdout } : null);
    });
  });

export async function probeDesktopClis(
  env: DesktopEnv = process.env,
  run: ProbeRunner = runProbe,
): Promise<DesktopCliStatus[]> {
  const childEnv = buildProbeEnv(env);
  return Promise.all(
    DESKTOP_PROVIDERS.map(async (provider): Promise<DesktopCliStatus> => {
      try {
        const outcome = await run(PROBE_BINARY[provider], ['--version'], childEnv);
        if (outcome === null || outcome.code !== 0) {
          return { provider, available: false, version: null };
        }
        const line = outcome.stdout.trim().split(/\r?\n/)[0] ?? '';
        const clean = line.replace(/[^\x20-\x7e]/g, '').slice(0, 80);
        return { provider, available: true, version: clean.length > 0 ? clean : null };
      } catch {
        return { provider, available: false, version: null };
      }
    }),
  );
}
