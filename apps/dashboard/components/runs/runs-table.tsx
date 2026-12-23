import { Table, TableBody, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { RunsEmptyState, RunView } from '@/lib/runs/types';
import { RunRow } from './run-row';

/** A table, mirroring components/jobs/job-table.tsx: an empty state, or a header and rows. */
export function RunsTable({ rows, empty }: { rows: RunView[]; empty?: RunsEmptyState }) {
  if (rows.length === 0 && empty) {
    return (
      <div className="px-4 py-10 text-center">
        <p className="font-medium">{empty.headline}</p>
        <p className="mx-auto mt-2 max-w-[52ch] text-sm text-muted-foreground">{empty.hint}</p>
      </div>
    );
  }

  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="pl-4">Status</TableHead>
          <TableHead>Timing</TableHead>
          <TableHead>Duration</TableHead>
          <TableHead>Jobs</TableHead>
          <TableHead>Sources</TableHead>
          <TableHead className="pr-4">Error</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((run) => (
          <RunRow key={run.id} run={run} />
        ))}
      </TableBody>
    </Table>
  );
}
