'use client';

import type { SourceName } from '@jobs-finder/database';
import { ChevronDown } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState, useTransition } from 'react';
import { AtsCatalogEditor } from '@/components/settings/ats-catalog-editor';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { formatSource } from '@/lib/format';
import type { ActionResult } from '@/lib/jobs/actions';
import { saveSearch } from '@/lib/search/actions';
import { describeSearch } from '@/lib/search/describe';
import { recencyKeyFromSeconds } from '@/lib/search/options';
import type { SearchQueryPrefill } from '@/lib/search/queries';
import { LocationCombobox } from './location-combobox';
import type { SourceSearchConfig } from './source-configs';

function formOf(saved: SearchQueryPrefill | undefined) {
  return {
    keywords: saved?.keywords ?? '',
    locationKey: saved?.locationKey ?? 'any',
    recency: recencyKeyFromSeconds(saved?.postedWithinSeconds ?? null) as string,
    sourcingUnit: (saved?.sourcingUnit ?? 'any') as string,
  };
}

export function SourceCard({
  config,
  saved,
  on,
  last,
  open,
  onOpen,
  onToggle,
}: {
  config: SourceSearchConfig;
  saved: SearchQueryPrefill | undefined;
  on: boolean;
  last: boolean;
  open: boolean;
  onOpen(open: boolean): void;
  onToggle(source: SourceName, on: boolean): Promise<ActionResult>;
}) {
  const { source } = config;
  const name = formatSource(source);
  const id = useId();
  const router = useRouter();
  const [draft, setDraft] = useState<ReturnType<typeof formOf> | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [saving, startSaving] = useTransition();

  const form = draft ?? formOf(saved);
  const canSave = draft !== null || !saved;
  const status = draft ? 'Not saved' : !on ? 'Off' : saved ? '' : 'On, but nothing to search yet';

  const edit = (patch: Partial<typeof form>) => {
    setDraft({ ...form, ...patch });
    setDone(false);
    setError('');
  };

  const toggle = (next: boolean) => {
    setError('');
    if (next && !saved) onOpen(true);
    startSaving(async () => {
      const result = await onToggle(source, next);
      if (!result.ok) setError(result.message);
    });
  };

  const save = () => {
    setError('');
    startSaving(async () => {
      const result = await saveSearch({ source, ...form }).catch(() => null);
      const enabled = result?.ok && !on ? await onToggle(source, true) : result;
      if (!enabled?.ok) {
        setError(enabled?.message ?? 'Could not save the search. Try again.');
        return;
      }
      startSaving(() => {
        setDraft(null);
        setDone(true);
        router.refresh();
      });
    });
  };

  return (
    <li
      id={`search-${source}`}
      className="fc-fold"
      data-off={!on || undefined}
      data-unsaved={draft !== null}
    >
      <div className="fc-fold__head">
        <input
          type="checkbox"
          aria-label={`Search ${name}`}
          title={last ? 'At least one source stays on' : undefined}
          className="size-4 shrink-0 accent-primary"
          checked={on}
          disabled={last}
          onChange={({ target }) => toggle(target.checked)}
        />
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => onOpen(!open)}>
          <span>
            <b>{name}</b>
            <small>{saved ? describeSearch(source, saved) : config.description}</small>
          </span>
          <small data-warn={draft !== null || (on && !saved) || undefined}>{status}</small>
          <ChevronDown aria-hidden strokeWidth={1.75} />
        </button>
      </div>
      {open && (
        <div id={id} className="fc-fold__body">
          {saved && <p className="text-sm text-muted-foreground">{config.description}</p>}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <FieldGroup>
              {config.fields.map((field) => {
                const fieldId = `${id}-${field.name}`;
                if (field.kind === 'text')
                  return (
                    <Field key={field.name}>
                      <FieldLabel htmlFor={fieldId}>{field.label}</FieldLabel>
                      <Input
                        id={fieldId}
                        value={form.keywords}
                        required={field.required}
                        placeholder={field.placeholder}
                        onChange={({ target }) => edit({ keywords: target.value })}
                      />
                      {field.description && (
                        <FieldDescription>{field.description}</FieldDescription>
                      )}
                    </Field>
                  );
                if (field.kind === 'select')
                  return (
                    <Field key={field.name}>
                      <FieldLabel htmlFor={fieldId}>{field.label}</FieldLabel>
                      <LocationCombobox
                        id={fieldId}
                        options={field.options}
                        value={form.locationKey}
                        onValueChange={(locationKey) => edit({ locationKey })}
                        contentClassName="dark fc-menu fc-listbox"
                      />
                    </Field>
                  );
                return (
                  <Field key={field.name}>
                    <FieldLabel id={fieldId}>{field.label}</FieldLabel>
                    <ToggleGroup
                      aria-labelledby={fieldId}
                      type="single"
                      value={form[field.name]}
                      onValueChange={(value) => value && edit({ [field.name]: value })}
                    >
                      {field.options.map((option) => (
                        <ToggleGroupItem key={option.key} value={option.key} className="h-9 px-3">
                          {option.label}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                    {field.description && <FieldDescription>{field.description}</FieldDescription>}
                  </Field>
                );
              })}
            </FieldGroup>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={saving || !canSave}>
                {canSave && !on ? 'Save and turn on' : 'Save'}
              </Button>
              <span role="status" className="text-sm text-muted-foreground">
                {done && 'Saved. The next search uses it.'}
              </span>
            </div>
          </form>
          {config.companiesEditor && (
            <section aria-labelledby={`${id}-companies`}>
              <h4 id={`${id}-companies`} className="mb-1 text-sm font-medium">
                Companies
              </h4>
              <p className="mb-3 text-sm text-muted-foreground">
                Only the companies that are on are searched. These changes save at once.
              </p>
              <AtsCatalogEditor />
            </section>
          )}
        </div>
      )}
      <p role="alert" className="px-3.5 pb-3 text-sm text-destructive empty:hidden">
        {error}
      </p>
    </li>
  );
}
