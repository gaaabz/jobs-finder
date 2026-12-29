'use server';

import { isUniqueViolation, type SourceName } from '@jobs-finder/database';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import { formatSource } from '@/lib/format';
import type { ActionResult } from '@/lib/jobs/actions';
import { readReadySources } from '@/lib/search/schedules';
import { requireUser } from '@/lib/session';
import { readUserControls } from '@/lib/settings/user-settings';
import { readRunsOverview } from './queries';
import {
  isRunInFlight,
  isUnclaimed,
  RUN_STATUS_LABELS,
  type RunProgress,
  type RunsOverview,
} from './types';
import { stopUserRun } from './user-runs';

/**
 * Triggering a search inserts a row. That is the whole plane-to-plane contract.
 *
 * The dashboard never spawns the scoring CLI and never shells out. An HTTP request that
 * runs the pipeline hangs for ten minutes, dies when the browser closes, and puts the
 * Claude OAuth token inside a process reachable from the internet. schema.prisma calls the
 * database "the contract between planes"; apps/harness/src/enqueue.ts does exactly this,
 * and the harness claims the row on its next poll.
 */

const ALREADY_IN_FLIGHT =
  'A run is already in progress. Wait for it to finish before starting another.';

export type QueueRunResult = { ok: true; runId: string } | { ok: false; message: string };

/**
 * Queues a run, optionally scoped to one source.
 *
 * `options.source` becomes `ExecutionRun.source`, read by the harness at claim time
 * (apps/harness/src/pipeline/scope.ts): `NULL` (the default, when no source is passed)
 * keeps today's "every enabled query" behavior for `RunTrigger`'s "Run search" and every
 * other unscoped caller; a source narrows both the enabled-query guard below and the run
 * itself to that source, so "Save & run LinkedIn" only ever executes the LinkedIn query.
 */
export async function queueRun(options?: { source?: SourceName }): Promise<QueueRunResult> {
  const user = await requireUser();
  const scope = options?.source ?? null;
  try {
    const controls = await readUserControls(prisma, user.id);
    if (controls.searchPaused) {
      return { ok: false, message: 'Search is paused. Resume it before running a search.' };
    }

    const ready = await readReadySources(prisma, user.id);
    if (scope === null ? ready.length === 0 : !ready.includes(scope)) {
      return {
        ok: false,
        message:
          scope === null
            ? 'No source that is on has a search to run. Set one up in Search settings.'
            : `${formatSource(scope)} is off or has no saved search. Set it up in Search settings.`,
      };
    }

    const inFlight = await prisma.executionRun.findFirst({
      where: { userId: user.id, status: { in: ['QUEUED', 'RUNNING'] } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, status: true },
    });
    if (inFlight !== null) {
      return {
        ok: false,
        message: `A run is already ${RUN_STATUS_LABELS[inFlight.status].toLowerCase()}. Wait for it to finish before starting another.`,
      };
    }

    const run = await prisma.executionRun.create({
      data: {
        userId: user.id,
        trigger: 'MANUAL',
        status: 'QUEUED',
        source: scope,
      },
    });
    revalidatePath('/runs');
    return { ok: true, runId: run.id };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, message: ALREADY_IN_FLIGHT };
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `Could not queue the run: ${detail}. Nothing was started.` };
  }
}

export async function readRuns(): Promise<RunsOverview> {
  return readRunsOverview();
}

/** One reading of a run's counters, for the trigger control's poll loop. */
export async function readRunProgress(runId: string): Promise<RunProgress | null> {
  const user = await requireUser();
  const run = await prisma.executionRun.findFirst({
    where: { id: runId, userId: user.id },
    select: {
      id: true,
      status: true,
      jobsFound: true,
      jobsCreated: true,
      jobsScored: true,
      jobsPassed: true,
      error: true,
      cancelRequestedAt: true,
      createdAt: true,
      startedAt: true,
      finishedAt: true,
    },
  });
  if (run === null) return null;

  const now = new Date();
  const since = run.startedAt ?? run.createdAt;
  const until = run.finishedAt ?? now;

  return {
    id: run.id,
    status: run.status,
    statusLabel: RUN_STATUS_LABELS[run.status],
    stopRequested: run.cancelRequestedAt !== null && isRunInFlight(run.status),
    jobsFound: run.jobsFound,
    jobsCreated: run.jobsCreated,
    jobsScored: run.jobsScored,
    jobsPassed: run.jobsPassed,
    error: run.error,
    unclaimed: isUnclaimed(run.status, run.createdAt, now),
    elapsedSeconds: Math.max(0, Math.round((until.getTime() - since.getTime()) / 1000)),
  };
}

/** The run the trigger control adopts on load, so a refresh does not lose a live run. */
export async function readLatestRun(): Promise<RunProgress | null> {
  const user = await requireUser();
  const latest = await prisma.executionRun.findFirst({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
    select: { id: true, status: true },
  });
  if (latest === null || !isRunInFlight(latest.status)) return null;
  return readRunProgress(latest.id);
}

/**
 * Stops a run. A QUEUED run is cancelled on the spot (the same conditional update the
 * harness claims with, so the two cannot both win); a RUNNING one gets `cancelRequestedAt`,
 * which the harness polls and turns into CANCELLED once it has aborted. A run that already
 * finished is left alone.
 */
export async function stopRun(runId: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    const outcome = await stopUserRun(prisma, user.id, runId, new Date());
    if (outcome === 'not-found') return { ok: false, message: 'That run does not exist.' };
    return { ok: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `Could not stop the run: ${detail}.` };
  }
}
