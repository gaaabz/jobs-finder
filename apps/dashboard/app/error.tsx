'use client';

import { CircleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * The error state names the problem and the way out.
 *
 * Almost every failure that reaches here is the same one: the database is unreachable, or
 * DATABASE_URL is missing from the workspace-root .env. Saying "something went wrong" would
 * hide the one fact that lets the user fix it.
 */
export default function ErrorState({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="mx-auto max-w-[72ch] py-10">
      <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
        <CircleAlert aria-hidden className="size-5 text-destructive" strokeWidth={1.75} />
        This page could not load
      </h1>

      <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
        The dashboard reads the database directly, so this is almost always the connection: either
        DATABASE_URL is missing from the workspace-root <code className="font-mono">.env</code> or
        the database refused the connection.
      </p>

      <p className="mt-3 font-mono text-sm break-words text-destructive">{error.message}</p>

      {error.digest !== undefined && (
        <p className="mt-2 font-mono text-xs text-muted-foreground">Digest {error.digest}</p>
      )}

      <Button type="button" variant="outline" size="sm" className="mt-6" onClick={reset}>
        Try again
      </Button>
    </div>
  );
}
