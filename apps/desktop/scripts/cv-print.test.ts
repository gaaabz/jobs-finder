import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { DASHBOARD_DIR, DESKTOP_DIR } from './lib/paths';

const electron = createRequire(import.meta.url)('electron') as string;
const dashboardRequire = createRequire(join(DASHBOARD_DIR, 'package.json'));
const { getDocumentProxy, extractText } = dashboardRequire('unpdf');

const main = `
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { app, dialog } from 'electron';
import { enableCvExport } from './src/cv-window';

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  assert.equal(app.getPath('userData'), join(process.cwd(), 'userData'));
  const origin = 'http://127.0.0.1:43210';
  const mainFrame = { url: origin + '/jobs' };
  let invoke;
  const sender = {
    mainFrame,
    isDestroyed: () => false,
    ipc: { handle(channel, handler) {
      assert.equal(channel, 'cv:export');
      invoke = handler;
    } },
  };
  globalThis.fetch = async () => new Response(
    '<!doctype html><h1>Synthetic Candidate</h1><p>Senior R&amp;D Engineer</p>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: join(process.cwd(), 'CV.pdf') });
  enableCvExport({ webContents: sender }, origin, 'synthetic');
  const result = await invoke({ sender, senderFrame: mainFrame }, {
    role: 'FRONTEND',
    format: 'pdf',
  });
  assert.equal(result, 'saved');
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});
`;

test('Electron prints a role CV on a Letter page', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'jobs-finder-cv-print-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const entry = join(dir, 'print.cjs');
  await build({
    stdin: { contents: main, resolveDir: DESKTOP_DIR },
    bundle: true,
    platform: 'node',
    external: ['electron'],
    outfile: entry,
  });
  const { SYSTEMROOT, WINDIR, PATH, DISPLAY, WAYLAND_DISPLAY, XDG_RUNTIME_DIR } = process.env;
  await promisify(execFile)(electron, [entry, `--user-data-dir=${join(dir, 'userData')}`], {
    cwd: dir,
    timeout: 30_000,
    env: {
      SYSTEMROOT,
      WINDIR,
      PATH,
      DISPLAY,
      WAYLAND_DISPLAY,
      XDG_RUNTIME_DIR,
      HOME: dir,
      USERPROFILE: dir,
      APPDATA: dir,
      LOCALAPPDATA: dir,
      TEMP: dir,
      TMP: dir,
      TMPDIR: dir,
    },
  });
  const pdf = await getDocumentProxy(new Uint8Array(await readFile(join(dir, 'CV.pdf'))));
  try {
    assert.equal(pdf.numPages, 1);
    const page = await pdf.getPage(1);
    const { width, height } = page.getViewport({ scale: 1 });
    assert.deepEqual([width, height], [612, 792]);
    const { text } = await extractText(pdf, { mergePages: true });
    assert.equal(text.replace(/\s+/g, ' ').trim(), 'Synthetic Candidate Senior R&D Engineer');
  } finally {
    await pdf.loadingTask.destroy();
  }
});
