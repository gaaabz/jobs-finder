'use client';

import { CircleAlert, Play, Square } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { Button } from '@/components/ui/button';
import { queueRun, readRunProgress, stopRun } from '@/lib/runs/actions';
import { isRunInFlight, RUN_POLL_INTERVAL_MS, type RunProgress } from '@/lib/runs/types';
import { cn } from '@/lib/utils';

function counters(run: RunProgress): string {
  return `${run.jobsFound} found · ${run.jobsCreated} new in the queue`;
}

/**
 * Queues a search run and reports what happens to it. Detail fetching and scoring drain the
 * queue independently, so stopping only stops searching.
 *
 * Progress is polled from the ExecutionRun counters the pipeline writes as it goes. The
 * only state that could mislead is a run nobody picks up, so QUEUED is reported with the
 * time it has waited and, past three harness poll cycles, with the plain conclusion that
 * no harness is listening. Nothing here spins forever.
 */
export function RunTrigger({
  initialRun,
  compact = false,
  searchPaused = false,
  onSettled,
}: {
  initialRun: RunProgress | null;
  /** Hides routine progress text for hosts that show run status themselves; problems still show. */
  compact?: boolean;
  /** Blocks starting a run; the server refuses it too. */
  searchPaused?: boolean;
  /** Called once with the final reading when a run this control follows finishes. */
  onSettled?(run: RunProgress): void;
}) {
  const router = useRouter();
  const [run, setRun] = useState<RunProgress | null>(initialRun);
  const [error, setError] = useState<string | null>(null);
  const [queueing, startQueueing] = useTransition();
  const [stopping, startStopping] = useTransition();
  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;

  const runId = run?.id ?? null;
  const inFlight = run !== null && isRunInFlight(run.status);

  /**
   * Adopts a run queued elsewhere — another surface's run request — after its
   * `router.refresh()` brings a fresh `initialRun` prop. `useState(initialRun)` above only
   * reads the prop once, so without this the header would stay blank until the user
   * navigated away and back. `readLatestRun` (lib/runs/actions.ts) only ever returns an
   * in-flight run or null, so a `null` prop here means "nothing newer," and this must not
   * clobber a finished run's message that the poll loop below already produced.
   */
  useEffect(() => {
    if (initialRun === null) return;
    setRun((current) => (current !== null && isRunInFlight(current.status) ? current : initialRun));
  }, [initialRun]);

  useEffect(() => {
    if (runId === null || !inFlight) return;

    let cancelled = false;
    const timer = setInterval(() => {
      void readRunProgress(runId).then((next) => {
        if (cancelled || next === null) return;
        setRun(next);
        // The run just finished, so the list behind this control is out of date.
        if (!isRunInFlight(next.status)) {
          router.refresh();
          settledRef.current?.(next);
        }
      });
    }, RUN_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [runId, inFlight, router]);

  function onTrigger() {
    setError(null);
    startQueueing(async () => {
      const result = await queueRun();
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setRun(await readRunProgress(result.runId));
    });
  }

  function onStop() {
    if (run === null) return;
    const id = run.id;
    setError(null);
    startStopping(async () => {
      const result = await stopRun(id);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      const next = await readRunProgress(id);
      if (next === null) return;
      setRun(next);
      if (!isRunInFlight(next.status)) {
        router.refresh();
        settledRef.current?.(next);
      }
    });
  }

  const stopPending = stopping || run?.stopRequested === true;

  return (
    <div className="flex items-center gap-3">
      <p
        aria-live="polite"
        className={cn(
          'hidden max-w-md text-xs text-muted-foreground md:block',
          compact && error === null && !run?.unclaimed && run?.status !== 'FAILED' && 'md:hidden',
        )}
      >
        {error !== null ? (
          <span className="inline-flex items-center gap-1.5 text-destructive">
            <CircleAlert aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
            {error}
          </span>
        ) : run === null ? null : run.unclaimed ? (
          <span className="inline-flex items-center gap-1.5 text-destructive">
            <CircleAlert aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
            The search has waited {run.elapsedSeconds}s without starting. Close and open the app to
            restart the search engine.
          </span>
        ) : run.status === 'QUEUED' ? (
          <>
            Queued <span className="font-mono tabular-nums">{run.elapsedSeconds}s</span> ago, about
            to start.
          </>
        ) : run.status === 'FAILED' ? (
          <span className="text-destructive">
            {run.statusLabel}
            {run.error === null ? '.' : `: ${run.error}`}
          </span>
        ) : (
          <>
            {run.statusLabel} · <span className="font-mono tabular-nums">{counters(run)}</span>
          </>
        )}
      </p>

      {inFlight && compact ? (
        <button
          type="button"
          onClick={onStop}
          disabled={stopPending}
          title="Stops searching; cards already found keep being processed"
          className="inline-flex h-[34px] shrink-0 cursor-pointer items-center gap-[7px] rounded-[8px] border border-[rgba(248,113,113,.35)] bg-[rgba(248,113,113,.12)] px-3 text-[12.5px] font-semibold text-[#F87171] hover:bg-[rgba(248,113,113,.2)] disabled:cursor-default disabled:opacity-70"
        >
          <Square aria-hidden className="size-3 fill-current" strokeWidth={2} />
          {stopPending ? 'Stopping…' : 'Stop search'}
        </button>
      ) : inFlight ? (
        <Button type="button" variant="destructive" onClick={onStop} disabled={stopPending}>
          <Square aria-hidden className="fill-current" strokeWidth={1.75} />
          {stopPending ? 'Stopping…' : 'Stop search'}
        </Button>
      ) : (
        <Button
          type="button"
          onClick={onTrigger}
          disabled={queueing || searchPaused}
          title={searchPaused ? 'Search is paused. Resume it to run a search.' : undefined}
        >
          <Play aria-hidden strokeWidth={1.75} />
          {queueing ? 'Queueing…' : 'Run search'}
        </Button>
      )}
    </div>
  );
}
