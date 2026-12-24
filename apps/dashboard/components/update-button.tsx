'use client';

import type { AppUpdate } from '@jobs-finder/database/app-update';
import { ArrowDownToLine, RotateCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { updateText } from '@/lib/app-update';

declare global {
  interface Window {
    onAppUpdate?: (listener: (update: AppUpdate) => void) => () => void;
    runAppUpdate?: () => void;
  }
}

export function UpdateButton() {
  const [update, setUpdate] = useState<AppUpdate | null>(null);
  useEffect(() => window.onAppUpdate?.(setUpdate), []);
  if (!update || update.status === 'none') return null;

  const busy = update.status === 'downloading' || update.status === 'installing';
  const Icon = update.status === 'ready' ? RotateCw : ArrowDownToLine;
  const { label, detail } = updateText(update);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="fc-btn fc-btn--labelled fc-update"
          data-problem={update.problem !== null || undefined}
          aria-disabled={busy || undefined}
          onClick={() => {
            if (!busy) window.runAppUpdate?.();
          }}
        >
          {busy ? <Spinner aria-hidden /> : <Icon aria-hidden strokeWidth={1.75} />}
          <span className="fc-btn__label">{label}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent>{detail}</TooltipContent>
    </Tooltip>
  );
}
