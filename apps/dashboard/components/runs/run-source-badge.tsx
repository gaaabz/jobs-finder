import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { RunSourceExecutionView } from '@/lib/runs/types';
import { cn } from '@/lib/utils';
import { RUN_STATUS_ICONS } from './run-status-badge';

/**
 * One source execution, compact enough for several to sit on a run's row: the source's name
 * stands in for the label a full RunStatusBadge would spend on "Failed" or "Running".
 *
 * The strategy and job counts live in the tooltip rather than the badge — a fallback to the
 * public-guest path matters far less often than it needs to be visible at a glance, and the
 * badge would stop being compact the moment it tried to say everything at once.
 *
 * The status (and error) still need to reach a screen reader that never opens the tooltip at
 * all, so they are repeated as `sr-only` text inside the badge. `tabIndex={0}` on the trigger
 * is what lets a keyboard reach the tooltip in the first place — Radix opens it on focus, but
 * only once the trigger can receive one.
 */
export function RunSourceExecutionBadge({ execution }: { execution: RunSourceExecutionView }) {
  const Icon = RUN_STATUS_ICONS[execution.status];

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: not a control — a WCAG 1.4.13
            focus target so the tooltip (strategy, counts, error) opens on keyboard focus,
            same as it already does on hover. */}
        <span tabIndex={0}>
          <Badge variant={execution.status === 'SUCCESS' ? 'default' : 'outline'} className="gap-1">
            <Icon
              aria-hidden
              strokeWidth={1.75}
              className={cn(
                execution.status === 'RUNNING' && 'animate-spin motion-reduce:animate-none',
              )}
            />
            {execution.sourceLabel}
            <span className="sr-only">
              , {execution.statusLabel}
              {execution.error !== null && `: ${execution.error}`}
            </span>
          </Badge>
        </span>
      </TooltipTrigger>
      <TooltipContent className="flex flex-col items-start gap-1">
        <span>
          {execution.statusLabel} · {execution.strategyLabel} · {execution.jobsFound} found ·{' '}
          {execution.jobsCreated} new
        </span>
        {execution.error !== null && <span>{execution.error}</span>}
      </TooltipContent>
    </Tooltip>
  );
}
