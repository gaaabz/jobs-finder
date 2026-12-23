'use client';

import type { ProfileImportStatus } from '@jobs-finder/database';
import { CircleAlert, RotateCcw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { formatTimestamp } from '@/lib/format';
import { readImport, retryImport } from '@/lib/profile/actions';
import { IMPORT_POLL_INTERVAL_MS, type ImportView, isImportInFlight } from '@/lib/profile/types';

const LABELS: Record<ProfileImportStatus, string> = {
  QUEUED: 'Queued',
  IN_PROGRESS: 'Extracting',
  PROPOSED: 'Ready to review',
  ACCEPTED: 'Accepted',
  DISCARDED: 'Discarded',
  FAILED: 'Failed',
};

const HINTS: Partial<Record<ProfileImportStatus, string>> = {
  QUEUED: 'Waiting to start.',
  IN_PROGRESS: 'Reading your CV. This usually takes about a minute.',
  ACCEPTED: 'The profile below was updated from this CV.',
  DISCARDED: 'Nothing was changed.',
};

/** The latest import's state, polled while the harness works on it. */
export function ImportStatus({ initial }: { initial: ImportView }) {
  const router = useRouter();
  const [view, setView] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [retrying, startRetrying] = useTransition();

  useEffect(() => setView(initial), [initial]);

  const inFlight = isImportInFlight(view.status);
  useEffect(() => {
    if (!inFlight) return;
    const timer = setInterval(async () => {
      const next = await readImport(view.id).catch(() => null);
      if (next === null) return;
      setView(next);
      // The server page renders the review, so it has to re-render once the import settles.
      if (!isImportInFlight(next.status)) router.refresh();
    }, IMPORT_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [inFlight, view.id, router]);

  function onRetry() {
    setError(null);
    startRetrying(async () => {
      const result = await retryImport(view.id);
      if (!result.ok) setError(result.message);
    });
  }

  return (
    <div className="rounded-lg border p-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{view.sourceFileName}</span>
        <Badge variant={view.status === 'FAILED' ? 'destructive' : 'secondary'}>
          {inFlight && <Spinner className="size-3" />}
          {LABELS[view.status]}
        </Badge>
        <span className="text-muted-foreground">{formatTimestamp(new Date(view.createdAt))}</span>
      </div>
      {HINTS[view.status] !== undefined && (
        <p className="mt-2 text-sm text-muted-foreground">{HINTS[view.status]}</p>
      )}
      {view.status === 'FAILED' && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <p className="text-sm text-destructive">{view.error ?? 'The extraction failed.'}</p>
          <Button size="sm" variant="outline" onClick={onRetry} disabled={retrying}>
            {retrying ? <Spinner /> : <RotateCcw aria-hidden strokeWidth={1.75} />}
            Retry
          </Button>
        </div>
      )}
      {error !== null && (
        <p className="mt-2 flex items-center gap-1.5 text-sm text-destructive">
          <CircleAlert aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
          {error}
        </p>
      )}
    </div>
  );
}
