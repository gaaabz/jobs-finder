import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { loadPostgresBinaries, type PostgresBinaries } from './binaries';

export const LOOPBACK_HOST = '127.0.0.1';

const CLUSTER_ROLE = 'jobs_finder';
const CLUSTER_DATABASE = 'postgres';
const READY_MESSAGE = 'database system is ready to accept connections';
const START_ATTEMPTS = 5;
const START_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_SECONDS = 30;
const LOG_TAIL_LINES = 200;
const ENV_ALLOWLIST = [
  'PATH',
  'SystemRoot',
  'windir',
  'COMSPEC',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOME',
  'USERPROFILE',
] as const;

export interface ClusterPaths {
  root: string;
  cluster: string;
  staging: string;
  credentials: string;
}

export interface ClusterCredentials {
  user: string;
  password: string;
}

export interface RunningCluster {
  host: string;
  port: number;
  database: string;
  databaseUrl: string;
  freshInstall: boolean;
  logTail(): string[];
  stop(): Promise<void>;
}

export interface ClusterOptions {
  onLog?: (line: string) => void;
}

const running = new Set<string>();

export function clusterPaths(userDataDir: string): ClusterPaths {
  const root = join(userDataDir, 'database');
  return {
    root,
    cluster: join(root, 'cluster'),
    staging: join(root, 'cluster.initializing'),
    credentials: join(root, 'credentials.json'),
  };
}

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { LC_MESSAGES: 'C' };
  for (const name of ENV_ALLOWLIST) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

function isCredentials(value: unknown): value is ClusterCredentials {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ClusterCredentials).user === 'string' &&
    typeof (value as ClusterCredentials).password === 'string'
  );
}

async function ensureCredentials(paths: ClusterPaths): Promise<ClusterCredentials> {
  if (existsSync(paths.credentials)) {
    const parsed: unknown = JSON.parse(await readFile(paths.credentials, 'utf8'));
    if (!isCredentials(parsed)) throw new Error('The local database credentials file is invalid.');
    return parsed;
  }
  const credentials: ClusterCredentials = {
    user: CLUSTER_ROLE,
    password: randomBytes(32).toString('base64url'),
  };
  const pending = `${paths.credentials}.tmp`;
  await writeFile(pending, JSON.stringify(credentials), { mode: 0o600 });
  await rename(pending, paths.credentials);
  return credentials;
}

async function initialiseCluster(
  paths: ClusterPaths,
  credentials: ClusterCredentials,
  onLog: (line: string) => void,
): Promise<boolean> {
  if (existsSync(join(paths.cluster, 'PG_VERSION'))) return false;
  if (existsSync(paths.cluster)) {
    throw new Error(`${paths.cluster} exists but is not an initialised PostgreSQL cluster.`);
  }

  await rm(paths.staging, { recursive: true, force: true });
  const initializer = new EmbeddedPostgres({
    databaseDir: paths.staging,
    user: credentials.user,
    password: credentials.password,
    authMethod: 'scram-sha-256',
    persistent: true,
    initdbFlags: [
      '--encoding=UTF8',
      '--locale-provider=builtin',
      '--builtin-locale=C.UTF-8',
      '--locale=C',
      '--data-checksums',
    ],
    onLog,
    onError: (message) => onLog(String(message)),
  });
  await initializer.initialise();
  await rename(paths.staging, paths.cluster);
  return true;
}

function reservePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, LOOPBACK_HOST, () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function runControl(
  binaries: PostgresBinaries,
  args: string[],
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(binaries.pg_ctl, args, {
      env: childEnv(),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    child.on('error', (error) => resolve({ code: null, output: error.message }));
    child.on('close', (code) => resolve({ code, output }));
  });
}

function waitForClose(closed: Promise<void>, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    closed.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

interface Launch {
  child: ChildProcess;
  port: number;
  closed: Promise<void>;
}

async function launch(
  binaries: PostgresBinaries,
  paths: ClusterPaths,
  record: (chunk: string) => void,
  failure: () => string,
): Promise<Launch> {
  for (let attempt = 1; attempt <= START_ATTEMPTS; attempt++) {
    const port = await reservePort();
    const child = spawn(
      binaries.postgres,
      [
        '-D',
        paths.cluster,
        '-p',
        String(port),
        '-c',
        `listen_addresses=${LOOPBACK_HOST}`,
        '-c',
        'unix_socket_directories=',
      ],
      { env: childEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    child.stdout?.on('data', (chunk: Buffer) => record(chunk.toString('utf8')));

    const ready = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), START_TIMEOUT_MS);
      let seen = '';
      let settled = false;
      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        record(text);
        if (settled) return;
        seen += text;
        if (seen.includes(READY_MESSAGE)) {
          settled = true;
          clearTimeout(timer);
          resolve(true);
        }
      });
      child.on('error', () => resolve(false));
      child.on('exit', () => {
        clearTimeout(timer);
        resolve(false);
      });
    });

    if (ready) return { child, port, closed };

    if (child.exitCode === null && child.signalCode === null) child.kill();
    await waitForClose(closed, 5_000);
    const addressTaken = /address already in use|could not bind|Only one usage/i.test(failure());
    if (!addressTaken || attempt === START_ATTEMPTS) {
      throw new Error(`PostgreSQL did not start. Last output:\n${failure()}`);
    }
  }
  throw new Error('PostgreSQL did not start.');
}

export async function startCluster(
  userDataDir: string,
  options: ClusterOptions = {},
): Promise<RunningCluster> {
  const paths = clusterPaths(userDataDir);
  if (running.has(paths.root)) {
    throw new Error(`The local database at ${paths.root} is already running in this process.`);
  }
  running.add(paths.root);

  try {
    const tail: string[] = [];
    let pending = '';
    const emit = (line: string) => {
      tail.push(line);
      if (tail.length > LOG_TAIL_LINES) tail.shift();
      options.onLog?.(line);
    };
    const record = (chunk: string) => {
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      for (const line of lines) if (line.length > 0) emit(line);
    };

    await mkdir(paths.root, { recursive: true });
    const binaries = await loadPostgresBinaries();
    const credentials = await ensureCredentials(paths);
    const freshInstall = await initialiseCluster(paths, credentials, emit);

    if (existsSync(join(paths.cluster, 'postmaster.pid'))) {
      await runControl(binaries, ['stop', '-D', paths.cluster, '-m', 'fast', '-w']);
    }

    const { child, port, closed } = await launch(binaries, paths, record, () => tail.join('\n'));
    let stopping: Promise<void> | null = null;
    const stop = (): Promise<void> => {
      stopping ??= (async () => {
        try {
          await runControl(binaries, [
            'stop',
            '-D',
            paths.cluster,
            '-m',
            'fast',
            '-w',
            '-t',
            String(STOP_TIMEOUT_SECONDS),
          ]);
          const exited = await waitForClose(closed, (STOP_TIMEOUT_SECONDS + 5) * 1000);
          if (!exited) {
            child.kill();
            await waitForClose(closed, 5_000);
          }
        } finally {
          running.delete(paths.root);
        }
      })();
      return stopping;
    };

    const databaseUrl = `postgresql://${credentials.user}:${credentials.password}@${LOOPBACK_HOST}:${port}/${CLUSTER_DATABASE}`;
    return {
      host: LOOPBACK_HOST,
      port,
      database: CLUSTER_DATABASE,
      databaseUrl,
      freshInstall,
      logTail: () => [...tail],
      stop,
    };
  } catch (error) {
    running.delete(paths.root);
    throw error;
  }
}
