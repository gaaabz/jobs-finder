'use client';

import { ChevronDownIcon } from 'lucide-react';
import { useState } from 'react';
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { LocationOption } from '@/lib/search/options';
import { cn } from '@/lib/utils';

function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function LocationCombobox({
  id,
  options,
  value,
  onValueChange,
  disabled,
  contentClassName,
}: {
  id: string;
  options: readonly LocationOption[];
  value: string;
  onValueChange(key: string): void;
  disabled?: boolean;
  contentClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const selected = options.find((option) => option.key === value);
  const needle = fold(query.trim());
  const visible =
    needle.length === 0 ? options : options.filter((option) => fold(option.label).includes(needle));

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
    >
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className={cn(
            'flex h-10 w-full items-center justify-between gap-1.5 rounded-lg border border-input bg-transparent py-2 pr-2 pl-2.5 text-[15px] whitespace-nowrap transition-colors outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30 dark:hover:bg-input/50',
          )}
        >
          <span className="truncate">{selected?.label ?? ''}</span>
          <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        avoidCollisions={false}
        className={cn('w-(--radix-popover-trigger-width) gap-0 p-0', contentClassName)}
        data-motion={contentClassName ? 'control' : undefined}
      >
        <Command shouldFilter={false}>
          <CommandInput
            placeholder="Search…"
            value={query}
            onValueChange={setQuery}
            className="text-[15px]"
          />
          <CommandList onWheel={(event) => event.stopPropagation()}>
            <CommandEmpty>No location found</CommandEmpty>
            {visible.map((option) => (
              <CommandItem
                key={option.key}
                value={option.key}
                data-checked={option.key === value}
                className="py-2 text-[15px]"
                onSelect={() => {
                  onValueChange(option.key);
                  setOpen(false);
                }}
              >
                {option.label}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
