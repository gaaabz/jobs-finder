import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import {
  type DesktopAiSettings,
  type DesktopCustomProvider,
  parseDesktopSettingsDocument,
} from '@jobs-finder/database/desktop-ai';
import { DEFAULT_DESKTOP_SCORING_PROVIDER } from './desktop-provider';

export const DESKTOP_SETTINGS_ENV = 'JOBS_FINDER_DESKTOP_SETTINGS';

export const DESKTOP_SETTINGS_SOURCE = {
  FILE: 'file',
  DEFAULT: 'default',
} as const;

export type DesktopSettingsSource =
  (typeof DESKTOP_SETTINGS_SOURCE)[keyof typeof DESKTOP_SETTINGS_SOURCE];

export interface DesktopSettingsValid extends DesktopAiSettings {
  ok: true;
  source: DesktopSettingsSource;
  providers?: DesktopCustomProvider[];
}

export interface DesktopSettingsInvalid {
  ok: false;
  reason: string;
}

export type DesktopSettingsResult = DesktopSettingsValid | DesktopSettingsInvalid;

export type DesktopSettingsReader = (path: string) => Promise<string>;

const readUtf8: DesktopSettingsReader = (path) => readFile(path, 'utf8');

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function invalid(reason: string): DesktopSettingsInvalid {
  return { ok: false, reason };
}

function providerOf(raw: string): DesktopSettingsResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return invalid('the desktop settings file is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return invalid('the desktop settings file must contain a JSON object');
  }
  const document = parseDesktopSettingsDocument(parsed, true);
  if (!document) return invalid('invalid desktop AI settings');
  return {
    ok: true,
    ...document.settings,
    ...(document.providers.length > 0 ? { providers: document.providers } : {}),
    source: DESKTOP_SETTINGS_SOURCE.FILE,
  };
}

export async function readDesktopSettings(
  env: NodeJS.ProcessEnv = process.env,
  read: DesktopSettingsReader = readUtf8,
): Promise<DesktopSettingsResult> {
  const path = env[DESKTOP_SETTINGS_ENV];
  if (path === undefined || path === '') {
    return {
      ok: true,
      provider: DEFAULT_DESKTOP_SCORING_PROVIDER,
      source: DESKTOP_SETTINGS_SOURCE.DEFAULT,
    };
  }
  if (!isAbsolute(path)) {
    return invalid(`${DESKTOP_SETTINGS_ENV} must be an absolute path`);
  }
  let raw: string;
  try {
    raw = await read(path);
  } catch (error) {
    if (isMissingFile(error)) {
      return {
        ok: true,
        provider: DEFAULT_DESKTOP_SCORING_PROVIDER,
        source: DESKTOP_SETTINGS_SOURCE.DEFAULT,
      };
    }
    return invalid('the desktop settings file could not be read');
  }
  return providerOf(raw);
}
