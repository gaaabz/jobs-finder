import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppVersion } from '@jobs-finder/database/app-update';
import { NEW_JOBS, type NewJobsNotice } from '@jobs-finder/database/background';
import { type DataResetResult, parseDataSelection } from '@jobs-finder/database/data-reset';
import {
  ApplicationSending,
  assertNothingSending,
  deleteLocalData,
  type LocalDatabase,
  resetLocalData,
  startLocalDatabase,
} from '@jobs-finder/database/local';
import { app, BrowserWindow, dialog, Menu, Notification, session, shell, Tray } from 'electron';
import electronUpdater from 'electron-updater';
import { applySession, createApplyBrowser, isApplyContents } from './apply-browser';
import { encryptSavedCookies } from './apply-cookies';
import { createAttention } from './attention';
import { BACKGROUND_FLAG, createBackground } from './background';
import { trustedSender } from './cv-export';
import { enableCvExport } from './cv-window';
import { devServerArgs, isDevLaunch } from './dev';
import {
  buildDevHarnessEnv,
  buildDevServerEnv,
  buildHarnessEnv,
  buildServerEnv,
  createSessionToken,
  desktopOrigin,
  TOKEN_HEADER,
} from './launch-env';
import { resolveDevLayout, resolveLayout } from './layout';
import { probeLoopback, reserveLoopbackPort, waitForServer } from './loopback';
import { type ManagedProcess, startManaged } from './process';
import {
  desktopRequestFilterUrls,
  NAVIGATION,
  navigationDecision,
  openHandlerDecision,
  WINDOW_WEB_PREFERENCES,
  withDesktopToken,
} from './security';
import { runShutdown } from './shutdown';
import { createUpdates } from './updates';

const SMOKE_FLAG = '--smoke-test';
const SMOKE_PREFIX = 'JOBS_FINDER_SMOKE ';
const SERVER_READY_TIMEOUT_MS = 90_000;
const HARNESS_GRACE_MS = 15_000;
const SERVER_GRACE_MS = 5_000;
const HARNESS_READY_MESSAGE = 'harness started';
const HARNESS_READY_TIMEOUT_MS = 30_000;
const UNINSTALLER = 'Uninstall Jobs Finder.exe';

const devLayout = isDevLaunch(process.argv) ? resolveDevLayout(import.meta.url) : null;
const layout = devLayout ?? resolveLayout(import.meta.url);
const smoke = process.argv.includes(SMOKE_FLAG);

let database: LocalDatabase | null = null;
let server: ManagedProcess | null = null;
let harness: ManagedProcess | null = null;
let window: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let installing = false;
let exitCode = 0;

function log(source: string, line: string): void {
  if (smoke) return;
  process.stdout.write(`[${source}] ${line}\n`);
}

function installNavigationGuards(origin: string): void {
  app.on('web-contents-created', (_event, contents) => {
    if (isApplyContents(contents)) return;
    contents.on('will-navigate', (event, url) => {
      if (navigationDecision(url, origin) !== NAVIGATION.ALLOW) event.preventDefault();
    });
    contents.on('will-redirect', (event, url) => {
      if (navigationDecision(url, origin) !== NAVIGATION.ALLOW) event.preventDefault();
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      if (openHandlerDecision(url, origin) === NAVIGATION.EXTERNAL) void shell.openExternal(url);
      return { action: 'deny' };
    });
  });
}

function installSessionGuards(origin: string, token: string): void {
  const current = session.defaultSession;
  current.webRequest.onBeforeSendHeaders(
    { urls: desktopRequestFilterUrls(origin) },
    (details, callback) => {
      callback({
        requestHeaders: withDesktopToken(details.url, details.requestHeaders, origin, token),
      });
    },
  );
  current.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  current.setPermissionCheckHandler(() => false);
}

const icon =
  process.platform === 'win32' ? fileURLToPath(new URL('./icon.ico', import.meta.url)) : null;

function createWindow(origin: string, token: string): BrowserWindow {
  const created = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    autoHideMenuBar: true,
    ...(icon ? { icon } : {}),
    webPreferences: {
      ...WINDOW_WEB_PREFERENCES,
      devTools: !app.isPackaged,
      preload: fileURLToPath(new URL('./cv-preload.cjs', import.meta.url)),
    },
  });
  if (icon && !app.isPackaged)
    created.setAppDetails({ appId: 'app.jobsfinder.desktop.dev', appIconPath: icon });
  enableCvExport(created, origin, token);
  created.on('close', (event) => {
    if (quitting || tray === null) return;
    event.preventDefault();
    created.hide();
  });
  created.on('closed', () => {
    if (window === created) window = null;
  });
  void created.loadURL(`${origin}/`);
  return created;
}

function focusWindow(): void {
  if (window === null) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function isInstalled(): boolean {
  return !smoke && existsSync(join(dirname(process.execPath), UNINSTALLER));
}

function canNotify(): boolean {
  const takesOverShortcut = process.platform === 'win32' && app.isPackaged && !isInstalled();
  return !takesOverShortcut && Notification.isSupported();
}

function keepRunning(keep: boolean): void {
  tray?.destroy();
  tray = null;
  if (!keep || icon === null) return;
  tray = new Tray(icon);
  tray.setToolTip('Jobs Finder');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Jobs Finder', click: focusWindow },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
  tray.on('click', focusWindow);
}

function enableBackground(owner: BrowserWindow, origin: string, userDataDir: string): void {
  const contents = owner.webContents;
  const args = [BACKGROUND_FLAG];
  const background = createBackground({
    file: join(userDataDir, 'background.json'),
    loginItem: isInstalled()
      ? {
          read: () => app.getLoginItemSettings({ args }).executableWillLaunchAtLogin,
          write: (openAtLogin) => app.setLoginItemSettings({ openAtLogin, args }),
        }
      : null,
    onKeepRunning: keepRunning,
  });
  const allowed = (event: Electron.IpcMainInvokeEvent): boolean =>
    icon !== null && trustedSender(contents, event.sender, event.senderFrame, origin);
  contents.ipc.handle('background:read', (event) => (allowed(event) ? background.read() : null));
  contents.ipc.handle('background:set', (event, change: unknown) =>
    allowed(event) ? background.set(change) : null,
  );
  const hidden = tray !== null && process.argv.includes(BACKGROUND_FLAG);
  if (!smoke && !hidden) owner.once('ready-to-show', () => owner.show());
}

function announceNewJobs({ count, best }: NewJobsNotice): void {
  if (window === null || window.isFocused() || !canNotify()) return;
  const notification = new Notification({
    title: count === 1 ? 'New good job' : `${count} new good jobs`,
    body: count === 1 ? best : `Best match: ${best}`,
    silent: true,
  });
  notification.on('click', focusWindow);
  notification.show();
}

async function shutdownAll(): Promise<void> {
  const report = await runShutdown([
    { name: 'harness', run: async () => harness?.stop(HARNESS_GRACE_MS) },
    { name: 'server', run: async () => server?.stop(SERVER_GRACE_MS) },
    { name: 'database', run: async () => database?.stop() },
  ]);
  for (const failure of report.failed) {
    process.stderr.write(`shutdown step ${failure.name} failed: ${failure.message}\n`);
    exitCode = exitCode === 0 ? 1 : exitCode;
  }
}

function waitForLogLine(proc: ManagedProcess, needle: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const poll = (): void => {
      if (proc.logTail().some((line) => line.includes(needle))) {
        resolve(true);
      } else if (!proc.isRunning() || Date.now() > deadline) {
        resolve(false);
      } else {
        setTimeout(poll, 200);
      }
    };
    poll();
  });
}

async function runSmoke(port: number, db: LocalDatabase): Promise<boolean> {
  const view = window;
  if (view === null) return false;
  await new Promise<void>((resolve) => {
    if (!view.webContents.isLoading()) {
      resolve();
      return;
    }
    view.webContents.once('did-finish-load', () => resolve());
    view.webContents.once('did-fail-load', () => resolve());
  });
  const origin = desktopOrigin(port);
  const bare = await probeLoopback(port, '/');
  const wrong = await probeLoopback(port, '/', { [TOKEN_HEADER]: 'f'.repeat(64) });
  const isolation = await view.webContents.executeJavaScript(
    "[typeof require, typeof process, typeof module].join(',')",
  );
  const bodyLength = await view.webContents.executeJavaScript('document.body.innerText.length');
  const harnessReady =
    harness !== null &&
    (await waitForLogLine(harness, HARNESS_READY_MESSAGE, HARNESS_READY_TIMEOUT_MS));
  const result = {
    origin,
    url: view.webContents.getURL(),
    title: view.webContents.getTitle(),
    bodyLength,
    isolation,
    withoutToken: bare.status,
    wrongToken: wrong.status,
    freshInstall: db.freshInstall,
    appliedMigrations: db.appliedMigrations.length,
    localUser: db.user.id,
    harnessReady,
    harnessRunning: harness?.isRunning() ?? false,
    serverRunning: server?.isRunning() ?? false,
    userData: app.getPath('userData'),
  };
  process.stdout.write(`${SMOKE_PREFIX}${JSON.stringify(result)}\n`);
  return (
    result.url.startsWith(`${origin}/`) &&
    bare.status === 403 &&
    wrong.status === 403 &&
    isolation === 'undefined,undefined,undefined' &&
    typeof bodyLength === 'number' &&
    bodyLength > 0 &&
    harnessReady &&
    result.harnessRunning &&
    result.serverRunning
  );
}

function enableDataReset(
  owner: BrowserWindow,
  origin: string,
  databaseUrl: string,
  library: string,
  applyBrowser: ReturnType<typeof createApplyBrowser>,
  startHarness: () => void,
): void {
  const contents = owner.webContents;
  let busy = false;
  contents.ipc.handle('data:delete', async (event, value: unknown): Promise<DataResetResult> => {
    const selection = parseDataSelection(value);
    if (busy || quitting || !selection) return 'error';
    const everything = selection === 'everything';
    if (!trustedSender(contents, event.sender, event.senderFrame, origin)) return 'error';
    busy = true;
    try {
      await assertNothingSending(databaseUrl);
      try {
        await harness?.stop(HARNESS_GRACE_MS);
        await assertNothingSending(databaseUrl);
        applyBrowser.closeAll();
        if (everything) await applyBrowser.signOut();
        if (everything || selection.includes('cvs'))
          await rm(library, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        if (everything) await resetLocalData(databaseUrl);
        else await deleteLocalData(databaseUrl, selection);
      } finally {
        if (!quitting) startHarness();
      }
      if (!contents.isDestroyed()) void contents.loadURL(`${origin}/`);
      return 'deleted';
    } catch (error) {
      if (error instanceof ApplicationSending) return 'sending';
      log('reset', error instanceof Error ? error.message : String(error));
      return 'error';
    } finally {
      busy = false;
    }
  });
}

function enableUpdates(owner: BrowserWindow, origin: string, databaseUrl: string): void {
  const contents = owner.webContents;
  const allowed = (event: Electron.IpcMainInvokeEvent): boolean =>
    trustedSender(contents, event.sender, event.senderFrame, origin);
  contents.ipc.handle('update:version', (event): AppVersion | null =>
    allowed(event) ? { version: app.getVersion(), updates: isInstalled() } : null,
  );
  if (!isInstalled()) return;
  const { autoUpdater } = electronUpdater;
  const write = (message: unknown): void => log('update', String(message));
  autoUpdater.logger = { info: write, warn: write, error: write };
  autoUpdater.on('error', () => {
    if (!installing || !quitting) return;
    app.relaunch();
    app.exit(1);
  });
  const updates = createUpdates(autoUpdater, {
    publish: (state) => {
      if (!contents.isDestroyed()) contents.send('update:state', state);
    },
    isSending: () =>
      assertNothingSending(databaseUrl).then(
        () => false,
        (error: unknown) => {
          if (error instanceof ApplicationSending) return true;
          throw error;
        },
      ),
    install: () => {
      installing = true;
      owner.setClosable(false);
      app.quit();
    },
  });
  contents.ipc.on('update:read', (event) => {
    if (trustedSender(contents, event.sender, event.senderFrame, origin))
      contents.send('update:state', updates.read());
  });
  contents.ipc.on('update:run', (event) => {
    if (trustedSender(contents, event.sender, event.senderFrame, origin)) void updates.act();
  });
  contents.ipc.handle('update:check', (event) => allowed(event) && updates.check());
  updates.start();
}

async function boot(): Promise<void> {
  const userDataDir = app.getPath('userData');
  database = await startLocalDatabase({
    userDataDir,
    migrationsDir: layout.migrationsDir,
    onLog: (line) => log('postgres', line),
  });

  const port = await reserveLoopbackPort();
  const token = createSessionToken();
  const origin = desktopOrigin(port);
  const settingsPath = join(userDataDir, 'desktop-settings.json');

  if (devLayout !== null) {
    server = startManaged({
      name: 'server',
      execPath: process.execPath,
      args: devServerArgs(devLayout.nextBin, port),
      cwd: devLayout.dashboardDir,
      env: buildDevServerEnv({
        base: process.env,
        port,
        token,
        databaseUrl: database.databaseUrl,
        settingsPath,
      }),
      onLog: log,
    });
  } else {
    const production = resolveLayout(import.meta.url);
    server = startManaged({
      name: 'server',
      execPath: process.execPath,
      args: [production.serverEntry],
      cwd: join(production.serverEntry, '..'),
      env: buildServerEnv({
        base: process.env,
        port,
        token,
        databaseUrl: database.databaseUrl,
        settingsPath,
      }),
      onLog: log,
    });
  }
  await waitForServer({
    port,
    token,
    timeoutMs: SERVER_READY_TIMEOUT_MS,
    isAlive: () => server?.isRunning() ?? false,
    ...(devLayout !== null ? { probeTimeoutMs: SERVER_READY_TIMEOUT_MS } : {}),
  });

  installNavigationGuards(origin);
  installSessionGuards(origin, token);
  if (app.isPackaged)
    await encryptSavedCookies(applySession(), join(userDataDir, 'cookies-encrypted')).catch(
      (error: unknown) => log('desktop', `could not encrypt the saved sessions: ${String(error)}`),
    );
  window = createWindow(origin, token);
  enableBackground(window, origin, userDataDir);
  const applyBrowser = createApplyBrowser(
    window,
    origin,
    token,
    undefined,
    createAttention(window, focusWindow, canNotify),
  );

  const { databaseUrl } = database;
  enableUpdates(window, origin, databaseUrl);
  const startHarness = (): void => {
    const input = { base: process.env, databaseUrl, settingsPath };
    harness = startManaged({
      name: 'harness',
      execPath: process.execPath,
      args: [layout.harnessLauncher],
      cwd: join(layout.harnessLauncher, '..'),
      env: devLayout !== null ? buildDevHarnessEnv(input) : buildHarnessEnv(input),
      graceful: true,
      onLog: log,
      onMessage: (message, reply) => {
        const notice = message as NewJobsNotice | null;
        if (notice?.type === NEW_JOBS) announceNewJobs(notice);
        else applyBrowser.onMessage(message, reply);
      },
    });
  };
  startHarness();
  enableDataReset(
    window,
    origin,
    databaseUrl,
    join(userDataDir, 'cv-library'),
    applyBrowser,
    startHarness,
  );

  if (smoke) {
    const passed = await runSmoke(port, database);
    exitCode = passed ? 0 : 1;
    app.quit();
  }
}

async function fail(error: unknown): Promise<void> {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`${message}\n`);
  const tails = [server?.logTail(), harness?.logTail(), database?.logTail()]
    .flatMap((lines) => (lines ?? []).slice(-20))
    .join('\n');
  exitCode = 1;
  if (!smoke && devLayout === null) {
    dialog.showErrorBox('Jobs Finder could not start', `${message}\n\n${tails}`.slice(0, 4000));
  }
  app.quit();
}

app.enableSandbox();
if (process.platform === 'win32') {
  app.setAppUserModelId(app.isPackaged ? 'app.jobsfinder.desktop' : process.execPath);
}

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on('second-instance', focusWindow);
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (quitting) return;
    quitting = true;
    event.preventDefault();
    void shutdownAll().finally(() => {
      if (!installing) {
        app.exit(exitCode);
        return;
      }
      window?.setClosable(true);
      electronUpdater.autoUpdater.quitAndInstall(false, true);
    });
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => app.quit());
  app.whenReady().then(boot).catch(fail);
}
