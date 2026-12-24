import { type ChildProcess, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, win32 } from 'node:path';

export interface LocalLaunchSpec {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

export interface LocalLaunchOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  fileExists?: (path: string) => boolean;
  readTextFile?: (path: string) => string;
}

const PREFERRED_EXTENSIONS = [
  '.exe',
  '.com',
  '.cmd',
  '.bat',
  '.ps1',
  '.vbs',
  '.js',
  '.mjs',
  '.cjs',
];
const SUPPORTED_EXTENSIONS = new Set(PREFERRED_EXTENSIONS);

function defaultFileExists(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function defaultReadTextFile(path: string): string {
  return readFileSync(path, 'utf8');
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const upper = name.toUpperCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === upper && value !== undefined) return value;
  }
  return undefined;
}

function windowsExtensions(env: NodeJS.ProcessEnv): string[] {
  const raw = envValue(env, 'PATHEXT');
  const parsed = (raw ?? '')
    .split(';')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => SUPPORTED_EXTENSIONS.has(entry));
  const extensions = [...PREFERRED_EXTENSIONS];
  for (const extension of parsed) {
    if (!extensions.includes(extension)) extensions.push(extension);
  }
  return extensions;
}

function hasPathSeparator(value: string): boolean {
  return value.includes('/') || value.includes('\\');
}

function unwrapCommandShim(
  shimPath: string,
  fileExists: (path: string) => boolean,
  readTextFile: (path: string) => string,
): string | null {
  let text: string;
  try {
    text = readTextFile(shimPath);
  } catch {
    return null;
  }
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const match = /(?:%dp0%|%~dp0)[\\/]([^"\r\n]+?\.exe)/i.exec(line);
    if (!match?.[1]) continue;
    const relative = match[1].replaceAll('/', '\\');
    if (relative.toLowerCase() === 'node.exe') continue;
    const candidate = win32.resolve(dirname(shimPath), relative);
    if (fileExists(candidate)) return candidate;
  }
  return null;
}

function quoteCmdArgument(value: string): string {
  if (/["%\r\n\0]/.test(value)) {
    throw new Error(
      'The command or its arguments contain characters a .cmd launcher cannot pass safely.',
    );
  }
  return `"${value}"`;
}

function wrapWithCmd(
  resolved: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): LocalLaunchSpec {
  const comspec = envValue(env, 'COMSPEC') ?? 'cmd.exe';
  const parts = [quoteCmdArgument(resolved), ...args.map(quoteCmdArgument)];
  const commandLine = `"${parts.join(' ')}"`;
  return {
    command: comspec,
    args: ['/d', '/s', '/c', commandLine],
    windowsVerbatimArguments: true,
  };
}

function resolveOnWindows(
  binary: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  fileExists: (path: string) => boolean,
  readTextFile: (path: string) => string,
): LocalLaunchSpec {
  const extensions = windowsExtensions(env);
  let resolved: string | null = null;
  if (hasPathSeparator(binary)) {
    if (win32.extname(binary).length > 0) {
      resolved = binary;
    } else {
      resolved = extensions.map((extension) => `${binary}${extension}`).find(fileExists) ?? binary;
    }
  } else {
    const pathValue = envValue(env, 'PATH') ?? '';
    const directories = pathValue
      .split(';')
      .map((entry) => entry.trim().replace(/^"|"$/g, ''))
      .filter((entry) => entry.length > 0);
    const hasExtension = win32.extname(binary).length > 0;
    const candidates = hasExtension
      ? [binary]
      : extensions.map((extension) => `${binary}${extension}`);
    outer: for (const directory of directories) {
      for (const candidate of candidates) {
        const full = win32.join(directory, candidate);
        if (fileExists(full)) {
          resolved = full;
          break outer;
        }
      }
    }
  }
  if (resolved === null) return { command: binary, args: [...args] };
  const extension = win32.extname(resolved).toLowerCase();
  if (extension === '.cmd' || extension === '.bat') {
    const unwrapped = unwrapCommandShim(resolved, fileExists, readTextFile);
    if (unwrapped !== null) return { command: unwrapped, args: [...args] };
    return wrapWithCmd(resolved, args, env);
  }
  if (extension === '.ps1') {
    return {
      command: 'powershell.exe',
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        resolved,
        ...args,
      ],
    };
  }
  if (extension === '.vbs') {
    return { command: 'cscript.exe', args: ['//nologo', resolved, ...args] };
  }
  if (extension === '.js' || extension === '.mjs' || extension === '.cjs') {
    return { command: process.execPath, args: [resolved, ...args] };
  }
  return { command: resolved, args: [...args] };
}

export function buildLocalLaunch(
  binary: string,
  args: readonly string[],
  options: LocalLaunchOptions = {},
): LocalLaunchSpec {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return { command: binary, args: [...args] };
  const env = options.env ?? process.env;
  const fileExists = options.fileExists ?? defaultFileExists;
  const readTextFile = options.readTextFile ?? defaultReadTextFile;
  return resolveOnWindows(binary, args, env, fileExists, readTextFile);
}

export function killLocalProcess(child: ChildProcess): void {
  if (process.platform === 'win32' && child.pid !== undefined) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
      stdio: 'ignore',
      windowsHide: true,
    });
  }
  child.kill();
}
