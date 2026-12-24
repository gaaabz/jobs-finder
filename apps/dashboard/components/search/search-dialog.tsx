'use client';

import { CircleAlert } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useId, useState, useTransition } from 'react';
import { ChipList } from '@/components/profile/fields';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { readExcludedCompanies, saveSearch } from '@/lib/search/actions';
import {
  RECENCY_OPTIONS,
  recencyKeyFromSeconds,
  SOURCING_UNIT_OPTIONS,
} from '@/lib/search/options';
import type { SearchQueryPrefill } from '@/lib/search/queries';
import { cn } from '@/lib/utils';
import { AtsSelectionEditor } from './ats-selection-editor';
import { LocationCombobox } from './location-combobox';
import type { SourceSearchConfig } from './source-configs';

interface DialogMessage {
  tone: 'error' | 'info';
  text: string;
}

/**
 * One config-driven dialog for any registered source. What it renders comes entirely from
 * `config.fields` (source-configs.tsx); this component holds no source-specific branches.
 *
 * Client-side keyword validation is a courtesy — the server re-validates everything against
 * the same allowlist (`lib/search/actions.ts`), so nothing here needs to be trusted.
 */
export function SearchDialog({
  config,
  prefill,
  onOpenChange,
  onSaved,
  variant = 'default',
}: {
  config: SourceSearchConfig;
  prefill: SearchQueryPrefill | null;
  onOpenChange: (open: boolean) => void;
  onSaved?: (text: string) => void;
  variant?: 'default' | 'factory';
}) {
  const factory = variant === 'factory';
  const router = useRouter();
  const fieldId = useId();

  const keywordsField = config.fields.find((field) => field.kind === 'text');
  const locationField = config.fields.find((field) => field.kind === 'select');
  const recencyField = config.fields.find(
    (field) => field.kind === 'toggle' && field.name === 'recency',
  );
  const sourcingUnitField = config.fields.find(
    (field) => field.kind === 'toggle' && field.name === 'sourcingUnit',
  );

  const [keywords, setKeywords] = useState(prefill?.keywords ?? '');
  const [locationKey, setLocationKey] = useState(prefill?.locationKey ?? 'any');
  // A plain string, not RecencyKey: config.fields carries generic `readonly string[]`
  // toggle options (any registered source's, not just LinkedIn's recency buckets).
  const [recency, setRecency] = useState<string>(
    recencyKeyFromSeconds(prefill?.postedWithinSeconds ?? null),
  );
  const [sourcingUnit, setSourcingUnit] = useState<string>(prefill?.sourcingUnit ?? 'any');
  const [keywordsError, setKeywordsError] = useState<string | null>(null);
  const [message, setMessage] = useState<DialogMessage | null>(null);
  const [saving, startSaving] = useTransition();
  const [view, setView] = useState<'search' | 'companies'>('search');
  const [excluded, setExcluded] = useState<string[] | null>(null);
  const excludesCompanies = config.excludesCompanies === true;

  useEffect(() => {
    if (!excludesCompanies) return;
    let active = true;
    readExcludedCompanies()
      .then((companies) => {
        if (active) setExcluded(companies);
      })
      .catch(() => {
        if (active) setMessage({ tone: 'error', text: 'Could not load the excluded companies.' });
      });
    return () => {
      active = false;
    };
  }, [excludesCompanies]);

  function onKeywordsChange(value: string) {
    setKeywords(value);
    if (keywordsError !== null) setKeywordsError(null);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);

    if (keywordsField?.required === true && keywords.trim().length === 0) {
      setKeywordsError('Keywords are required.');
      return;
    }

    startSaving(async () => {
      const result = await saveSearch({
        source: config.source,
        keywords,
        locationKey,
        recency,
        sourcingUnit,
        ...(excluded === null ? {} : { excludedCompanies: excluded }),
      });

      if (!result.ok) {
        setMessage({ tone: 'error', text: result.message });
        return;
      }

      onSaved?.(`${config.title} saved. Press Run search when you're ready.`);
      onOpenChange(false);
      router.refresh();
    });
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          config.companiesEditor ? 'sm:max-w-lg' : 'sm:max-w-md',
          factory && 'dark fc-modal',
        )}
        data-motion={factory ? 'control' : undefined}
      >
        <DialogHeader>
          <DialogTitle>{config.title}</DialogTitle>
          <DialogDescription>{config.description}</DialogDescription>
        </DialogHeader>

        {config.companiesEditor === true && (
          <ToggleGroup
            aria-label="Section"
            type="single"
            value={view}
            onValueChange={(value) => {
              if (value === 'search' || value === 'companies') setView(value);
            }}
          >
            <ToggleGroupItem value="search" className="h-9 px-3.5 text-[14px]">
              Search
            </ToggleGroupItem>
            <ToggleGroupItem value="companies" className="h-9 px-3.5 text-[14px]">
              Companies
            </ToggleGroupItem>
          </ToggleGroup>
        )}

        {view === 'companies' ? (
          <AtsSelectionEditor />
        ) : (
          <form onSubmit={onSubmit}>
            <FieldGroup className="pb-6">
              {message !== null && (
                <p
                  className={`flex items-start gap-1.5 text-[15px] ${message.tone === 'error' ? 'text-destructive' : 'text-muted-foreground'}`}
                >
                  <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
                  {message.text}
                </p>
              )}

              {keywordsField !== undefined && (
                <Field data-invalid={keywordsError !== null}>
                  <FieldLabel className="text-[15px]" htmlFor={`${fieldId}-keywords`}>
                    {keywordsField.label}
                  </FieldLabel>
                  <Input
                    id={`${fieldId}-keywords`}
                    value={keywords}
                    onChange={(event) => onKeywordsChange(event.target.value)}
                    aria-invalid={keywordsError !== null}
                    disabled={saving}
                    className="h-10 text-[15px] md:text-[15px]"
                  />
                  {keywordsError !== null ? (
                    <FieldError>{keywordsError}</FieldError>
                  ) : keywordsField.description !== undefined ? (
                    <FieldDescription className="text-[13.5px]">
                      {keywordsField.description}
                    </FieldDescription>
                  ) : null}
                </Field>
              )}

              {locationField !== undefined && locationField.kind === 'select' && (
                <Field>
                  <FieldLabel className="text-[15px]" htmlFor={`${fieldId}-location`}>
                    {locationField.label}
                  </FieldLabel>
                  <LocationCombobox
                    id={`${fieldId}-location`}
                    options={locationField.options}
                    value={locationKey}
                    onValueChange={setLocationKey}
                    disabled={saving}
                    contentClassName={factory ? 'dark fc-menu fc-listbox' : undefined}
                  />
                </Field>
              )}

              {recencyField !== undefined && recencyField.kind === 'toggle' && (
                <Field>
                  <FieldLabel className="text-[15px]" id={`${fieldId}-recency`}>
                    {recencyField.label}
                  </FieldLabel>
                  <ToggleGroup
                    aria-labelledby={`${fieldId}-recency`}
                    type="single"
                    value={recency}
                    onValueChange={(value) => {
                      if (value.length > 0) setRecency(value);
                    }}
                    disabled={saving}
                  >
                    {recencyField.options.map((optionKey) => (
                      <ToggleGroupItem
                        key={optionKey}
                        value={optionKey}
                        className="h-9 px-3.5 text-[14px]"
                      >
                        {recencyLabel(optionKey)}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </Field>
              )}

              {sourcingUnitField !== undefined && sourcingUnitField.kind === 'toggle' && (
                <Field>
                  <FieldLabel className="text-[15px]" id={`${fieldId}-sourcingUnit`}>
                    {sourcingUnitField.label}
                  </FieldLabel>
                  <ToggleGroup
                    aria-labelledby={`${fieldId}-sourcingUnit`}
                    type="single"
                    value={sourcingUnit}
                    onValueChange={(value) => {
                      if (value.length > 0) setSourcingUnit(value);
                    }}
                    disabled={saving}
                  >
                    {sourcingUnitField.options.map((optionKey) => (
                      <ToggleGroupItem
                        key={optionKey}
                        value={optionKey}
                        className="h-9 px-3.5 text-[14px]"
                      >
                        {sourcingUnitLabel(optionKey)}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                  {sourcingUnitField.description !== undefined && (
                    <FieldDescription className="text-[13.5px]">
                      {sourcingUnitField.description}
                    </FieldDescription>
                  )}
                </Field>
              )}

              {excluded !== null && (
                <Field>
                  <FieldLabel className="text-[15px]">Excluded companies</FieldLabel>
                  <ChipList
                    label="Add an excluded company"
                    placeholder="Add a company…"
                    value={excluded}
                    onChange={setExcluded}
                  />
                  <FieldDescription className="text-[13.5px]">
                    Their jobs are discarded and never saved, whichever source they come from.
                  </FieldDescription>
                </Field>
              )}
            </FieldGroup>

            <DialogFooter>
              <Button type="submit" disabled={saving}>
                {saving && <Spinner data-icon="inline-start" />}
                {saving ? 'Saving…' : 'Save'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function recencyLabel(key: string): string {
  return RECENCY_OPTIONS.find((option) => option.key === key)?.label ?? key;
}

function sourcingUnitLabel(key: string): string {
  return SOURCING_UNIT_OPTIONS.find((option) => option.key === key)?.label ?? key;
}
