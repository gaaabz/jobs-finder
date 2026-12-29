import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { systemEnv } from '../src/launch-env';
import {
  fixtureModel,
  frontendCv,
  isolateClis,
  missingSkill,
  openJob,
  seedOffer,
  syntheticCv,
} from './cv-fixture';
import { packagedExecutable } from './lib/targets';

const EXECUTABLE = packagedExecutable(process.platform, process.arch);
const DISPLAY_ENV = ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR'];
const LAUNCH_TIMEOUT_MS = 240_000;
const STEP_TIMEOUT_MS = 90_000;
const EXIT_TIMEOUT_MS = 90_000;
const POLL_MS = 250;
const LOCAL_ORIGIN = 'http://127.0.0.1:';
const SYNTHETIC_NAME = 'Synthetic Candidate';
const SYNTHETIC_KEYWORDS = 'synthetic-engineer';
const FORBIDDEN_TEXT =
  /This page could not load|Application error|Forbidden|Sign in|Log in|Create account/i;

const FACTORY_TITLE = 'Job Factory · Jobs Finder';

interface CdpMessage {
  id?: number;
  result?: unknown;
  error?: { message: string };
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface Point {
  x: number;
  y: number;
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
  private readonly pending = new Map<number, Pending>();

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as CdpMessage;
      if (message.id === undefined) return;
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
  const panel = await evaluate(cdp, `document.querySelector('[role=dialog]')?.innerText`);
  const text = String(panel ?? (await pageText(cdp)))
    .replace(/\s+/g, ' ')
    .slice(0, 600);
  throw new Error(`Timed out waiting for ${label}. Page text: ${text}`);
}

async function navigate(
  cdp: Cdp,
  origin: string,
  path: string,
  landing: string = path,
): Promise<void> {
  await cdp.send('Page.navigate', { url: `${origin}${path}` });
  await waitFor(
    cdp,
    `${path} to load on ${landing}`,
    `location.pathname === ${JSON.stringify(landing)} && document.readyState === 'complete'`,
  );
}

async function pointOf(cdp: Cdp, elementExpression: string): Promise<Point | null> {
  const value = await evaluate(
    cdp,
    `(() => {
      const el = ${elementExpression};
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return null;
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`,
  );
  return value === null || value === undefined ? null : (value as Point);
}

async function click(cdp: Cdp, label: string, elementExpression: string): Promise<void> {
  let point: Point | null = null;
  const deadline = Date.now() + STEP_TIMEOUT_MS;
  let previous: Point | null = null;
  while (point === null && Date.now() < deadline) {
    const current = await pointOf(cdp, elementExpression).catch(() => null);
    if (current && previous?.x === current.x && previous.y === current.y) point = current;
    else await sleep(POLL_MS);
    previous = current;
  }
  if (point === null) throw new Error(`${label} has no layout box`);
  const base = { x: point.x, y: point.y, button: 'left', clickCount: 1 };
  await cdp.send('Input.dispatchMouseEvent', { ...base, type: 'mouseMoved' });
  await cdp.send('Input.dispatchMouseEvent', { ...base, type: 'mousePressed' });
  await cdp.send('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased' });
}

async function typeInto(
  cdp: Cdp,
  label: string,
  elementExpression: string,
  text: string,
): Promise<void> {
  await click(cdp, label, elementExpression);
  await evaluate(cdp, `(${elementExpression}).select()`);
  await cdp.send('Input.insertText', { text });
}

function buttonByText(text: string): string {
  return `[...document.querySelectorAll('button')].findLast((b) => b.textContent.trim() === ${JSON.stringify(text)} && b.offsetParent !== null)`;
}

const chosen = { provider: 'CLAUDE_LOCAL', model: fixtureModel, effort: 'high' };
const cv = { provider: 'CLAUDE_LOCAL', model: 'fixture-cv', effort: 'medium' };

async function choose(cdp: Cdp, name: string, value: string): Promise<void> {
  const select = `document.querySelector('select[name="${name}"]')`;
  await waitFor(cdp, name, `${select} && !${select}.disabled`);
  await evaluate(
    cdp,
    `(() => {
      const el = ${select};
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })()`,
  );
  assert.equal(await evaluate(cdp, `${select}.value`), value);
}

const modelLabel = 'AI model: Fixture Fast, High';
const cvModelLabel = 'Model for my CV: Fixture CV, Medium';

function picker(label: string): string {
  return `document.querySelector('.fc-modal .fc-ai[aria-label^=${JSON.stringify(`${label}:`)}]')`;
}

async function pickModel(cdp: Cdp, label: string, model: string, effort: string): Promise<void> {
  await click(cdp, label, picker(label));
  await click(
    cdp,
    model,
    `[...document.querySelectorAll('.fc-models [cmdk-item]')].find((i) => i.textContent.startsWith(${JSON.stringify(model)}))`,
  );
  await click(
    cdp,
    `${model} ${effort}`,
    `[...document.querySelectorAll('.fc-models__effort button')].find((b) => b.textContent.startsWith(${JSON.stringify(effort)}))`,
  );
  await waitFor(
    cdp,
    `${label} chosen`,
    `${picker(label)}.getAttribute('aria-label') === ${JSON.stringify(`${label}: ${model}, ${effort}`)}`,
  );
  await pressEscape(cdp);
  await waitFor(cdp, 'the picker to close', `document.querySelector('.fc-models') === null`);
}

async function savedModel(userData: string, expected: unknown): Promise<void> {
  const deadline = Date.now() + STEP_TIMEOUT_MS;
  while (
    Date.now() < deadline &&
    !isDeepStrictEqual(await readSettingsFile(userData).catch(() => null), expected)
  )
    await sleep(POLL_MS);
  assert.deepEqual(await readSettingsFile(userData), expected);
}

async function openSources(cdp: Cdp): Promise<Record<string, string>> {
  await click(cdp, 'Sources', `document.querySelector('.fc-sources-trigger')`);
  await waitFor(cdp, 'the source switch', `Object.keys(${sourceState()}).length >= 6`);
  return (await evaluate(cdp, sourceState())) as Record<string, string>;
}

async function pressEscape(cdp: Cdp): Promise<void> {
  const key = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 };
  await cdp.send('Input.dispatchKeyEvent', { ...key, type: 'keyDown' });
  await cdp.send('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
}

async function closePanel(cdp: Cdp): Promise<void> {
  await pressEscape(cdp);
  await waitFor(
    cdp,
    'the factory without a panel',
    `location.pathname === '/' && document.querySelector('[role=dialog]') === null`,
  );
}

function sourceState(): string {
  return `Object.fromEntries([...(([...document.querySelectorAll('fieldset')].find((f) => f.querySelector('legend')?.textContent === 'Sources searched'))?.querySelectorAll('button') ?? [])].map((b) => [b.textContent.trim(), b.getAttribute('aria-pressed')]))`;
}

const striderCard = `document.getElementById('search-STRIDER')`;
const striderKeywords = `${striderCard}?.querySelector('form input')`;

async function openSearches(cdp: Cdp) {
  const link = `[...document.querySelectorAll('.fc-actions a')].find((a) => a.textContent.trim() === 'Search settings')`;
  await click(cdp, 'Search settings', link);
  await waitFor(cdp, 'the Strider card', `${striderCard} !== null`);
  const text = await pageText(cdp);
  for (const source of ['LinkedIn', 'Somewhere', 'Automatic searches', 'Excluded companies'])
    assert.ok(text.includes(source), source);
  assert.doesNotMatch(text, /log ?in|password|vault/i);
}

async function uploadCv(cdp: Cdp, file: string): Promise<void> {
  const { result } = (await cdp.send('Runtime.evaluate', {
    expression: `document.getElementById('local-cvs')`,
  })) as { result: { objectId: string } };
  assert.ok(result.objectId);
  await cdp.send('DOM.setFileInputFiles', { objectId: result.objectId, files: [file] });
}

function labelled(label: string): string {
  return `document.querySelector('button[aria-label="${label}"]')`;
}

async function frontendHtml(cdp: Cdp): Promise<string> {
  return String(
    await evaluate(cdp, `fetch('/api/desktop/cv?role=FRONTEND').then((r) => r.text())`),
  );
}

async function addMissingSkill(cdp: Cdp): Promise<void> {
  await click(cdp, 'the missing skill', labelled(`I have ${missingSkill}`));
  await waitFor(
    cdp,
    'the skill form',
    `document.querySelector('[name=skill-name]')?.value === '${missingSkill}'`,
  );
  await choose(cdp, 'skill-entry', 'Example Labs, 2020 to 2024');
  const detail = `document.querySelector('[name=skill-detail]')`;
  await waitFor(cdp, 'the line for that job', `${detail} !== null`);
  await typeInto(cdp, 'the line', detail, 'Moved the design system to shadcn/ui.');
  await waitFor(
    cdp,
    'the preview',
    `document.querySelector('[role=dialog]').innerText.includes('Example Labs, 2020 to 2024: Moved')`,
  );
  await click(cdp, 'Add to my CV', buttonByText('Add to my CV'));
  await waitFor(
    cdp,
    'the offer to score again',
    `(${buttonByText('Score this job again')}) != null && document.querySelector('[role=dialog]') === null`,
  );
  await waitFor(
    cdp,
    'the skill marked',
    `${labelled(`Edit ${missingSkill}, already added`)} !== null`,
  );
  const html = await frontendHtml(cdp);
  assert.ok(
    html.includes('<li>Built React interfaces.</li><li>Moved the design system to shadcn/ui.</li>'),
    html,
  );
}

async function answerForNewCv(cdp: Cdp, base: string): Promise<void> {
  await waitFor(
    cdp,
    'the interactive CV upload',
    `Object.keys(document.getElementById('local-cvs') ?? {}).some((key) => key.startsWith('__reactProps'))`,
  );
  await uploadCv(cdp, await syntheticCv(base, true));
  const add = labelled(`Add ${missingSkill} to my CV`);
  await waitFor(cdp, 'the question about the saved skill', `${add} !== null`);
  assert.ok(!(await frontendHtml(cdp)).includes(missingSkill), 'nothing is added before asking');
  await click(cdp, 'Add to my CV', add);
  const detail = `document.querySelector('[name=skill-detail]')`;
  await waitFor(cdp, 'the kept line', `${detail}?.value.startsWith('Moved the design')`);
  await click(cdp, 'Add to my CV', buttonByText('Add to my CV'));
  await waitFor(cdp, 'no question left', `${add} === null && ${detail} === null`);
  assert.ok((await frontendHtml(cdp)).includes('Moved the design system to shadcn/ui.'));
}

async function checkSpinner(cdp: Cdp): Promise<void> {
  const spin = `(() => {
    const el = document.body.appendChild(document.createElement('i'));
    el.className = 'animate-spin';
    const { animationName, animationDuration } = getComputedStyle(el);
    el.remove();
    return animationName + ' ' + animationDuration;
  })()`;
  for (const [value, expected] of [
    ['reduce', 'spin 0s'],
    ['no-preference', 'spin 1s'],
  ]) {
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value }],
    });
    assert.equal(await evaluate(cdp, spin), expected);
  }
  await cdp.send('Emulation.setEmulatedMedia', { features: [] });
}

async function onboard(cdp: Cdp, base: string, userData: string) {
  await pickModel(cdp, 'AI model', 'Fixture Fast', 'High');
  await click(cdp, 'Continue', buttonByText('Continue'));
  const input = `document.getElementById('local-cvs')`;
  await waitFor(cdp, 'the CV step', `${input} !== null`);
  assert.deepEqual(await readSettingsFile(userData), chosen);
  assert.equal(await evaluate(cdp, `${input}.disabled`), true);
  for (const name of ['Frontend Engineer', 'Backend Engineer', 'QA Engineer']) {
    await click(cdp, name, buttonByText(name));
  }
  await waitFor(cdp, 'the CV upload', `!${input}.disabled`);
  await uploadCv(cdp, await syntheticCv(base));
  await waitFor(
    cdp,
    'the search step',
    `document.body.innerText.includes('Frontend Engineer, Backend Engineer, QA Engineer.')`,
  );
  await click(cdp, 'Change positions', buttonByText('Change positions'));
  await waitFor(cdp, 'the positions', `${input} !== null`);
  await click(cdp, 'QA Engineer', buttonByText('QA Engineer'));
  await click(cdp, 'Update my CVs', buttonByText('Update my CVs'));
  await waitFor(
    cdp,
    'the CVs without QA',
    `document.body.innerText.includes('Frontend Engineer, Backend Engineer. Each job')`,
  );
}

async function checkFactoryRests(cdp: Cdp): Promise<void> {
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await click(cdp, 'factory view', buttonByText('Factory'));
  await evaluate(
    cdp,
    `(() => {
      const gl = WebGL2RenderingContext.prototype;
      const draw = gl.drawElements;
      window.draws = 0;
      gl.drawElements = function (...args) {
        window.draws += 1;
        return draw.apply(this, args);
      };
    })()`,
  );
  const draws = () =>
    evaluate(
      cdp,
      `new Promise((done) => setTimeout(() => {
        window.draws = 0;
        setTimeout(() => done(window.draws), 500);
      }, 100))`,
    );
  const focus = (on: boolean) =>
    evaluate(
      cdp,
      `document.hasFocus = () => ${on}; window.dispatchEvent(new Event('${on ? 'focus' : 'blur'}'))`,
    );
  await waitFor(cdp, 'the factory to draw', 'window.draws > 0');
  await focus(false);
  assert.equal(await draws(), 0, 'the factory rests without focus');
  await focus(true);
  assert.notEqual(await draws(), 0, 'the factory draws again with focus');
  await openSearches(cdp);
  assert.equal(await draws(), 0, 'the factory rests under a panel');
  await closePanel(cdp);
  assert.notEqual(await draws(), 0, 'the factory draws again without the panel');
}

async function checkRoleCvs(cdp: Cdp) {
  const text = await pageText(cdp);
  assert.match(text, /Frontend Engineer/);
  assert.match(text, /Backend Engineer/);
  assert.equal(await evaluate(cdp, 'typeof window.exportCv'), 'function');
  const path = '/api/desktop/cv?role=FRONTEND';
  const unauthenticated = await fetch(new URL(path, await originOf(cdp)), { redirect: 'error' });
  assert.equal(unauthenticated.status, 403);
  await unauthenticated.body?.cancel();
  const result = (await evaluate(
    cdp,
    `fetch('${path}', {redirect:'error',cache:'no-store'}).then(async r => ({
      status: r.status, cache: r.headers.get('cache-control'),
      policy: r.headers.get('content-security-policy'), html: await r.text()
    }))`,
  )) as { status: number; cache: string; policy: string; html: string };
  assert.equal(result.status, 200);
  assert.equal(result.cache, 'private, no-store');
  assert.match(result.policy, /default-src 'none'.*frame-ancestors 'none'; sandbox/);
  assert.match(result.html, /@page\s*\{\s*size: Letter/);
  assert.ok(result.html.includes(frontendCv), result.html);
  for (const role of ['AI', 'QA', 'DEVOPS']) {
    assert.equal(
      await evaluate(cdp, `fetch('/api/desktop/cv?role=${role}').then((r) => r.status)`),
      404,
    );
  }
}

async function launch(userData: string, env: Record<string, string>): Promise<Session> {
  const debugPort = await freePort();
  const child = spawn(
    EXECUTABLE,
    [
      `--user-data-dir=${userData}`,
      `--remote-debugging-port=${debugPort}`,
      '--disable-features=CalculateNativeWinOcclusion',
    ],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  const collect = (chunk: Buffer): void => {
    output = `${output}${chunk.toString('utf8')}`.slice(-4000);
  };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));

  const deadline = Date.now() + LAUNCH_TIMEOUT_MS;
  let target: DebugTarget | undefined;
  while (target === undefined && Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`The app exited early (${child.exitCode}).\n${output}`);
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
    child.kill();
    throw new Error(`No dashboard window appeared.\n${output}`);
  }
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  return { child, exited, debugPort, cdp, output: () => output };
}

async function shutdown(session: Session): Promise<number | null> {
  const version = await getJson<DebugVersion>(session.debugPort, '/json/version');
  const browser = await Cdp.connect(version.webSocketDebuggerUrl);
  await browser.send('Browser.close').catch(() => undefined);
  browser.close();
  session.cdp.close();
  const code = await Promise.race([
    session.exited,
    new Promise<'timeout'>((resolve) => {
      setTimeout(() => resolve('timeout'), EXIT_TIMEOUT_MS).unref();
    }),
  ]);
  if (code === 'timeout') {
    session.child.kill();
    throw new Error(`The app did not exit after the window closed.\n${session.output()}`);
  }
  return code;
}

async function readSettingsFile(userData: string): Promise<unknown> {
  const path = join(userData, 'desktop-settings.json');
  const deadline = Date.now() + STEP_TIMEOUT_MS;
  while (!existsSync(path) && Date.now() < deadline) await sleep(POLL_MS);
  return JSON.parse(await readFile(path, 'utf8'));
}

async function runSession(
  userData: string,
  env: Record<string, string>,
  body: (cdp: Cdp) => Promise<void>,
): Promise<void> {
  const session = await launch(userData, env);
  let failure: unknown = null;
  try {
    await body(session.cdp);
  } catch (error) {
    failure = error;
  }
  const code = await shutdown(session);
  if (failure !== null) throw failure;
  assert.equal(code, 0, session.output());
  assert.equal(existsSync(join(userData, 'database', 'cluster', 'postmaster.pid')), false);
}

async function originOf(cdp: Cdp): Promise<string> {
  await waitFor(
    cdp,
    'the loopback origin',
    `location.origin.startsWith(${JSON.stringify(LOCAL_ORIGIN)})`,
  );
  const origin = String(await evaluate(cdp, 'location.origin'));
  assert.ok(origin.startsWith(LOCAL_ORIGIN), `unexpected origin ${origin}`);
  return origin;
}

async function assertHealthy(cdp: Cdp, expectedTitle: string): Promise<void> {
  await waitFor(
    cdp,
    `title ${expectedTitle}`,
    `document.title === ${JSON.stringify(expectedTitle)}`,
  );
  const text = await pageText(cdp);
  assert.doesNotMatch(text, FORBIDDEN_TEXT);
}

describe('packaged app first run', {
  skip: existsSync(EXECUTABLE) ? false : 'not packaged',
}, () => {
  let base = '';
  let userData = '';
  let env: Record<string, string> = {};

  before(async () => {
    base = await mkdtemp(join(tmpdir(), 'jobs-finder-first-run-'));
    userData = join(base, 'userData');
    const home = join(base, 'home');
    await mkdir(home, { recursive: true });
    env = {
      ...systemEnv(process.env),
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: join(home, '.codex'),
      CLAUDE_CONFIG_DIR: join(home, '.claude'),
    };
    await isolateClis(base, env);
    for (const name of DISPLAY_ENV) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }
  });

  after(async () => {
    if (base !== '')
      await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  });

  it('first launch on an empty userData', { timeout: 600_000 }, async () => {
    await runSession(userData, env, async (cdp) => {
      const origin = await originOf(cdp);
      await waitFor(cdp, 'the onboarding', `location.pathname === '/welcome'`);
      await assertHealthy(cdp, 'Set up · Jobs Finder');

      if (process.platform === 'win32') {
        await onboard(cdp, base, userData);
        await closePanel(cdp);
        await assertHealthy(cdp, FACTORY_TITLE);
        await navigate(cdp, origin, '/profile');
        await waitFor(cdp, 'the role CVs', `document.querySelectorAll('.fc-cv').length === 2`);
        await checkRoleCvs(cdp);
      } else {
        await navigate(cdp, origin, '/profile');
        await click(
          cdp,
          'the manual profile',
          `[...document.querySelectorAll('summary')].find((s) => s.textContent === 'Fill in your profile by hand')`,
        );
        await typeInto(
          cdp,
          'profile name',
          `document.getElementById('profile-name')`,
          SYNTHETIC_NAME,
        );
        await click(cdp, 'save profile', buttonByText('Save changes'));
        await waitFor(
          cdp,
          'the profile to be saved',
          `document.body.innerText.includes('Edit your profile and exclusions')`,
        );
      }
      await assertHealthy(cdp, 'Your profile · Jobs Finder');

      if (process.platform === 'win32') {
        await navigate(cdp, origin, '/settings');
        await assertHealthy(cdp, 'Settings · Jobs Finder');
        await click(cdp, 'App updates', buttonByText('App updates'));
        await waitFor(
          cdp,
          'the app version',
          `document.body.innerText.includes('This copy cannot update itself.')`,
        );
        await click(cdp, 'AI model', buttonByText('AI model'));
        await click(cdp, 'Separate CV model', `document.querySelector('input[name=split]')`);
        await pickModel(cdp, 'Model for my CV', 'Fixture CV', 'Medium');
        await savedModel(userData, { ...chosen, cv });
        await closePanel(cdp);
      } else {
        await navigate(cdp, origin, '/');
      }

      const initial = await openSources(cdp);
      assert.equal(initial.LinkedIn, 'true');
      assert.equal(initial.Strider, 'false');
      await click(
        cdp,
        'Strider settings',
        `document.querySelector('[aria-label="Strider search settings"]')`,
      );
      await waitFor(cdp, 'the Strider form', `${striderKeywords} != null`);
      assert.match(await pageText(cdp), /Reads the public Strider jobs page/);
      await typeInto(cdp, 'Strider keywords', striderKeywords, SYNTHETIC_KEYWORDS);
      await click(cdp, 'Save and turn on', buttonByText('Save and turn on'));
      await waitFor(cdp, 'the saved search', `${striderCard}.innerText.includes('Saved.')`);
      await click(cdp, 'Howdy', `document.querySelector('#search-HOWDY input[type=checkbox]')`);
      await waitFor(
        cdp,
        'both sources on',
        `['STRIDER', 'HOWDY'].every((s) => document.querySelector('#search-' + s + ' input[type=checkbox]').checked)`,
      );
      await closePanel(cdp);
      const after = await openSources(cdp);
      assert.equal(after.Strider, 'true');
      assert.equal(after.Howdy, 'true');
      await pressEscape(cdp);
      await checkFactoryRests(cdp);
      await assertHealthy(cdp, FACTORY_TITLE);
    });
  });

  it('second launch keeps the synthetic state', { timeout: 600_000 }, async () => {
    if (process.platform === 'win32') await seedOffer(userData);
    await runSession(userData, env, async (cdp) => {
      const origin = await originOf(cdp);
      await waitFor(cdp, 'the factory to render', `document.readyState === 'complete'`);
      await assertHealthy(cdp, FACTORY_TITLE);
      assert.equal(await evaluate(cdp, 'location.pathname'), '/');

      if (process.platform === 'win32') {
        await click(cdp, 'list view', buttonByText('List'));
        await click(cdp, 'synthetic job', openJob);
        await waitFor(
          cdp,
          'the job with its CV choice',
          `[...(document.querySelector('.jr-cv__change select')?.options ?? [])].some((o) => o.value === 'BACKEND')`,
        );
        await addMissingSkill(cdp);
        await click(cdp, 'Apply for me', buttonByText('Apply for me'));
        await waitFor(
          cdp,
          'the notice of the failed application',
          `document.querySelector('.fc-toast')?.innerText.includes('Could not apply')`,
        );
        await click(cdp, 'the browser button', `document.querySelector('.ap-toggle')`);
        await click(cdp, 'the application', `document.querySelector('.ap-list button')`);
        await waitFor(
          cdp,
          'the application that could not open its page',
          `document.querySelector('.ap-message')?.innerText.includes('The page did not open')`,
        );
        const factoryEdge = `document.querySelector('.factory-ui').getBoundingClientRect().right`;
        const panelEdge = `document.querySelector('.ap-dock').getBoundingClientRect().left`;
        assert.equal(await evaluate(cdp, `${factoryEdge} === ${panelEdge}`), true);
        const before = (await evaluate(cdp, panelEdge)) as number;
        const drag = { y: 400, button: 'left', buttons: 1, clickCount: 1 };
        await cdp.send('Input.dispatchMouseEvent', { ...drag, type: 'mousePressed', x: before });
        await cdp.send('Input.dispatchMouseEvent', {
          ...drag,
          type: 'mouseMoved',
          x: before + 100,
        });
        await cdp.send('Input.dispatchMouseEvent', {
          ...drag,
          type: 'mouseReleased',
          x: before + 100,
        });
        await waitFor(cdp, 'the narrower panel', `Math.abs(${panelEdge} - ${before + 100}) < 2`);
        await assertHealthy(cdp, FACTORY_TITLE);
        await click(cdp, 'Remove', buttonByText('Remove'));
        await click(cdp, 'All applications', buttonByText('All applications'));
        await waitFor(cdp, 'no applications', `document.querySelector('.ap-empty') !== null`);
        await click(
          cdp,
          'Close the panel',
          `document.querySelector('[aria-label="Close the panel"]')`,
        );
        await waitFor(cdp, 'no panel', `document.querySelector('.ap-dock') === null`);
      }

      await navigate(cdp, origin, '/profile');
      await waitFor(
        cdp,
        'the saved profile',
        `document.getElementById('profile-name')?.value === ${JSON.stringify(SYNTHETIC_NAME)}`,
      );

      if (process.platform === 'win32') {
        await checkSpinner(cdp);
        await navigate(cdp, origin, '/settings');
        for (const label of [modelLabel, cvModelLabel]) {
          await waitFor(
            cdp,
            label,
            `document.querySelector('.fc-modal .fc-ai[aria-label=${JSON.stringify(label)}]') !== null`,
          );
        }
        await click(cdp, 'One model for all', `document.querySelector('input[name=split]')`);
        await savedModel(userData, chosen);
        await navigate(cdp, origin, '/profile');
        await answerForNewCv(cdp, base);
      }

      await navigate(cdp, origin, '/jobs', '/');
      const sources = await openSources(cdp);
      assert.equal(sources.Strider, 'true');
      assert.equal(sources.LinkedIn, 'true');
      assert.equal(sources.Howdy, 'true');
      await pressEscape(cdp);
      await openSearches(cdp);
      await click(cdp, 'the Strider card', `${striderCard}.querySelector('[aria-expanded]')`);
      await waitFor(
        cdp,
        'the saved Strider keywords',
        `${striderKeywords}?.value === ${JSON.stringify(SYNTHETIC_KEYWORDS)}`,
      );
    });
  });

  it('deletes only what is chosen, then everything', {
    timeout: 600_000,
    skip: process.platform !== 'win32',
  }, async () => {
    const library = join(userData, 'cv-library');
    const files = async () => (await readdir(library, { recursive: true })).sort();
    await runSession(userData, env, async (cdp) => {
      const origin = await originOf(cdp);
      const before = await files();
      assert.ok(before.some((name) => name.endsWith('original')));
      await click(cdp, 'list view', buttonByText('List'));
      await waitFor(cdp, 'the old job', `${openJob} != null`);
      await navigate(cdp, origin, '/settings');
      await click(cdp, 'Your data', buttonByText('Your data'));
      const warning = `document.body.innerText.includes('cannot be undone')`;
      await click(cdp, 'Delete everything', buttonByText('Delete everything'));
      await waitFor(cdp, 'the warning', warning);
      await click(cdp, 'Cancel', buttonByText('Cancel'));
      await waitFor(cdp, 'no warning', `!${warning}`);
      assert.deepEqual(await files(), before);

      await click(cdp, 'Good jobs', `document.querySelector('input[name=delete-good]')`);
      await click(cdp, 'Delete selected', buttonByText('Delete selected'));
      await waitFor(cdp, 'the warning', warning);
      await click(cdp, 'Delete for good', buttonByText('Delete for good'));
      await waitFor(cdp, 'the factory again', `location.pathname === '/' && !${warning}`);
      await click(cdp, 'list view', buttonByText('List'));
      await waitFor(cdp, 'the empty list', `${openJob} == null`);
      assert.deepEqual(await files(), before);
      await navigate(cdp, origin, '/profile');
      await waitFor(cdp, 'the CVs kept', `document.querySelectorAll('.fc-cv').length === 2`);

      await navigate(cdp, origin, '/settings');
      await click(cdp, 'Your data', buttonByText('Your data'));
      await click(cdp, 'Delete everything', buttonByText('Delete everything'));
      await waitFor(cdp, 'the warning', warning);
      await click(cdp, 'Delete for good', buttonByText('Delete for good'));
      await waitFor(cdp, 'the onboarding', `location.pathname === '/welcome'`);
      const left = await files();
      assert.ok(!left.some((name) => /original|version/.test(name)), left.join(', '));
      assert.deepEqual(await readSettingsFile(userData), chosen);

      await onboard(cdp, base, userData);
      await closePanel(cdp);
      await click(cdp, 'list view', buttonByText('List'));
      await waitFor(cdp, 'the list', `document.readyState === 'complete'`);
      assert.equal(await evaluate(cdp, `${openJob} == null`), true);
      const sources = await openSources(cdp);
      assert.equal(sources.Strider, 'false');
    });
  });
});
