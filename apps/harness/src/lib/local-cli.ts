import { spawn } from 'node:child_process';
import { buildLocalLaunch, killLocalProcess } from '@jobs-finder/database/local-launcher';
import { QuotaExhaustedError } from '../scoring/types';

export const DEFAULT_LOCAL_CLI_TIMEOUT_MS = 600_000;
export const PROBE_TIMEOUT_MS = 15_000;
export const KILL_GRACE_MS = 5_000;
export const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

const USAGE_LIMIT_PATTERN =
  /usage limit|usage_limit|exceeded.*quota|quota.*exceeded|insufficient_quota/i;

const ENV_ALLOWLIST = new Set(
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
    'COMMONPROGRAMFILES',
    'COMMONPROGRAMFILES(X86)',
    'COMMONPROGRAMW6432',
    'ALLUSERSPROFILE',
    'PUBLIC',
    'SYSTEMDRIVE',
    'OS',
    'PROCESSOR_ARCHITECTURE',
    'NUMBER_OF_PROCESSORS',
    'USERNAME',
    'USERDOMAIN',
    'COMPUTERNAME',
    'TEMP',
    'TMP',
    'TMPDIR',
    'USER',
    'LOGNAME',
    'SHELL',
    'LANG',
    'LANGUAGE',
    'TZ',
    'TERM',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_CACHE_HOME',
    'XDG_STATE_HOME',
    'XDG_RUNTIME_DIR',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
    'ALL_PROXY',
    'CODEX_HOME',
    'GROK_HOME',
    'CLAUDE_CONFIG_DIR',
  ].map((name) => name.toUpperCase()),
);

export interface LocalProcessOptions {
  binary: string;
  args: readonly string[];
  input: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  label: string;
  signal?: AbortSignal;
}

export interface LocalProcessResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

export interface LocalCliProbe {
  binary: string;
  available: boolean;
  version: string | null;
  error: string | null;
}

function isAllowedEnvName(name: string): boolean {
  const upper = name.toUpperCase();
  return ENV_ALLOWLIST.has(upper) || upper.startsWith('LC_');
}

export function buildNativeSessionEnv(
  baseEnv: NodeJS.ProcessEnv,
  extra: Partial<NodeJS.ProcessEnv> = {},
): NodeJS.ProcessEnv {
  const env: Partial<NodeJS.ProcessEnv> = {};
  for (const [name, value] of Object.entries(baseEnv)) {
    if (value !== undefined && isAllowedEnvName(name)) env[name] = value;
  }
  return { ...env, ...extra } as NodeJS.ProcessEnv;
}

export function isUsageLimitText(text: string): boolean {
  return USAGE_LIMIT_PATTERN.test(text);
}

export function classifyLocalFailure(label: string, detail: string, cause?: unknown): Error {
  if (isUsageLimitText(detail)) {
    return new QuotaExhaustedError(`${label} reported usage limit: ${detail}`, cause);
  }
  return new Error(`${label} exited with a failure: ${detail}`);
}

export function runLocalProcess(options: LocalProcessOptions): Promise<LocalProcessResult> {
  return new Promise<LocalProcessResult>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('aborted'));
      return;
    }

    let child: ReturnType<typeof spawn>;
    try {
      const launch = buildLocalLaunch(options.binary, options.args, { env: options.env });
      child = spawn(launch.command, launch.args, {
        cwd: options.cwd,
        env: options.env,
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments: launch.windowsVerbatimArguments,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(error);
      return;
    }

    const stdout: string[] = [];
    const stderr: string[] = [];
    let bytes = 0;
    let settled = false;

    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      fn();
    };

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      let exited = false;
      const done = (): void => {
        if (exited) return;
        exited = true;
        clearTimeout(grace);
        reject(error);
      };
      const grace = setTimeout(done, KILL_GRACE_MS);
      child.once('close', done);
      child.once('error', done);
      killLocalProcess(child);
    };

    const timer = setTimeout(
      () => fail(new Error(`${options.label} timed out after ${options.timeoutMs}ms`)),
      options.timeoutMs,
    );

    function onAbort(): void {
      fail(new Error('aborted'));
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const collect = (sink: string[]) => (chunk: string) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_OUTPUT_BYTES) {
        fail(new Error(`${options.label} produced more than ${MAX_OUTPUT_BYTES} bytes of output`));
        return;
      }
      sink.push(chunk);
    };

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', collect(stdout));
    child.stderr?.on('data', collect(stderr));

    child.on('error', (error) => {
      const code = (error as NodeJS.ErrnoException).code;
      const message =
        code === 'ENOENT'
          ? `${options.label} was not found (binary "${options.binary}")`
          : error.message;
      finish(() => reject(new Error(message, { cause: error })));
    });
    child.on('close', (code) =>
      finish(() => resolve({ stdout: stdout.join(''), stderr: stderr.join(''), code })),
    );

    child.stdin?.on('error', () => undefined);
    child.stdin?.end(options.input);
  });
}

export async function probeLocalCli(
  binary: string,
  prefixArgs: readonly string[] = [],
  env: NodeJS.ProcessEnv = process.env,
  timeoutMs: number = PROBE_TIMEOUT_MS,
): Promise<LocalCliProbe> {
  try {
    const result = await runLocalProcess({
      binary,
      args: [...prefixArgs, '--version'],
      input: '',
      cwd: process.cwd(),
      env: buildNativeSessionEnv(env),
      timeoutMs,
      label: binary,
    });
    if (result.code !== 0) {
      return {
        binary,
        available: false,
        version: null,
        error: `exit code ${String(result.code)} ${result.stderr}`.trim(),
      };
    }
    const version = result.stdout.trim().split(/\r?\n/)[0] ?? '';
    return { binary, available: true, version: version.length > 0 ? version : null, error: null };
  } catch (error) {
    return {
      binary,
      available: false,
      version: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
