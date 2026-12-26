'use client';

import type {
  DesktopAiChoice,
  DesktopProviderCatalogEntry,
} from '@jobs-finder/database/desktop-ai';
import { ChevronDown, Plus, Star } from 'lucide-react';
import Link from 'next/link';
import { type KeyboardEvent, type ReactNode, useRef, useState } from 'react';
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  describeChoice,
  effortLabel,
  modelKey,
  modelRows,
  pickModel,
  searchModels,
} from '@/lib/settings/model-choice';
import type { DesktopScoringSettings } from '@/lib/settings/queries';
import { cn } from '@/lib/utils';
import { ProviderIcon } from './provider-icon';
import type { ModelCatalog } from './use-model-catalog';

const FAVORITES = 'favorites';

function statusOf(entry: DesktopProviderCatalogEntry): string {
  if (!entry.installed)
    return `${entry.label}: ${entry.status === 'missing' ? 'not installed' : 'not responding'}`;
  return entry.status === 'error' ? `${entry.label}: models not available` : entry.label;
}

function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLElement>('button:not([aria-disabled="true"]), a'),
  ];
  const index = items.indexOf(document.activeElement as HTMLElement);
  items[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
}

function moveColumn(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  const step = event.key === 'ArrowLeft' ? -1 : 1;
  const { target } = event;
  if (target instanceof HTMLInputElement) {
    const edge = step < 0 ? 0 : target.value.length;
    if (target.selectionStart !== edge || target.selectionEnd !== edge) return;
  }
  const columns = [...event.currentTarget.children];
  const from = columns.findIndex((column) => column.contains(target as Node));
  const next = columns[from + step];
  const focus =
    next?.querySelector<HTMLElement>('input, [aria-pressed="true"]') ??
    next?.querySelector<HTMLElement>('button');
  if (!focus) return;
  event.preventDefault();
  focus.focus();
}

function RailButton({
  label,
  pressed,
  disabled,
  onClick,
  children,
}: {
  label: string;
  pressed: boolean;
  disabled?: boolean;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={pressed}
          aria-disabled={disabled || undefined}
          onClick={() => !disabled && onClick()}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="left" sideOffset={6} className="z-70">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

export function ModelPicker({
  label,
  choice,
  settings,
  catalog: { entries, loading, failed },
  favorites,
  error,
  align = 'start',
  className,
  manageHref,
  onOpenChange,
  onChoose,
  onToggleFavorite,
}: {
  label: string;
  choice: DesktopAiChoice | null;
  settings: Pick<DesktopScoringSettings, 'customProviders' | 'writable'>;
  catalog: ModelCatalog;
  favorites: string[];
  error?: string | null;
  align?: 'start' | 'end';
  className?: string;
  manageHref?: string;
  onOpenChange?(open: boolean): void;
  onChoose(choice: DesktopAiChoice): void;
  onToggleFavorite(key: string): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const effortColumn = useRef<HTMLFieldSetElement>(null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const current = choice ?? { provider: '' };
  const shown = choice && describeChoice(choice, entries, settings.customProviders);
  const chosenKey = modelKey(current);
  const tab = picked ?? current.provider;
  const searching = query.trim() !== '';
  const all = entries ? modelRows(entries, current) : [];
  const rows = searching
    ? searchModels(all, query)
    : all.filter((row) => (tab === FAVORITES ? favorites.includes(row.key) : row.provider === tab));
  const chosen = all.find((row) => row.key === chosenKey);
  const efforts = chosen?.model.efforts ?? [];
  const entry = entries?.find((candidate) => candidate.id === tab);
  const note =
    error ??
    (failed
      ? 'Could not read the models from your CLIs. Open this again to retry.'
      : !entries
        ? 'Checking your CLIs…'
        : !entries.some((candidate) => candidate.installed)
          ? 'No supported CLI was found. Install Claude Code, Codex, OpenCode or Grok with your own account.'
          : shown?.unlisted
            ? `This CLI does not list ${shown.name}, so it may not work.`
            : !searching && entry?.message
              ? `${entry.label}: ${entry.message}`
              : null);

  function changeOpen(next: boolean) {
    setOpen(next);
    onOpenChange?.(next);
    if (!next) return;
    setQuery('');
    setPicked(null);
  }

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn('fc-ai', className)}
          disabled={!settings.writable}
          aria-label={`${label}: ${shown ? [shown.name, shown.effort].filter(Boolean).join(', ') : 'choose a model'}`}
        >
          {shown && <ProviderIcon driver={shown.driver} />}
          <span className="truncate">{shown?.name ?? 'Choose a model'}</span>
          {shown?.effort && <span className="fc-ai__effort">{shown.effort}</span>}
          <ChevronDown aria-hidden className="fc-ai__open" strokeWidth={1.75} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        sideOffset={8}
        collisionPadding={12}
        aria-label={label}
        className="dark fc-pop fc-models"
        data-motion="control"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
        }}
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move between its columns */}
        <div className="fc-models__columns" onKeyDown={moveColumn}>
          <nav aria-label="Providers" className="fc-models__rail" onKeyDown={moveFocus}>
            <RailButton
              label="Favorites"
              pressed={!searching && tab === FAVORITES}
              onClick={() => {
                setQuery('');
                setPicked(FAVORITES);
              }}
            >
              <Star aria-hidden fill="currentColor" strokeWidth={0} />
            </RailButton>
            <hr />
            {entries?.map((candidate) => (
              <RailButton
                key={candidate.id}
                label={statusOf(candidate)}
                pressed={!searching && tab === candidate.id}
                disabled={!candidate.installed && candidate.id !== current.provider}
                onClick={() => {
                  setQuery('');
                  setPicked(candidate.id);
                }}
              >
                <ProviderIcon driver={candidate.driver} />
              </RailButton>
            ))}
            {manageHref && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Link
                    href={manageHref}
                    aria-label="More model settings"
                    onClick={() => changeOpen(false)}
                  >
                    <Plus aria-hidden strokeWidth={1.75} />
                  </Link>
                </TooltipTrigger>
                <TooltipContent side="left" sideOffset={6} className="z-70">
                  Add a provider or use another model for your CV
                </TooltipContent>
              </Tooltip>
            )}
          </nav>
          <Command
            key={`${tab}:${entries !== null}`}
            label="Models"
            shouldFilter={false}
            defaultValue={rows.some((row) => row.key === chosenKey) ? chosenKey : undefined}
            className="fc-models__list rounded-none!"
          >
            <CommandInput
              ref={input}
              autoFocus
              value={query}
              onValueChange={setQuery}
              placeholder="Search models…"
            />
            <CommandList aria-busy={loading} onWheel={(event) => event.stopPropagation()}>
              {entries && (
                <CommandEmpty>
                  {searching || tab !== FAVORITES
                    ? 'No models found.'
                    : 'No favorites yet. Star a model to keep it here.'}
                </CommandEmpty>
              )}
              {rows.map((row) => {
                const favorite = favorites.includes(row.key);
                const detail = [
                  row.custom && (searching || tab === FAVORITES) && row.providerLabel,
                  row.group,
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <CommandItem
                    key={row.key}
                    value={row.key}
                    data-checked={row.key === chosenKey}
                    onSelect={() => {
                      onChoose(pickModel(current, row));
                      requestAnimationFrame(() =>
                        effortColumn.current
                          ?.querySelector<HTMLElement>('[aria-pressed="true"]')
                          ?.focus(),
                      );
                    }}
                  >
                    <ProviderIcon driver={row.driver} />
                    <span className="truncate">
                      {row.name}
                      <span className="sr-only">, {row.providerLabel}</span>
                    </span>
                    {detail && <small className="truncate">{detail}</small>}
                    <button
                      type="button"
                      aria-label={
                        favorite
                          ? `Remove ${row.name} from favorites`
                          : `Add ${row.name} to favorites`
                      }
                      aria-pressed={favorite}
                      onClick={(event) => {
                        event.stopPropagation();
                        onToggleFavorite(row.key);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
                      }}
                    >
                      <Star aria-hidden />
                    </button>
                  </CommandItem>
                );
              })}
            </CommandList>
          </Command>
          <fieldset ref={effortColumn} className="fc-models__effort" onKeyDown={moveFocus}>
            <legend>Effort</legend>
            {efforts.length === 0 ? (
              <p>This model has no effort levels.</p>
            ) : (
              [undefined, ...efforts].map((effort) => (
                <button
                  key={effort ?? 'automatic'}
                  type="button"
                  aria-pressed={current.effort === effort}
                  onClick={() => {
                    const { effort: _, ...rest } = current;
                    onChoose(effort ? { ...rest, effort } : rest);
                  }}
                >
                  <span>{effort ? effortLabel(effort) : 'Automatic'}</span>
                  {effort && effort === chosen?.model.defaultEffort && <small>Default</small>}
                </button>
              ))
            )}
          </fieldset>
        </div>
        {note && (
          <p
            role={error ? 'alert' : 'status'}
            className="fc-models__note"
            data-error={error ? true : undefined}
          >
            {note}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
