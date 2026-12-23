import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { systemEnv } from '../src/launch-env';
import { DESKTOP_DIR, STAGE_APP_DIR } from './lib/paths';
import { parseSmokeReport, smokeProblems } from './lib/smoke-result';
import { auditTree } from './lib/stage-fs';
import { assertNativeTarget, packagedExecutable } from './lib/targets';

const SMOKE_TIMEOUT_MS = 240_000;
const DISPLAY_ENV = ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR'];

interface Launch {
  command: string;
  args: string[];
}

function resolveLaunch(userData: string): Launch {
  const flags = ['--smoke-test', `--user-data-dir=${userData}`];
  if (process.argv.includes('--stage')) {
    const electron = createRequire(join(DESKTOP_DIR, 'package.json'))('electron') as string;
    return { command: electron, args: [STAGE_APP_DIR, ...flags] };
  }
  const installed = process.argv.find((arg) => arg.startsWith('--executable='));
  const executable = installed
    ? installed.slice('--executable='.length)
    : packagedExecutable(process.platform, process.arch);
  if (!existsSync(executable))
    throw new Error(`Not packaged: ${executable}. Run "pnpm desktop:package".`);
  return { command: executable, args: flags };
}

function isPortOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

function run(launch: Launch): Promise<{ code: number | null; output: string }> {
  const env = systemEnv(process.env);
  for (const name of DISPLAY_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return new Promise((resolve, reject) => {
    const child = spawn(launch.command, launch.args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Smoke timed out.\n${output.slice(-2000)}`));
    }, SMOKE_TIMEOUT_MS);
    child.once('error', reject);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

async function main(): Promise<void> {
  assertNativeTarget([]);
  const base = await mkdtemp(join(tmpdir(), 'jobs-finder-smoke-'));
  const userData = join(base, 'userData');
  try {
    const { code, output } = await run(resolveLaunch(userData));
    const report = parseSmokeReport(output);
    if (report === null) throw new Error(`No smoke report (exit ${code}).\n${output.slice(-2000)}`);
    const problems = smokeProblems(report, userData);
    if (code !== 0) problems.push(`exit code ${code}`);

    const pid = join(userData, 'database', 'cluster', 'postmaster.pid');
    if (existsSync(pid)) problems.push('PostgreSQL was left running (postmaster.pid present)');
    if (!existsSync(join(userData, 'database', 'credentials.json')))
      problems.push('no credentials file');
    const leftovers = await auditTree(userData);
    if (leftovers.some((f) => f.reason === 'forbidden-name' && /\.env/.test(f.path))) {
      problems.push('an environment file appeared in userData');
    }
    const port = Number(new URL(report.origin).port);
    if (await isPortOpen(port)) problems.push('the dashboard port is still open after exit');
    const top = (await readdir(userData)).sort().join(',');

    if (problems.length > 0)
      throw new Error(`Smoke failed: ${problems.join('; ')}\n${JSON.stringify(report)}`);
    console.log(
      `smoke ok: ${report.origin} migrations=${report.appliedMigrations} userData=[${top}] exit=${code}`,
    );
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
