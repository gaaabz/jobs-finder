import { TOKEN_HEADER } from './launch-env';

export type HeaderBag = Readonly<Record<string, string | string[]>>;

export const WINDOW_WEB_PREFERENCES = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  experimentalFeatures: false,
  safeDialogs: true,
} as const;

export const NAVIGATION = {
  ALLOW: 'allow',
  EXTERNAL: 'external',
  DENY: 'deny',
} as const;

export type NavigationDecision = (typeof NAVIGATION)[keyof typeof NAVIGATION];

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function socketOrigin(origin: string): string | null {
  const parsed = parseUrl(origin);
  if (parsed === null || parsed.protocol !== 'http:') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  if (parsed.origin !== origin) return null;
  return `ws://${parsed.host}`;
}

export function isDesktopOrigin(raw: string, origin: string): boolean {
  const url = parseUrl(raw);
  if (url === null) return false;
  if (url.username !== '' || url.password !== '') return false;
  if (url.protocol === 'http:') return url.origin === origin;
  if (url.protocol === 'ws:') {
    const expected = socketOrigin(origin);
    return expected !== null && url.origin === expected;
  }
  return false;
}

export function shouldAttachToken(raw: string, origin: string): boolean {
  return isDesktopOrigin(raw, origin);
}

export function desktopRequestFilterUrls(origin: string): string[] {
  const socket = socketOrigin(origin);
  if (socket === null) throw new Error(`Invalid desktop origin: ${origin}`);
  return [`${origin}/*`, `${socket}/*`];
}

export function navigationDecision(raw: string, origin: string): NavigationDecision {
  const url = parseUrl(raw);
  if (url === null || url.protocol !== 'http:') return NAVIGATION.DENY;
  if (!isDesktopOrigin(raw, origin)) return NAVIGATION.DENY;
  return NAVIGATION.ALLOW;
}

export function openHandlerDecision(raw: string, origin: string): NavigationDecision {
  if (isDesktopOrigin(raw, origin)) return NAVIGATION.DENY;
  const url = parseUrl(raw);
  if (url === null) return NAVIGATION.DENY;
  if (url.protocol !== 'https:') return NAVIGATION.DENY;
  if (url.username !== '' || url.password !== '') return NAVIGATION.DENY;
  return NAVIGATION.EXTERNAL;
}

export function withDesktopToken(
  raw: string,
  headers: HeaderBag,
  origin: string,
  token: string,
): Record<string, string | string[]> {
  const next: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== TOKEN_HEADER) next[name] = value;
  }
  if (shouldAttachToken(raw, origin)) next[TOKEN_HEADER] = token;
  return next;
}

export function applyUrlAllowed(raw: string): boolean {
  const url = parseUrl(raw);
  return url !== null && url.protocol === 'https:' && url.username === '' && url.password === '';
}
