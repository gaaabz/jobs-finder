import { TOKEN_HEADER } from './launch-env';
import { isDesktopOrigin } from './security';

export const PRINT_OPTIONS = {
  pageSize: 'Letter',
  printBackground: true,
  margins: { top: 0.5, bottom: 0.5, left: 0.75, right: 0.75 },
} as const;

interface Frame {
  url: string;
}

export function trustedSender(
  expected: { mainFrame: Frame },
  sender: object,
  frame: Frame | null,
  origin: string,
) {
  return sender === expected && frame === expected.mainFrame && isDesktopOrigin(frame.url, origin);
}

const formats = ['html', 'pdf'] as const;
type Format = (typeof formats)[number];
export async function fetchCvHtml(
  role: string,
  origin: string,
  token: string,
  request: (url: URL, options: RequestInit) => Promise<Response>,
) {
  if (!/^[A-Z]{2,20}$/.test(role)) throw new Error('Unknown CV');
  const url = new URL('/api/desktop/cv', origin);
  url.search = new URLSearchParams({ role }).toString();
  const response = await request(url, {
    headers: { [TOKEN_HEADER]: token, 'Cache-Control': 'no-store' },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status !== 200 || response.redirected) throw new Error('The CV is not available');
  if (response.headers.get('content-type') !== 'text/html; charset=utf-8')
    throw new Error('The CV has the wrong type');
  const html = await response.text();
  if (!html.startsWith('<!doctype html>')) throw new Error('The CV is not a document');
  return html;
}

interface ExportDependencies {
  fetch(url: URL, options: RequestInit): Promise<Response>;
  choose(format: Format, role: string): Promise<string | null>;
  print(html: string): Promise<Buffer>;
  write(path: string, data: Buffer): Promise<void>;
}

export async function exportCv(
  input: unknown,
  origin: string,
  token: string,
  deps: ExportDependencies,
) {
  try {
    if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype)
      return 'error';
    if (Object.keys(input).sort().join(',') !== 'format,role') return 'error';
    const { role, format } = input as Record<string, unknown>;
    if (typeof role !== 'string') return 'error';
    if (format !== 'html' && format !== 'pdf') return 'error';
    const html = await fetchCvHtml(role, origin, token, deps.fetch);
    const path = await deps.choose(format, role);
    if (!path) return 'canceled';
    const data = format === 'pdf' ? await deps.print(html) : Buffer.from(html);
    await deps.write(path, data);
    return 'saved';
  } catch {
    return 'error';
  }
}
