import { CircleAlert } from 'lucide-react';
import { TableCell, TableRow } from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { isRunInFlight, type RunView } from '@/lib/runs/types';
import { RunSourceExecutionBadge } from './run-source-badge';
import { RunStatusBadge } from './run-status-badge';

function Counters({ run }: { run: RunView }) {
  return (
    <span className="font-mono text-xs tabular-nums text-muted-foreground">
      {isRunInFlight(run.status)
        ? 'Shown when it ends'
        : `${run.counters.jobsFound} found · ${run.counters.jobsCreated} new`}
    </span>
  );
}

/** One ExecutionRun, in the shape every /runs section shares. */
export function RunRow({ run }: { run: RunView }) {
  return (
    <TableRow className="hover:bg-muted/40">
      <TableCell className="py-3 pl-4 align-top">
        <div className="flex flex-col gap-1">
          <RunStatusBadge status={run.status} label={run.statusLabel} />
          {run.unclaimed && (
            <span className="inline-flex items-center gap-1 text-xs text-destructive">
              <CircleAlert aria-hidden className="size-3 shrink-0" strokeWidth={1.75} />
              Not started yet
            </span>
          )}
          <span className="text-xs text-muted-foreground">
            {run.scopeLabel} · {run.triggerLabel}
          </span>
        </div>
      </TableCell>

      <TableCell className="py-3 align-top text-xs text-muted-foreground">
        <div className="flex flex-col gap-0.5">
          <span>Created {run.createdAtLabel}</span>
          {run.startedAtLabel !== null && <span>Started {run.startedAtLabel}</span>}
          {run.finishedAtLabel !== null && <span>Finished {run.finishedAtLabel}</span>}
        </div>
      </TableCell>

      <TableCell className="py-3 align-top font-mono text-xs tabular-nums">
        {run.durationLabel ?? '—'}
      </TableCell>

      <TableCell className="py-3 align-top">
        <Counters run={run} />
      </TableCell>

      <TableCell className="py-3 align-top">
        <div className="flex flex-wrap gap-1">
          {run.sourceExecutions.length === 0 ? (
            <span className="text-xs text-muted-foreground">—</span>
          ) : (
            run.sourceExecutions.map((execution) => (
              <RunSourceExecutionBadge key={execution.id} execution={execution} />
            ))
          )}
        </div>
      </TableCell>

      <TableCell className="py-3 pr-4 align-top">
        {run.error === null ? (
          <span className="text-xs text-muted-foreground">—</span>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              {/* biome-ignore lint/a11y/noNoninteractiveTabindex: not a control — a WCAG
                  1.4.13 focus target so the full error opens on keyboard focus, same as it
                  already does on hover. */}
              <span tabIndex={0} className="block max-w-40 truncate text-xs text-destructive">
                {run.error}
              </span>
            </TooltipTrigger>
            <TooltipContent className="max-w-sm text-wrap">{run.error}</TooltipContent>
          </Tooltip>
        )}
      </TableCell>
    </TableRow>
  );
}
