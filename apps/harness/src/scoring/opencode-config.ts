import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { envValue } from '@jobs-finder/database/grok-env';

export const OPENCODE_AGENT = 'jobs-finder';

const CONFIG_FILES = ['config.json', 'opencode.json', 'opencode.jsonc'];
const KEPT_SETTINGS = [
  'provider',
  'providers',
  'enabled_providers',
  'disabled_providers',
  'model',
] as const;

function parseJsonc(text: string): Record<string, unknown> {
  const plain = text
    .replace(/^\uFEFF/, '')
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '$1')
    .replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, '$1');
  return JSON.parse(plain) as Record<string, unknown>;
}

function readProviderSettings(configDir: string): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const name of CONFIG_FILES) {
    const path = join(configDir, name);
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    let config: Record<string, unknown>;
    try {
      config = parseJsonc(text);
    } catch (error) {
      throw new Error(`opencode CLI settings in ${path} are not valid JSON`, { cause: error });
    }
    for (const key of KEPT_SETTINGS) {
      if (config[key] !== undefined) kept[key] = config[key];
    }
  }
  return kept;
}

export function prepareIsolatedOpencodeEnv(
  env: NodeJS.ProcessEnv,
  root: string,
): NodeJS.ProcessEnv {
  const home = envValue(env, 'USERPROFILE') ?? envValue(env, 'HOME');
  const configHome = envValue(env, 'XDG_CONFIG_HOME') ?? (home && join(home, '.config'));
  const configDir = join(root, 'config');
  const tempDir = join(root, 'temp');
  mkdirSync(configDir);
  mkdirSync(tempDir);
  const noTools = { '*': 'deny' };
  const config = {
    ...(configHome ? readProviderSettings(join(configHome, 'opencode')) : {}),
    permission: noTools,
    agent: {
      [OPENCODE_AGENT]: {
        mode: 'primary',
        prompt: 'Follow the instructions in the user message and reply only with what it asks for.',
        permission: noTools,
      },
    },
  };
  writeFileSync(join(configDir, 'opencode.json'), JSON.stringify(config), { mode: 0o600 });
  const isolated = Object.fromEntries(
    Object.entries(env).filter(([name]) => !['TEMP', 'TMP', 'TMPDIR'].includes(name.toUpperCase())),
  );
  return {
    ...isolated,
    TEMP: tempDir,
    TMP: tempDir,
    TMPDIR: tempDir,
    OPENCODE_CONFIG_DIR: configDir,
    OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    OPENCODE_DISABLE_CLAUDE_CODE: '1',
  } as unknown as NodeJS.ProcessEnv;
}
