import { prisma } from '@jobs-finder/database';
import { logger } from '../lib/logger';

/** The abort reason of a run the user stopped, as opposed to a process shutdown. */
export class RunCancelledError extends Error {
  constructor() {
    super('run cancelled by the user');
    this.name = 'RunCancelledError';
  }
}

export function isRunCancelled(signal?: AbortSignal): boolean {
  return signal?.aborted === true && signal.reason instanceof RunCancelledError;
}

export const CANCEL_POLL_INTERVAL_MS = 2_000;

export interface CancelWatch {
  signal: AbortSignal;
  stop(): void;
}

async function cancelRequested(runId: string): Promise<boolean> {
  const run = await prisma.executionRun.findUnique({
    where: { id: runId },
    select: { cancelRequestedAt: true },
  });
  return run?.cancelRequestedAt != null;
}

/**
 * A signal for one run: aborts when the process signal does (keeping its reason), or with a
 * RunCancelledError once the dashboard sets the run's `cancelRequestedAt`.
 */
export function watchForCancel(
  runId: string,
  parent?: AbortSignal,
  options: { intervalMs?: number; check?: (runId: string) => Promise<boolean> } = {},
): CancelWatch {
  const { intervalMs = CANCEL_POLL_INTERVAL_MS, check = cancelRequested } = options;
  const controller = new AbortController();

  const forward = () => controller.abort(parent?.reason);
  if (parent?.aborted) forward();
  else parent?.addEventListener('abort', forward, { once: true });

  let checking = false;
  const timer = setInterval(async () => {
    if (checking || controller.signal.aborted) return;
    checking = true;
    try {
      if (await check(runId)) {
        logger.info('run cancel requested, aborting', { runId });
        controller.abort(new RunCancelledError());
      }
    } catch (error) {
      logger.warn('could not check for a run cancel request', { runId, error });
    } finally {
      checking = false;
    }
  }, intervalMs);
  timer.unref();

  return {
    signal: controller.signal,
    stop: () => {
      clearInterval(timer);
      parent?.removeEventListener('abort', forward);
    },
  };
}
