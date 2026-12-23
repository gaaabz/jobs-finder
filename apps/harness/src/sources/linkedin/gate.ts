import { config } from '../../config';
import { sleep as abortableSleep } from '../../lib/http';

export interface Gate {
  /** Runs `fn` alone, at least `delayMs` after the previous call ended. */
  run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

export interface GateOptions {
  delayMs: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function turn(previous: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return previous;
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(new Error('aborted'));
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    previous.then(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
  });
}

export function createGate(options: GateOptions): Gate {
  const { delayMs, now = Date.now, sleep = abortableSleep } = options;
  let tail: Promise<void> = Promise.resolve();
  let lastEnd = Number.NEGATIVE_INFINITY;

  return {
    async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      const previous = tail;
      let release = (): void => undefined;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      let hasTurn = false;
      try {
        await turn(previous, signal);
        hasTurn = true;
        if (signal?.aborted) throw new Error('aborted');
        const wait = lastEnd + delayMs - now();
        if (wait > 0) await sleep(wait, signal);
        try {
          return await fn();
        } finally {
          lastEnd = now();
        }
      } finally {
        // An aborted waiter leaves the chain only once the one ahead is done, so later callers still wait.
        if (hasTurn) release();
        else void previous.then(release);
      }
    },
  };
}

/** One gate per process: every LinkedIn request, whoever makes it, goes through it. */
export const linkedinGate: Gate = createGate({ delayMs: config.requestDelayMs });
