import { logger } from './logger';

/**
 * HTTP client for scraping. It retries, so transient failures are survived.
 */

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly url: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

const BROWSER_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9,es;q=0.8',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Upgrade-Insecure-Requests': '1',
};

export const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const stop = (): void => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });

export interface GetOptions {
  headers?: Record<string, string>;
  maxAttempts?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface Response {
  body: string;
  status: number;
}

/**
 * A GET that retries on 429 and 5xx with exponential backoff.
 *
 * HTTP 400 is deliberately NOT retried: on the LinkedIn guest endpoint it means the
 * pagination offset went past the ceiling, which is a permanent answer. Retrying it
 * would waste the whole backoff budget on a question already answered.
 */
export async function get(url: string, options: GetOptions = {}): Promise<Response> {
  const { headers = {}, maxAttempts = 3, timeoutMs = 20_000, signal } = options;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = (): void => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const response = await fetch(url, {
        headers: { ...BROWSER_HEADERS, ...headers },
        redirect: 'follow',
        signal: controller.signal,
      });
      const body = await response.text();
      // The request is over; stop the timeout before any backoff sleep, so a slow
      // response followed by a long backoff cannot fire an abort on a dead controller.
      clearTimeout(timer);

      if (response.status === 429 || response.status >= 500) {
        lastError = new HttpError(`HTTP ${response.status}`, response.status, url);
        if (attempt === maxAttempts) break;
        const backoffMs = 2_000 * 2 ** (attempt - 1);
        logger.warn('retrying after transient HTTP error', {
          url,
          status: response.status,
          attempt,
          backoffMs,
        });
        await sleep(backoffMs, signal);
        continue;
      }

      return { body, status: response.status };
    } catch (error) {
      if (signal?.aborted) throw new Error('aborted');
      lastError = error;
      if (attempt === maxAttempts) break;
      const backoffMs = 2_000 * 2 ** (attempt - 1);
      logger.warn('retrying after network error', { url, attempt, backoffMs, error });
      await sleep(backoffMs, signal);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`GET failed: ${url}`);
}
