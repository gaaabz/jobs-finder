import { loadWorkspaceEnv, prisma } from '@jobs-finder/database';
import { runApplyWorker } from './apply/worker';
import { config } from './config';
import { sleep } from './lib/http';
import { logger } from './lib/logger';
import { runNewJobsNotice } from './new-jobs';
import { prismaDetailDeps, runDetailWorker } from './pipeline/detail-worker';
import { sweepLiveness } from './pipeline/liveness';
import { executeRun } from './pipeline/orchestrator';
import { reconcileMatches } from './pipeline/reconcile';
import { createScoringWorker } from './pipeline/scoring-worker';
import { closeOrphanedRuns, reclaimStaleRuns } from './pipeline/stale';
import { runProfileImportWorker } from './profile-import/worker';
import { claimQueuedRun } from './run-claim';
import { queueScheduledRuns } from './schedule';

// Idempotent (dotenv never overwrites an existing variable) and placed here rather than
// between the imports, which would only look ordered — ESM hoists all imports above any
// statement. Nothing above needs the environment at import time: the Prisma client is
// lazy and config.ts loads the env itself.
loadWorkspaceEnv();

/**
 * The execution plane's entry point.
 *
 * The Dashboard inserts an ExecutionRun with status QUEUED; this loop claims it and runs
 * the search, which enqueues cards in ScrapeQueue. Always-on workers in the same process
 * fetch details and score, independently of runs. No webhooks, no exposed ports: the
 * database is the contract, and every piece of work survives a restart on either side.
 */

const controller = new AbortController();
let activeRunId: string | null = null;
let shuttingDown = false;
const background: Promise<void>[] = [];

async function tick(): Promise<void> {
  await reclaimStaleRuns(config.staleRunTimeoutMs);
  try {
    await queueScheduledRuns(prisma, new Date());
  } catch (error) {
    logger.error('could not queue the scheduled search', { error });
  }

  const runId = await claimQueuedRun();
  if (!runId) return;

  activeRunId = runId;
  logger.info('claimed run', { runId });

  try {
    await executeRun(runId, controller.signal);
  } catch (error) {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    logger.error('run failed', { runId, error });
    await prisma.executionRun.update({
      where: { id: runId },
      data: { status: 'FAILED', finishedAt: new Date(), error: message },
    });
  } finally {
    activeRunId = null;
  }
}

/**
 * Waits until the last liveness check is `livenessIntervalMs` old, so a restart neither
 * skips the sweep nor repeats one that just ran.
 */
async function nextLivenessDelayMs(): Promise<number> {
  const last = await prisma.job.aggregate({ _max: { livenessCheckedAt: true } });
  const lastAt = last._max.livenessCheckedAt?.getTime();
  if (lastAt === undefined) return 0;
  return Math.max(0, lastAt + config.livenessIntervalMs - Date.now());
}

async function runLivenessLoop(signal: AbortSignal): Promise<void> {
  let delay = config.livenessIntervalMs;
  try {
    delay = await nextLivenessDelayMs();
  } catch (error) {
    logger.warn('could not read the last liveness check, waiting a full interval', { error });
  }
  while (!signal.aborted) {
    try {
      await sleep(delay, signal);
    } catch {
      return;
    }
    // sweepLiveness never throws and logs its own summary.
    await sweepLiveness(signal);
    // Always a full interval after a sweep: with no checked jobs the DB-derived delay is 0.
    delay = config.livenessIntervalMs;
  }
}

const RECONCILE_INTERVAL_MS = 60_000;

async function runReconcileLoop(signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    try {
      const linked = await reconcileMatches();
      if (linked > 0) logger.info('reconciled posting matches', { linked });
    } catch (error) {
      logger.warn('posting match reconciliation failed, continuing', { error });
    }
    try {
      await sleep(RECONCILE_INTERVAL_MS, signal);
    } catch {
      return;
    }
  }
}

function startBackgroundWorkers(): void {
  const lanes = Math.max(1, config.detailConcurrency);
  for (let lane = 0; lane < lanes; lane++) {
    const log = logger.child({ worker: 'detail', lane });
    background.push(runDetailWorker({ ...prismaDetailDeps, log }, controller.signal));
  }
  background.push(createScoringWorker().run(controller.signal));
  background.push(runLivenessLoop(controller.signal));
  background.push(runReconcileLoop(controller.signal));
  background.push(runProfileImportWorker(controller.signal));
  background.push(runApplyWorker(controller.signal));
  background.push(runNewJobsNotice(controller.signal));
}

/**
 * Marks the in-flight run as FAILED and lets the workers hand their leases back before
 * exiting. A run left in RUNNING by a deploy would be indistinguishable from one still
 * working; a leased row would wait for its lease to expire.
 */
/** A shutdown that cannot finish in this long is a shutdown that will be killed anyway. */
const SHUTDOWN_GRACE_MS = 10_000;

async function shutdown(reason: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('shutting down', { reason, activeRunId });

  controller.abort();

  // Hard deadline. The desktop app asks this process to stop and then kills it; a cleanup that
  // hangs on a stuck database call would turn every close into a forced kill. Exiting late but deliberately beats hanging.
  const deadline = setTimeout(() => {
    logger.warn('shutdown exceeded its grace period, exiting anyway', { reason });
    process.exit(1);
  }, SHUTDOWN_GRACE_MS);
  deadline.unref();

  if (activeRunId) {
    try {
      await prisma.executionRun.update({
        where: { id: activeRunId },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          error: `Interrupted by ${reason} before finishing.`,
        },
      });
    } catch (error) {
      logger.error('could not record the interrupted run', { activeRunId, error });
    }
  }

  // The abort killed in-flight calls; each worker releases what it held before settling.
  await Promise.allSettled(background);

  try {
    await prisma.$disconnect();
  } catch (error) {
    logger.error('disconnect failed during shutdown', { error });
  }

  clearTimeout(deadline);
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

async function main(): Promise<void> {
  logger.info('harness started', {
    pollIntervalMs: config.pollIntervalMs,
    staleRunTimeoutMs: config.staleRunTimeoutMs,
    detailConcurrency: config.detailConcurrency,
    livenessIntervalMs: config.livenessIntervalMs,
  });

  try {
    await closeOrphanedRuns();
  } catch (error) {
    logger.error('could not close orphaned runs; the stale reclaim will', { error });
  }

  startBackgroundWorkers();

  while (!shuttingDown) {
    try {
      await tick();
    } catch (error) {
      // The loop must outlive any single failure. A source blowing up, a dropped
      // connection, a malformed row — none of them are a reason to stop polling.
      logger.error('tick failed, continuing', { error });
    }

    if (shuttingDown) break;
    try {
      await sleep(config.pollIntervalMs, controller.signal);
    } catch {
      break; // aborted during shutdown
    }
  }
}

main().catch((error: unknown) => {
  logger.error('harness crashed', { error });
  process.exitCode = 1;
});
