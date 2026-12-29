import { fileURLToPath } from 'node:url';
import {
  APPLY_ATTENTION,
  APPLY_REQUEST,
  APPLY_RESPONSE,
  type ApplyAttention,
  type ApplyCommands,
  type ApplyRequest,
  type ApplyResponse,
} from '@jobs-finder/database/apply-browser';
import {
  type BrowserWindow,
  type Session,
  session,
  type WebContents,
  WebContentsView,
} from 'electron';
import { type ApplyPage, installApplyPage } from './apply-page';
import { fetchCvHtml, trustedSender } from './cv-export';
import { printCv } from './cv-window';
import { applyUrlAllowed, WINDOW_WEB_PREFERENCES } from './security';

const PARTITION = 'persist:apply';
const WORLD = 991;
const LOAD_TIMEOUT_MS = 45_000;
const HIDDEN_SIZE = { width: 1100, height: 900 };
const FRAME_WIDTH = 960;
const FRAME_QUALITY = 70;

export const applySession = (): Session => session.fromPartition(PARTITION);

export function isApplyContents(contents: WebContents): boolean {
  return contents.session === applySession();
}

export interface Placement {
  attemptId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  covered: boolean;
}

interface Tab {
  view: WebContentsView;
  painted: boolean;
}

export function parsePlacement(value: unknown): Placement | null {
  if (!value || typeof value !== 'object') return null;
  const place = value as Record<string, unknown>;
  if (typeof place.attemptId !== 'string') return null;
  const numbers = [place.x, place.y, place.width, place.height];
  if (!numbers.every((entry) => typeof entry === 'number' && Number.isFinite(entry))) return null;
  const [x, y, width, height] = (numbers as number[]).map(Math.round) as [
    number,
    number,
    number,
    number,
  ];
  if (width < 1 || height < 1) return null;
  return { attemptId: place.attemptId, x, y, width, height, covered: place.covered === true };
}

export function createApplyBrowser(
  owner: BrowserWindow,
  origin: string,
  token: string,
  allowed: (url: string) => boolean = applyUrlAllowed,
  onAttention: (attention: ApplyAttention, watching: boolean) => void = () => undefined,
) {
  const own = applySession();
  own.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  own.setPermissionCheckHandler(() => false);
  own.on('will-download', (event) => event.preventDefault());

  const tabs = new Map<string, Tab>();
  let placement: Placement | null = null;

  const layout = (attemptId: string, { view, painted }: Tab): void => {
    if (placement?.attemptId === attemptId) {
      const zoom = owner.webContents.getZoomFactor();
      view.setBounds({
        x: Math.round(placement.x * zoom),
        y: Math.round(placement.y * zoom),
        width: Math.round(placement.width * zoom),
        height: Math.round(placement.height * zoom),
      });
      view.setVisible(!placement.covered);
      return;
    }
    const [width = 1, height = 1] = owner.getContentSize();
    view.setBounds(
      painted ? { x: 0, y: 0, ...HIDDEN_SIZE } : { x: width - 1, y: height - 1, ...HIDDEN_SIZE },
    );
    view.setVisible(!painted);
  };

  const place = (next: Placement | null): void => {
    const touched = new Set([placement?.attemptId, next?.attemptId]);
    placement = next;
    for (const [id, tab] of tabs) if (touched.has(id)) layout(id, tab);
  };

  const close = (attemptId: string): void => {
    const tab = tabs.get(attemptId);
    if (!tab) return;
    tabs.delete(attemptId);
    if (!owner.isDestroyed()) owner.contentView.removeChildView(tab.view);
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
  };

  const create = (): WebContentsView => {
    const created = new WebContentsView({
      webPreferences: {
        ...WINDOW_WEB_PREFERENCES,
        partition: PARTITION,
        preload: fileURLToPath(new URL('./apply-preload.cjs', import.meta.url)),
        devTools: false,
        backgroundThrottling: false,
        focusOnNavigation: false,
        disableDialogs: true,
      },
    });
    const contents = created.webContents;
    const guard = (event: { preventDefault(): void }, url: string): void => {
      if (!allowed(url)) event.preventDefault();
    };
    contents.on('will-navigate', guard);
    contents.on('will-redirect', guard);
    contents.on('will-prevent-unload', (event) => event.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      if (allowed(url)) void contents.loadURL(url).catch(() => undefined);
      return { action: 'deny' };
    });
    owner.contentView.addChildView(created);
    return created;
  };

  const contentsOf = (attemptId: string): WebContents => {
    const contents = tabs.get(attemptId)?.view.webContents;
    if (!contents || contents.isDestroyed()) throw new Error('The browser is closed');
    return contents;
  };

  const page = async <K extends keyof ApplyPage>(
    attemptId: string,
    method: K,
    ...args: Parameters<ApplyPage[K]>
  ): Promise<Awaited<ReturnType<ApplyPage[K]>>> => {
    const contents = contentsOf(attemptId);
    const code = `(async () => {
      globalThis.__apply ??= (${installApplyPage.toString()})();
      try { return { ok: true, value: await globalThis.__apply.${method}(...${JSON.stringify(args)}) }; }
      catch (error) { return { ok: false, error: String(error && error.message || error) }; }
    })()`;
    let gone: (() => void) | undefined;
    const lost = new Promise<never>((_resolve, reject) => {
      gone = () => reject(new Error('The page changed'));
      contents.once('did-navigate', gone);
      contents.once('render-process-gone', gone);
    });
    try {
      const result = await Promise.race([
        contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]),
        lost,
      ]);
      if (!result.ok) throw new Error(result.error);
      return result.value;
    } finally {
      if (gone) {
        contents.off('did-navigate', gone);
        contents.off('render-process-gone', gone);
      }
    }
  };

  const commands: {
    [K in keyof ApplyCommands]: (
      attemptId: string,
      args: ApplyCommands[K]['args'],
    ) => Promise<ApplyCommands[K]['result']>;
  } = {
    async open(attemptId, { url }) {
      if (!allowed(url)) throw new Error('Only secure web pages can be opened');
      if (owner.isDestroyed()) throw new Error('The window is closed');
      const tab = tabs.get(attemptId) ?? { view: create(), painted: false };
      tabs.set(attemptId, tab);
      layout(attemptId, tab);
      const contents = tab.view.webContents;
      const timer = setTimeout(() => contents.stop(), LOAD_TIMEOUT_MS);
      try {
        await contents.loadURL(url);
      } catch (error) {
        const { code } = error as { code?: string };
        if (code !== 'ERR_ABORTED')
          throw new Error(`The page did not open (${code ?? 'unknown error'}).`);
      } finally {
        clearTimeout(timer);
        tab.painted = true;
        if (tabs.get(attemptId) === tab) layout(attemptId, tab);
      }
      return { url: contents.getURL() };
    },
    snapshot: (attemptId) => page(attemptId, 'snapshot'),
    async state(attemptId) {
      const [session] = await own.cookies.get({ url: 'https://www.linkedin.com', name: 'li_at' });
      return {
        url: contentsOf(attemptId).getURL(),
        signedIn: session !== undefined,
        ...(await page(attemptId, 'glance').catch(() => ({
          text: '',
          applyLink: null,
          easyApply: false,
          values: {},
        }))),
      };
    },
    fill: (attemptId, { id, value }) => page(attemptId, 'fill', id, value),
    async attach(attemptId, { id, role, fileName }) {
      const pdf = await printCv(await fetchCvHtml(role, origin, token, fetch));
      return page(attemptId, 'attach', id, pdf.toString('base64'), fileName);
    },
    press: (attemptId, { id }) => page(attemptId, 'press', id),
    async close(attemptId) {
      close(attemptId);
      return null;
    },
  };

  const run = async (request: ApplyRequest): Promise<ApplyResponse> => {
    const head = { type: APPLY_RESPONSE, id: request.id } as const;
    try {
      if (!Object.hasOwn(commands, request.command)) throw new Error('Unknown browser command');
      const handler = commands[request.command] as (
        attemptId: string,
        args: unknown,
      ) => Promise<unknown>;
      return { ...head, ok: true, result: await handler(request.attemptId, request.args) };
    } catch (error) {
      return { ...head, ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };

  const trusted = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean =>
    trustedSender(owner.webContents, event.sender, event.senderFrame, origin);

  const frame = async (
    attemptId: unknown,
  ): Promise<{ url: string; image: string | null } | null> => {
    if (typeof attemptId !== 'string') return null;
    const tab = tabs.get(attemptId);
    if (!tab || tab.view.webContents.isDestroyed()) return null;
    const contents = tab.view.webContents;
    const url = contents.getURL();
    const shot = await contents.capturePage(undefined, { stayHidden: true }).catch(() => null);
    const got = shot !== null && !shot.isEmpty();
    if (got !== tab.painted && tabs.get(attemptId) === tab) {
      tab.painted = got;
      layout(attemptId, tab);
    }
    if (!got) return { url, image: null };
    const small = shot.getSize().width > FRAME_WIDTH ? shot.resize({ width: FRAME_WIDTH }) : shot;
    const jpeg = small.toJPEG(FRAME_QUALITY).toString('base64');
    return { url, image: `data:image/jpeg;base64,${jpeg}` };
  };

  owner.webContents.ipc.handle('apply:frame', (event, attemptId: unknown) =>
    trusted(event) ? frame(attemptId) : null,
  );
  owner.webContents.ipc.on('apply:navigate', (event, action: unknown) => {
    const contents = placement && tabs.get(placement.attemptId)?.view.webContents;
    if (!trusted(event) || !contents || contents.isDestroyed()) return;
    if (action === 'reload') contents.reload();
    if (action === 'back') contents.navigationHistory.goBack();
  });
  owner.webContents.ipc.on('apply:place', (event, value: unknown) => {
    if (!trusted(event)) return;
    place(parsePlacement(value));
  });
  owner.webContents.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    place(null);
  });

  return {
    run,
    frame,
    closeAll(): void {
      for (const id of [...tabs.keys()]) close(id);
    },
    async signOut(): Promise<void> {
      await own.clearStorageData();
      await own.clearCache();
      await own.clearAuthCache();
    },
    onMessage(message: unknown, reply: (answer: object) => void): void {
      const attention = message as ApplyAttention | null;
      if (attention?.type === APPLY_ATTENTION) {
        onAttention(attention, placement?.attemptId === attention.attemptId && owner.isFocused());
        return;
      }
      const request = message as ApplyRequest | null;
      if (request?.type !== APPLY_REQUEST) return;
      void run(request).then(reply);
    },
  };
}
