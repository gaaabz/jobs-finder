import type { RunsEmptyState, RunView } from '@/lib/runs/types';
import { RunsTable } from './runs-table';

/** A section of /runs: a heading with its count, and the table (or empty state) beneath it. */
export function RunsSection({
  title,
  rows,
  empty,
}: {
  title: string;
  rows: RunView[];
  empty?: RunsEmptyState;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold tracking-tight text-muted-foreground">
        {title} <span className="font-mono tabular-nums">({rows.length})</span>
      </h2>
      <div className="overflow-hidden rounded-xl border bg-card">
        <RunsTable rows={rows} empty={empty} />
      </div>
    </section>
  );
}
