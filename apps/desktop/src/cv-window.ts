import { writeFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { BrowserWindow, dialog, session } from 'electron';
import { exportCv, PRINT_OPTIONS, trustedSender } from './cv-export';
import { WINDOW_WEB_PREFERENCES } from './security';

const documentUrl = 'cv-print://local/document';

async function renderPdf(html: string) {
  const isolated = session.fromPartition('cv-print', { cache: false });
  isolated.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.webRequest.onBeforeRequest(({ url }, reply) => reply({ cancel: url !== documentUrl }));
  isolated.protocol.handle('cv-print', (request) => {
    if (request.url !== documentUrl) return Response.error();
    return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  });
  let view: BrowserWindow | undefined;
  try {
    view = new BrowserWindow({
      show: false,
      webPreferences: {
        ...WINDOW_WEB_PREFERENCES,
        session: isolated,
        devTools: false,
        javascript: false,
        images: false,
      },
    });
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    view.webContents.on('will-navigate', (event) => event.preventDefault());
    await view.loadURL(documentUrl);
    return await view.webContents.printToPDF(PRINT_OPTIONS);
  } finally {
    isolated.protocol.unhandle('cv-print');
    if (view && !view.isDestroyed()) view.destroy();
  }
}

let printing: Promise<unknown> = Promise.resolve();

export function printCv(html: string): Promise<Buffer> {
  const result = printing.then(() => renderPdf(html));
  printing = result.catch(() => undefined);
  return result;
}

export function enableCvExport(owner: BrowserWindow, origin: string, token: string) {
  const contents = owner.webContents;
  let busy = false;
  contents.ipc.handle('cv:export', async (event, ...args: unknown[]) => {
    if (busy || args.length !== 1 || contents.isDestroyed()) return 'error';
    if (!trustedSender(contents, event.sender, event.senderFrame, origin)) return 'error';
    busy = true;
    try {
      return await exportCv(args[0], origin, token, {
        fetch,
        async choose(format, role) {
          const result = await dialog.showSaveDialog(owner, {
            defaultPath: `CV-${role.toLowerCase()}.${format}`,
            filters: [{ name: format.toUpperCase(), extensions: [format] }],
          });
          if (result.canceled) return null;
          if (extname(result.filePath).toLowerCase() !== `.${format}`) throw new Error('Format');
          return result.filePath;
        },
        print: printCv,
        write: (path, data) => writeFile(path, data, { mode: 0o600 }),
      });
    } finally {
      busy = false;
    }
  });
}
