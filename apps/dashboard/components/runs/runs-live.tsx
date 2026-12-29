'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { readRuns } from '@/lib/runs/actions';
import { RUN_POLL_INTERVAL_MS, type RunsOverview } from '@/lib/runs/types';
import { searchSettingsHref } from '@/lib/search/links';
import { RunsSection } from './runs-section';

export function RunsLive({ initial }: { initial: RunsOverview }) {
  const [runs, setRuns] = useState(initial);
  const active = runs.inFlight.length > 0;
  const running = runs.inFlight.filter((run) => run.status === 'RUNNING');
  const pending = runs.inFlight.filter((run) => run.status === 'QUEUED');

  useEffect(() => setRuns(initial), [initial]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const timer = setInterval(() => {
      void readRuns().then(
        (next) => {
          if (!cancelled) setRuns(next);
        },
        () => {},
      );
    }, RUN_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [active]);

  return (
    <div className="flex flex-col gap-6">
      {active && (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <span
            aria-hidden
            className="size-1.5 animate-pulse rounded-full bg-primary motion-reduce:animate-none"
          />
          Live
        </span>
      )}
      <p className="text-sm text-muted-foreground">
        What each search looks for is in{' '}
        <Link href={searchSettingsHref()} className="fc-notice__link">
          Search settings
        </Link>
        .
      </p>
      {running.length > 0 && <RunsSection title="Running" rows={running} />}
      {pending.length > 0 && <RunsSection title="Waiting to start" rows={pending} />}
      <RunsSection
        title="Recent"
        rows={runs.recent}
        empty={{
          headline: 'No finished searches yet',
          hint: 'Finished searches show up here.',
        }}
      />
    </div>
  );
}
