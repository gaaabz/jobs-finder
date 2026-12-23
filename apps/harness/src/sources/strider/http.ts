import { sleep } from '../../lib/http';
import { isOfficialUrl } from './constants';

const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 20_000;
const DEFAULT_BACKOFF_MS = 2_000;

const HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0',
  Accept: 'text/html,application/xhtml+xml',
  'Accept-Language': 'en-US,en;q=0.9',
};

export interface OfficialGetOptions {
  signal?: AbortSignal;
  maxAttempts?: number;
}

export interface OfficialResponse {
  status: number;
  body: string;
}

export type OfficialGet = (url: string, options?: OfficialGetOptions) => Promise<OfficialResponse>;

export interface OfficialGetSettings {
  backoffMs?: number;
}

function assertOfficial(url: string): void {
  if (!isOfficialUrl(url)) throw new Error(`refused a URL outside the official origin: ${url}`);
}

async function fetchOnce(
  fetchImpl: typeof fetch,
  start: string,
  signal: AbortSignal,
): Promise<OfficialResponse> {
  let current = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertOfficial(current);
    const response = await fetchImpl(current, {
      headers: HEADERS,
      redirect: 'manual',
      credentials: 'omit',
      signal,
    });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      current = new URL(location, current).toString();
      continue;
    }
    return { status: response.status, body: await response.text() };
  }
  throw new Error(`too many redirects from ${start}`);
}

export function createOfficialGet(
  fetchImpl: typeof fetch = fetch,
  settings: OfficialGetSettings = {},
): OfficialGet {
  const backoffMs = settings.backoffMs ?? DEFAULT_BACKOFF_MS;

  return async (url, options = {}) => {
    assertOfficial(url);
    const { signal, maxAttempts = 2 } = options;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      const onAbort = (): void => controller.abort();
      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        const result = await fetchOnce(fetchImpl, url, controller.signal);
        if ((result.status === 429 || result.status >= 500) && attempt < maxAttempts) {
          lastError = new Error(`HTTP ${result.status}`);
        } else {
          return result;
        }
      } catch (error) {
        if (signal?.aborted) throw new Error('aborted');
        if (error instanceof Error && /official origin|too many redirects/.test(error.message)) {
          throw error;
        }
        lastError = error;
        if (attempt === maxAttempts) break;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
      await sleep(backoffMs * 2 ** (attempt - 1), signal);
    }

    throw lastError instanceof Error ? lastError : new Error(`GET failed: ${url}`);
  };
}

export const officialGet: OfficialGet = createOfficialGet();
