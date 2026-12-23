import { type ChildProcess, spawn } from 'node:child_process';
import type { ChildEnv } from './launch-env';
import { SHUTDOWN_MESSAGE } from './protocol';

const LOG_TAIL_LINES = 200;

export interface ManagedSpec {
  name: string;
  execPath: string;
  args: readonly string[];
  cwd: string;
  env: ChildEnv;
  graceful?: boolean;
  onLog?: (name: string, line: string) => void;
  onMessage?: (message: unknown, reply: (message: object) => void) => void;
}

export interface ManagedProcess {
  name: string;
  pid: number | undefined;
  isRunning(): boolean;
  exited: Promise<number | null>;
  logTail(): string[];
  stop(graceMs: number): Promise<void>;
}

function forceKill(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (process.platform === 'win32' && pid !== undefined) {
    return new Promise((resolve) => {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.once('error', () => {
        child.kill();
        resolve();
      });
      killer.once('exit', () => resolve());
    });
  }
  child.kill('SIGKILL');
  return Promise.resolve();
}

export function startManaged(spec: ManagedSpec): ManagedProcess {
  const stdio: ('ignore' | 'pipe' | 'ipc')[] = ['ignore', 'pipe', 'pipe'];
  if (spec.graceful) stdio.push('ipc');
  const child = spawn(spec.execPath, [...spec.args], {
    cwd: spec.cwd,
    env: spec.env,
    stdio,
    windowsHide: true,
    shell: false,
  });

  if (spec.onMessage) {
    const handle = spec.onMessage;
    child.on('message', (message) =>
      handle(message, (answer) => {
        if (child.connected) child.send(answer, () => undefined);
      }),
    );
  }

  const tail: string[] = [];
  const record = (chunk: Buffer): void => {
    for (const line of chunk.toString('utf8').split(/\r?\n/)) {
      if (line === '') continue;
      tail.push(line);
      if (tail.length > LOG_TAIL_LINES) tail.shift();
      spec.onLog?.(spec.name, line);
    }
  };
  child.stdout?.on('data', record);
  child.stderr?.on('data', record);

  let running = true;
  const exited = new Promise<number | null>((resolve) => {
    child.once('error', (error) => {
      tail.push(error.message);
      running = false;
      resolve(null);
    });
    child.once('exit', (code) => {
      running = false;
      resolve(code);
    });
  });

  return {
    name: spec.name,
    pid: child.pid,
    isRunning: () => running,
    exited,
    logTail: () => [...tail],
    async stop(graceMs: number): Promise<void> {
      if (!running) return;
      if (spec.graceful && child.connected) {
        try {
          child.send(SHUTDOWN_MESSAGE);
        } catch {
          child.kill();
        }
      } else {
        child.kill();
      }
      const timer = new Promise<'timeout'>((resolve) => {
        setTimeout(() => resolve('timeout'), graceMs).unref();
      });
      const outcome = await Promise.race([exited, timer]);
      if (outcome === 'timeout' && running) {
        await forceKill(child);
        await exited;
      }
    },
  };
}
