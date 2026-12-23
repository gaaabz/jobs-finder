'use client';

import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/** Enter or comma adds; Backspace on an empty input removes the last chip. */
export function ChipList({
  value,
  onChange,
  label,
  placeholder = 'Add…',
}: {
  value: string[];
  onChange(next: string[]): void;
  label: string;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState('');

  function add() {
    const item = draft.trim();
    setDraft('');
    if (item.length > 0 && !value.includes(item)) onChange([...value, item]);
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {value.map((item) => (
        <Badge key={item} variant="secondary" className="h-6 gap-1 pr-1">
          {item}
          <button
            type="button"
            aria-label={`Remove ${item}`}
            onClick={() => onChange(value.filter((other) => other !== item))}
            className="rounded-sm text-muted-foreground hover:text-foreground"
          >
            <X aria-hidden className="size-3" />
          </button>
        </Badge>
      ))}
      <Input
        aria-label={label}
        value={draft}
        placeholder={placeholder}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={add}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ',') {
            event.preventDefault();
            add();
          } else if (event.key === 'Backspace' && draft === '' && value.length > 0) {
            onChange(value.slice(0, -1));
          }
        }}
        className="h-7 w-32 flex-1"
      />
    </div>
  );
}

/** One input per line, for entries too long to read as chips. */
export function TextList({
  value,
  onChange,
  label,
  max,
}: {
  value: string[];
  onChange(next: string[]): void;
  label: string;
  max?: number;
}) {
  return (
    <div className="space-y-1.5">
      {value.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: entries are edited in place, so text is not a stable key.
        <div key={index} className="flex items-center gap-1.5">
          <Input
            aria-label={`${label} ${index + 1}`}
            value={item}
            onChange={(event) =>
              onChange(value.map((other, at) => (at === index ? event.target.value : other)))
            }
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove ${label} ${index + 1}`}
            onClick={() => onChange(value.filter((_, at) => at !== index))}
          >
            <X aria-hidden />
          </Button>
        </div>
      ))}
      {(max === undefined || value.length < max) && (
        <Button type="button" variant="ghost" size="xs" onClick={() => onChange([...value, ''])}>
          <Plus aria-hidden />
          Add
        </Button>
      )}
    </div>
  );
}

export function NumberInput({
  value,
  onChange,
  label,
  placeholder = 'Not stated',
  className,
}: {
  value: number | null;
  onChange(next: number | null): void;
  label: string;
  placeholder?: string;
  className?: string;
}) {
  return (
    <Input
      type="number"
      min={0}
      step={1}
      inputMode="numeric"
      aria-label={label}
      value={value ?? ''}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value === '' ? null : Number(event.target.value))}
      className={cn('w-28', className)}
    />
  );
}

export function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      className={cn(
        'min-h-20 w-full rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30',
        className,
      )}
      {...props}
    />
  );
}
