'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { RUN_POLL_INTERVAL_MS } from '@/lib/runs/types';

/**
 * Keeps `/runs` current while a run is in flight, the same `router.refresh()` poll
 * components/run-trigger.tsx uses for the header. No client-side run store exists here —
 * the page just asks the server for a fresh copy of itself on the same interval, and stops
 * the moment nothing is left to watch.
 */
export function RunsAutoRefresh({ active }: { active: boolean }) {
  const router = useRouter();

  useEffect(() => {
    if (!active) return;

    const timer = setInterval(() => router.refresh(), RUN_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [active, router]);

  if (!active) return null;

  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span
        aria-hidden
        className="size-1.5 animate-pulse rounded-full bg-primary motion-reduce:animate-none"
      />
      Live
    </span>
  );
}
