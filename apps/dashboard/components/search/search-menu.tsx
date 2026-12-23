'use client';

import type { SourceName } from '@jobs-finder/database';
import { Search, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { SearchQueryPrefill } from '@/lib/search/queries';
import { cn } from '@/lib/utils';
import { SearchDialog } from './search-dialog';
import { SEARCH_CONFIGS } from './source-configs';

/**
 * Header entry point (D1): one "Searches" menu, one item per registered source. Picking
 * an item opens that source's config-driven dialog; only one dialog is ever mounted at a
 * time, so closing one and opening another cannot leave stale state behind.
 */
export function SearchMenu({
  prefills,
  onSaved,
  variant = 'default',
}: {
  prefills: Partial<Record<SourceName, SearchQueryPrefill>>;
  onSaved?: (text: string) => void;
  variant?: 'default' | 'factory';
}) {
  const factory = variant === 'factory';
  const [openSource, setOpenSource] = useState<SourceName | null>(null);
  const activeConfig = SEARCH_CONFIGS.find((config) => config.source === openSource) ?? null;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {factory ? (
            <button type="button" className="fc-btn fc-btn--labelled">
              <Search aria-hidden strokeWidth={1.75} />
              <span className="fc-btn__label">Searches</span>
            </button>
          ) : (
            <Button type="button" variant="outline" size="lg" className="text-[14px]">
              <SlidersHorizontal data-icon="inline-start" strokeWidth={1.75} />
              Searches
            </Button>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className={cn('w-auto min-w-56', factory && 'dark fc-menu')}
          data-motion={factory ? 'control' : undefined}
        >
          <DropdownMenuGroup>
            {SEARCH_CONFIGS.map((config) => (
              <DropdownMenuItem
                key={config.source}
                className={cn(
                  'px-2.5 py-2 text-[15px] whitespace-nowrap',
                  factory && 'text-[14px]',
                )}
                onSelect={() => setOpenSource(config.source)}
              >
                {/* The ellipsis marks a menu item that opens a dialog; the dialog's own title drops it. */}
                {config.title}…
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      {activeConfig !== null && (
        <SearchDialog
          config={activeConfig}
          variant={variant}
          prefill={prefills[activeConfig.source] ?? null}
          onSaved={onSaved}
          onOpenChange={(open) => {
            if (!open) setOpenSource(null);
          }}
        />
      )}
    </>
  );
}
