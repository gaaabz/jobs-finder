import type { RunStatus, SearchQuery } from '@jobs-finder/database';
import { prisma } from '@jobs-finder/database';
import { logger } from '../lib/logger';
import { SOURCES } from '../sources/registry';
import type { JobSource } from '../sources/types';
import { isRunCancelled, watchForCancel } from './cancel';
import { PipelineEvents } from './events';
import { type DiscoverDeps, discoverSource, emptyDiscoverProgress } from './ingest';
import { pageSettlerFor } from './page-settle';
import { deriveRunOutcome, resolveRunQueries } from './scope';
import { scoringView } from './scoring-worker';
import { enqueueCards } from './scrape-queue';
import { failureText, sourceFailureOutcome } from './source-outcome';

/** Counters that survive an aborted run, so a cancelled run still reports its work. */
interface Totals {
  /** Cards the searches listed. */
  jobsFound: number;
  /** Listed cards already known (a JobPosting or a queue row). */
  duplicatesFound: number;
  /** Cards newly enqueued. */
  jobsCreated: number;
}

/**
 * Runs one ExecutionRun: a search for every enabled SearchQuery in the run's scope (NULL =
 * all enabled) whose source is switched on, enqueueing each new card in ScrapeQueue. Detail
 * fetching and scoring happen in the always-on queue workers, so stopping a run only stops
 * searching.
 *
 * A source that throws is recorded as a failed SourceExecution and the run continues with
 * the others: losing LinkedIn should not also lose Somewhere, and PARTIAL_SUCCESS says the
 * system was degraded.
 *
 * `enqueue` is injectable for tests; it defaults to ScrapeQueue.
 */
export async function executeRun(
  runId: string,
  processSignal?: AbortSignal,
  enqueue?: DiscoverDeps['enqueue'],
): Promise<RunStatus> {
  const log = logger.child({ runId });
  const watch = watchForCancel(runId, processSignal);
  const totals: Totals = { jobsFound: 0, duplicatesFound: 0, jobsCreated: 0 };

  try {
    return await runSearch(runId, watch.signal, log, totals, enqueue);
  } catch (error) {
    if (!isRunCancelled(watch.signal)) throw error;

    await prisma.executionRun.update({
      where: { id: runId },
      data: { status: 'CANCELLED', error: null, finishedAt: new Date(), ...totals },
    });
    log.info('run cancelled', { ...totals });
    return 'CANCELLED';
  } finally {
    watch.stop();
  }
}

async function runSearch(
  runId: string,
  signal: AbortSignal,
  log: ReturnType<typeof logger.child>,
  totals: Totals,
  enqueue?: DiscoverDeps['enqueue'],
): Promise<RunStatus> {
  // The run's own scope, read at claim time. NULL is the legacy "every enabled query"
  // behavior; a value restricts this run to one source.
  const run = await prisma.executionRun.findUnique({
    where: { id: runId },
    select: { source: true, userId: true },
  });
  if (!run?.userId) throw new Error(`ExecutionRun ${runId} has no user`);
  const { userId } = run;
  const scope = run.source ?? null;

  const settings = await prisma.userSettings.findUnique({
    where: { userId },
    select: { enabledSources: true },
  });

  const profile = await prisma.candidateProfile.findFirst({
    where: { userId, isActive: true },
    select: { excludedCompanies: true },
  });

  const enabledQueries = await prisma.searchQuery.findMany({ where: { enabled: true, userId } });
  const registeredSources = SOURCES.map((source) => source.name);
  const { eligible, unmatchedSources, allSourcesDisabled } = resolveRunQueries(
    enabledQueries,
    scope,
    registeredSources,
    settings?.enabledSources ?? registeredSources,
  );

  if (allSourcesDisabled) {
    log.info('every source this run could search is switched off; nothing to do', {
      scope,
      enabledSources: settings?.enabledSources,
    });
    await prisma.executionRun.update({
      where: { id: runId },
      data: { status: 'SUCCESS', error: null, finishedAt: new Date() },
    });
    return 'SUCCESS';
  }

  // Drift is not silent: a source with enabled queries that this harness does not
  // implement would otherwise be skipped with a green run.
  for (const source of unmatchedSources) {
    log.warn('enabled SearchQuery source is not registered in this harness', { source });
  }
  if (eligible.length === 0) log.warn('no enabled SearchQuery to search', { scope });

  const deps: DiscoverDeps = {
    enqueue:
      enqueue ?? ((entries, criteria) => enqueueCards(entries, runId, userId, undefined, criteria)),
    events: new PipelineEvents(runId, undefined, userId),
    excludedCompanies: profile?.excludedCompanies ?? [],
    settle: pageSettlerFor(userId, scoringView.isRegistered()),
  };
  let succeeded = 0;
  let failed = 0;
  let degraded = 0;

  for (const query of eligible) {
    for (const source of SOURCES) {
      if (source.name !== query.source) continue;
      if (signal.aborted) throw signal.reason ?? new Error('aborted');

      const result = await runSource(runId, source, query, totals, log, deps, signal);
      if (result === 'failed') failed += 1;
      else {
        succeeded += 1;
        if (result === 'degraded') degraded += 1;
      }
    }
  }
  if (signal.aborted) throw signal.reason ?? new Error('aborted');

  const outcome = deriveRunOutcome({
    eligibleCount: eligible.length,
    unmatchedSources,
    succeeded,
    failed,
    degraded,
    quotaExhausted: false,
    interrupted: false,
  });

  await prisma.executionRun.update({
    where: { id: runId },
    data: { status: outcome.status, error: outcome.error, finishedAt: new Date(), ...totals },
  });

  log.info('run finished', { status: outcome.status, ...totals });
  return outcome.status;
}

type SourceResult = 'ok' | 'degraded' | 'failed';

async function runSource(
  runId: string,
  source: JobSource,
  query: SearchQuery,
  totals: Totals,
  log: ReturnType<typeof logger.child>,
  deps: DiscoverDeps,
  signal: AbortSignal,
): Promise<SourceResult> {
  const execution = await prisma.sourceExecution.create({
    data: {
      executionRunId: runId,
      source: source.name,
      // Provisional. The source reports which path it actually took, and a fall back to
      // the degraded one is what makes the parent run PARTIAL_SUCCESS.
      strategy: 'PUBLIC_GUEST',
      status: 'RUNNING',
      startedAt: new Date(),
    },
  });

  const sourceLog = log.child({ source: source.name, searchQuery: query.name });
  const progress = emptyDiscoverProgress();
  const bank = () => {
    totals.jobsFound += progress.seen;
    totals.duplicatesFound += progress.seen - progress.enqueued;
    totals.jobsCreated += progress.enqueued;
  };

  try {
    const outcome = await discoverSource(source, query, deps, { signal, progress });
    bank();

    await prisma.sourceExecution.update({
      where: { id: execution.id },
      data: {
        status: 'SUCCESS',
        strategy: outcome.strategy,
        jobsFound: outcome.seen,
        jobsCreated: outcome.enqueued,
        finishedAt: new Date(),
        error: outcome.warnings.length > 0 ? outcome.warnings.join('; ') : null,
      },
    });

    sourceLog.info('source finished', {
      strategy: outcome.strategy,
      found: outcome.seen,
      enqueued: outcome.enqueued,
    });

    // A search that completes is 'ok'; 'degraded' comes only from a search that failed after collecting.
    return 'ok';
  } catch (error) {
    // Full message on purpose: a truncated stack trace is useless three days later.
    const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    const message = failureText(reason, progress.warnings);
    // Cards enqueued before the failure are real rows; the counters must say so.
    bank();
    const ending = sourceFailureOutcome({
      cancelled: isRunCancelled(signal),
      enqueued: progress.enqueued,
    });

    await prisma.sourceExecution.update({
      where: { id: execution.id },
      data: {
        status: ending.status,
        error: message,
        finishedAt: new Date(),
        jobsFound: progress.seen,
        jobsCreated: progress.enqueued,
      },
    });

    sourceLog.error('source failed, run continues', { error, status: ending.status });
    return ending.result;
  }
}
