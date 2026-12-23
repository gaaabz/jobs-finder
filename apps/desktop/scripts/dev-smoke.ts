import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { systemEnv, TOKEN_HEADER } from '../src/launch-env';
import {
  buildDevBundles,
  DASHBOARD_AGENTS_FILE,
  devElectronArgs,
  electronBinary,
  NEXT_ENV_FILE,
  runWithPreservedDashboardFiles,
} from './dev-lib';
import { preserveBytes } from './lib/guard';
import { DASHBOARD_DIR } from './lib/paths';

const LOCAL_ORIGIN = 'http://127.0.0.1:';
const LAUNCH_TIMEOUT_MS = 180_000;
const STEP_TIMEOUT_MS = 90_000;
const EXIT_TIMEOUT_MS = 90_000;
const POLL_MS = 250;
const DISPLAY_ENV = ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR'] as const;
const FORBIDDEN_TEXT =
  /This page could not load|Application error|Forbidden|Sign in|Log in|Create account/i;

interface CdpMessage {
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message: string };
}

interface CdpEvent {
  seq: number;
  method: string;
  params: Record<string, unknown>;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface EvaluateResult {
  result?: { value?: unknown };
  exceptionDetails?: { text: string; exception?: { description?: string } };
}

interface DebugTarget {
  type: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

interface DebugVersion {
  webSocketDebuggerUrl: string;
}

interface Session {
  child: ChildProcess;
  exited: Promise<number | null>;
  debugPort: number;
  cdp: Cdp;
  output: () => string;
}

class Cdp {
  private nextId = 1;
  private sequence = 0;
  private readonly pending = new Map<number, Pending>();
  private readonly events: CdpEvent[] = [];

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as CdpMessage;
      if (message.id === undefined) {
        this.sequence += 1;
        if (typeof message.method === 'string') {
          this.events.push({
            seq: this.sequence,
            method: message.method,
            params: (message.params as Record<string, unknown> | undefined) ?? {},
          });
          if (this.events.length > 200) this.events.shift();
        }
        return;
      }
      const waiting = this.pending.get(message.id);
      if (waiting === undefined) return;
      this.pending.delete(message.id);
      if (message.error !== undefined) waiting.reject(new Error(message.error.message));
      else waiting.resolve(message.result);
    });
    socket.addEventListener('close', () => {
      for (const waiting of this.pending.values()) waiting.reject(new Error('CDP socket closed'));
      this.pending.clear();
    });
  }

  static connect(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener('open', () => resolve(new Cdp(socket)), { once: true });
      socket.addEventListener('error', () => reject(new Error(`CDP connection failed: ${url}`)), {
        once: true,
      });
    });
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.socket.close();
  }

  eventMark(): number {
    return this.sequence;
  }

  eventsSince(mark: number): CdpEvent[] {
    return this.events.filter((event) => event.seq > mark);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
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

async function getJson<T>(port: number, path: string): Promise<T> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`);
  return (await response.json()) as T;
}

async function evaluate(cdp: Cdp, expression: string): Promise<unknown> {
  const reply = (await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })) as EvaluateResult;
  if (reply.exceptionDetails !== undefined) {
    throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
  }
  return reply.result?.value;
}

async function pageText(cdp: Cdp): Promise<string> {
  try {
    return String((await evaluate(cdp, 'document.body ? document.body.innerText : ""')) ?? '');
  } catch {
    return '';
  }
}

async function waitFor(cdp: Cdp, label: string, expression: string): Promise<unknown> {
  const deadline = Date.now() + STEP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const value = await evaluate(cdp, expression).catch(() => null);
    if (value) return value;
    await sleep(POLL_MS);
  }
  const text = (await pageText(cdp)).replace(/\s+/g, ' ').slice(0, 600);
  throw new Error(`Timed out waiting for ${label}. Page text: ${text}`);
}

async function waitForOutput(
  session: Session,
  label: string,
  needle: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (session.output().includes(needle)) return;
    if (session.child.exitCode !== null) {
      throw new Error(`The app exited before ${label}.\n${session.output().slice(-4000)}`);
    }
    await sleep(POLL_MS);
  }
  throw new Error(`Timed out waiting for ${label}.\n${session.output().slice(-4000)}`);
}

const NAV_FILE = join(DASHBOARD_DIR, 'components', 'factory', 'top-bar.tsx');
const NAV_MARKER = "label: 'Search history'";

function navWithMarker(original: string, marker: string): string {
  if (!original.includes(NAV_MARKER)) {
    throw new Error('The expected navigation label was not found.');
  }
  return original.replace(NAV_MARKER, `label: '${marker}'`);
}

async function waitForHmrSocket(cdp: Cdp, mark: number): Promise<void> {
  const deadline = Date.now() + STEP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const events = cdp.eventsSince(mark);
    const created = events.filter((event) => event.method === 'Network.webSocketCreated');
    const responses = events.filter(
      (event) => event.method === 'Network.webSocketHandshakeResponseReceived',
    );
    for (const event of created) {
      const url = String(event.params.url ?? '');
      if (!url.startsWith('ws://127.0.0.1:')) continue;
      const requestId = event.params.requestId;
      const accepted = responses.some((response) => {
        const responseParams = response.params as {
          requestId?: string;
          response?: { status?: number };
        };
        return responseParams.requestId === requestId && responseParams.response?.status === 101;
      });
      if (accepted) return;
    }
    await sleep(POLL_MS);
  }
  const seen = cdp.eventsSince(mark).map((event) => event.method);
  throw new Error(`Timed out waiting for the HMR WebSocket. Events: ${seen.join(', ')}`);
}

function isolatePath(base: string, env: Record<string, string>): Promise<void> {
  return mkdir(join(base, 'bin'), { recursive: true }).then(() => {
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === 'PATH') delete env[key];
    }
    const bin = join(base, 'bin');
    const nodeDir = dirname(process.execPath);
    const system = process.env.SystemRoot ?? 'C:\\Windows';
    env.PATH =
      process.platform === 'win32'
        ? `${bin};${nodeDir};${join(system, 'System32')}`
        : `${bin}:${nodeDir}`;
  });
}

async function forceKillTree(child: ChildProcess): Promise<void> {
  if (process.platform === 'win32' && child.pid !== undefined) {
    await new Promise<void>((resolve) => {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.once('error', () => {
        child.kill();
        resolve();
      });
      killer.once('exit', () => resolve());
    });
  } else {
    child.kill('SIGKILL');
  }
}

async function launch(userData: string, env: Record<string, string>): Promise<Session> {
  const debugPort = await freePort();
  const child = spawn(
    electronBinary(),
    devElectronArgs(userData, [`--remote-debugging-port=${debugPort}`]),
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  const collect = (chunk: Buffer): void => {
    output = `${output}${chunk.toString('utf8')}`.slice(-12_000);
  };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));

  try {
    const deadline = Date.now() + LAUNCH_TIMEOUT_MS;
    let target: DebugTarget | undefined;
    while (target === undefined && Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`The app exited early (${child.exitCode}).\n${output.slice(-4000)}`);
      }
      const targets = await getJson<DebugTarget[]>(debugPort, '/json/list').catch(() => []);
      target = targets.find(
        (candidate) =>
          candidate.type === 'page' &&
          candidate.url.startsWith(LOCAL_ORIGIN) &&
          candidate.webSocketDebuggerUrl !== undefined,
      );
      if (target === undefined) await sleep(500);
    }
    if (target?.webSocketDebuggerUrl === undefined) {
      throw new Error(`No dashboard window appeared.\n${output.slice(-4000)}`);
    }
    const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
    return { child, exited, debugPort, cdp, output: () => output };
  } catch (error) {
    if (child.exitCode === null) await forceKillTree(child);
    throw error;
  }
}

async function shutdown(session: Session): Promise<number | null> {
  const version = await getJson<DebugVersion>(session.debugPort, '/json/version');
  const browser = await Cdp.connect(version.webSocketDebuggerUrl);
  await browser.send('Browser.close').catch(() => undefined);
  browser.close();
  session.cdp.close();
  const code = await new Promise<number | null | 'timeout'>((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), EXIT_TIMEOUT_MS);
    session.exited.then((value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
  if (code === 'timeout') {
    await forceKillTree(session.child);
    throw new Error(
      `The app did not exit after the window closed.\n${session.output().slice(-4000)}`,
    );
  }
  return code;
}

async function probeStatus(url: string, headers: Record<string, string> = {}): Promise<number> {
  const response = await fetch(url, { headers, redirect: 'error' });
  await response.body?.cancel();
  return response.status;
}

async function verify(
  session: Session,
  userData: string,
  originalNav: string,
): Promise<{ origin: string; port: number }> {
  const { cdp } = session;
  await cdp.send('Network.enable');
  const origin = String(
    await waitFor(
      cdp,
      'the loopback origin',
      `location.origin.startsWith(${JSON.stringify(LOCAL_ORIGIN)}) && location.origin`,
    ),
  );
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  await waitFor(
    cdp,
    'the dashboard to render',
    `document.readyState === 'complete' && document.title === 'Set up · Jobs Finder'`,
  );
  const dashboard = await pageText(cdp);
  assert.match(dashboard, /Set up your job search/);
  assert.doesNotMatch(dashboard, FORBIDDEN_TEXT);
  assert.equal(await evaluate(cdp, `typeof window.exportCv`), 'function');
  assert.equal(
    await evaluate(cdp, `[typeof require, typeof process, typeof module].join(',')`),
    'undefined,undefined,undefined',
  );

  const withoutToken = await probeStatus(`${origin}/`);
  const wrongToken = await probeStatus(`${origin}/`, { [TOKEN_HEADER]: '0'.repeat(64) });
  assert.equal(withoutToken, 403);
  assert.equal(wrongToken, 403);

  await waitForOutput(session, 'the harness to start', 'harness started', 60_000);
  assert.equal(existsSync(join(userData, 'database', 'credentials.json')), true);
  assert.equal(existsSync(join(userData, 'database', 'cluster', 'PG_VERSION')), true);

  const socketMark = cdp.eventMark();
  await cdp.send('Page.navigate', { url: `${origin}/profile` });
  await waitFor(
    cdp,
    'the profile page with the local database',
    `location.pathname === '/profile' && document.readyState === 'complete' && document.title === 'Your profile · Jobs Finder' && document.body.innerText.includes('Fill in your profile by hand')`,
  );
  assert.doesNotMatch(await pageText(cdp), FORBIDDEN_TEXT);
  await waitForHmrSocket(cdp, socketMark);

  await sleep(500);
  await writeFile(NAV_FILE, navWithMarker(originalNav, 'HMR_MARKER_BETA'));
  await waitFor(
    cdp,
    'the HMR update without manual navigation',
    `location.pathname === '/profile' && document.querySelector('a[aria-label=HMR_MARKER_BETA]') !== null`,
  );

  const output = session.output();
  assert.doesNotMatch(
    output,
    /Blocked cross-origin request|Cross-origin access to Next\.js dev resources is blocked/,
  );
  const port = Number(new URL(origin).port);
  return { origin, port };
}

async function main(): Promise<void> {
  const base = await mkdtemp(join(tmpdir(), 'jobs-finder-dev-smoke-'));
  const userData = join(base, 'userData');
  const home = join(base, 'home');
  const originalNextEnv = await readFile(NEXT_ENV_FILE);
  const originalAgents = await readFile(DASHBOARD_AGENTS_FILE);
  const originalNav = await readFile(NAV_FILE);
  const originalNavText = originalNav.toString('utf8');

  try {
    await mkdir(home, { recursive: true });
    const env: Record<string, string> = {
      ...systemEnv(process.env),
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: join(home, '.codex'),
      CLAUDE_CONFIG_DIR: join(home, '.claude'),
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_DATA_HOME: join(home, '.local', 'share'),
      XDG_CACHE_HOME: join(home, '.cache'),
      XDG_STATE_HOME: join(home, '.local', 'state'),
    };
    await isolatePath(base, env);
    for (const name of DISPLAY_ENV) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }

    navWithMarker(originalNavText, 'HMR_MARKER_BETA');
    await buildDevBundles();

    let result: { origin: string; port: number } | null = null;
    await preserveBytes(NAV_FILE, () =>
      runWithPreservedDashboardFiles(async () => {
        const session = await launch(userData, env);
        let failure: unknown = null;
        let code: number | null = null;
        try {
          result = await verify(session, userData, originalNavText);
        } catch (error) {
          failure = error;
        }
        try {
          code = await shutdown(session);
        } catch (error) {
          if (failure === null) failure = error;
        }
        if (failure !== null) {
          const detail = failure instanceof Error ? failure.message : String(failure);
          throw new Error(`${detail}\n${session.output().slice(-4000)}`);
        }
        assert.equal(code, 0, session.output().slice(-4000));
        const done = result as { origin: string; port: number } | null;
        assert.ok(done);
        assert.equal(
          existsSync(join(userData, 'database', 'cluster', 'postmaster.pid')),
          false,
          'PostgreSQL was left running',
        );
        assert.equal(await isPortOpen(done.port), false, 'the dashboard port is still open');
      }),
    );

    assert.equal(Buffer.compare(await readFile(NEXT_ENV_FILE), originalNextEnv), 0);
    assert.equal(Buffer.compare(await readFile(DASHBOARD_AGENTS_FILE), originalAgents), 0);
    assert.equal(Buffer.compare(await readFile(NAV_FILE), originalNav), 0);
    const done = result as { origin: string; port: number } | null;
    assert.ok(done);
    console.log(
      `dev smoke ok: ${done.origin} hmr=updated preload=ok db=ready harness=ready nextEnv=preserved exit=0`,
    );
  } finally {
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(
      () => undefined,
    );
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
