import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { systemEnv } from '../src/launch-env';
import {
  buildDevBundles,
  DEV_USER_DATA_DIR,
  devElectronArgs,
  electronBinary,
  runWithPreservedDashboardFiles,
} from './dev-lib';

const DISPLAY_ENV = ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR'] as const;

function explicitUserData(args: readonly string[]): string | null {
  for (const arg of args) {
    if (arg.startsWith('--user-data-dir=')) return arg.slice('--user-data-dir='.length);
  }
  return null;
}

function devEnv(): Record<string, string> {
  const env = systemEnv(process.env);
  for (const name of DISPLAY_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

function forceKill(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } else {
    process.kill(pid, 'SIGKILL');
  }
}

async function main(): Promise<void> {
  const extraArgs = process.argv.slice(2).filter((arg) => arg !== '--');
  const explicit = explicitUserData(extraArgs);
  const userDataDir = explicit ?? DEV_USER_DATA_DIR;
  await buildDevBundles();
  if (explicit === null) await mkdir(userDataDir, { recursive: true });
  process.stdout.write(`[dev] isolated userData ${userDataDir}\n`);

  const code = await runWithPreservedDashboardFiles(async () => {
    const child = spawn(electronBinary(), devElectronArgs(userDataDir, extraArgs), {
      env: devEnv(),
      stdio: 'inherit',
      shell: false,
    });
    let killTimer: NodeJS.Timeout | null = null;
    const exited = new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (value) => resolve(value));
    });
    const stop = (): void => {
      if (process.platform !== 'win32') child.kill('SIGTERM');
      killTimer ??= setTimeout(() => forceKill(child.pid), 20_000);
      killTimer.unref();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      return await exited;
    } finally {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      if (killTimer !== null) clearTimeout(killTimer);
    }
  });
  process.exitCode = code ?? 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
