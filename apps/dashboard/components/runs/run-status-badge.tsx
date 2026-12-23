import type { RunStatus } from '@jobs-finder/database';
import { CircleAlert, CircleCheck, CircleSlash, CircleX, Clock, Loader2 } from 'lucide-react';
import type { ComponentType, SVGProps } from 'react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

/**
 * One icon per RunStatus, shared with the compact per-source badges in
 * components/runs/run-source-badge.tsx so a run and its source executions read as the same
 * vocabulary.
 */
export const RUN_STATUS_ICONS: Record<RunStatus, ComponentType<SVGProps<SVGSVGElement>>> = {
  QUEUED: Clock,
  RUNNING: Loader2,
  SUCCESS: CircleCheck,
  PARTIAL_SUCCESS: CircleAlert,
  FAILED: CircleX,
  CANCELLED: CircleSlash,
};

/**
 * Status carried by a word and a shape, never colour alone — the same rule
 * components/jobs/status-badge.tsx follows for jobs. SUCCESS is the only filled badge, the
 * state a run is trying to reach; RUNNING keeps its clock spinning rather than swapping
 * shapes, so the row actually doing something is the one that visibly moves.
 */
export function RunStatusBadge({ status, label }: { status: RunStatus; label: string }) {
  const Icon = RUN_STATUS_ICONS[status];
  return (
    <Badge variant={status === 'SUCCESS' ? 'default' : 'outline'} className="gap-1">
      <Icon
        aria-hidden
        strokeWidth={1.75}
        className={cn(status === 'RUNNING' && 'animate-spin motion-reduce:animate-none')}
      />
      {label}
    </Badge>
  );
}
