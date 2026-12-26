'use client';

import type { AtsProvider } from '@jobs-finder/database';
import { CircleAlert, Trash2 } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState, useTransition } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import {
  addAtsCompany,
  listAtsCompanies,
  removeAtsCompany,
  setAtsCompanyEnabled,
} from '@/lib/ats/actions';
import { ATS_PROVIDERS, type AtsCompanyRow } from '@/lib/ats/types';

const providerLabel = (provider: AtsProvider): string =>
  ATS_PROVIDERS.find((entry) => entry.value === provider)?.label ?? provider;

export function AtsCatalogEditor() {
  const fieldId = useId();
  const [companies, setCompanies] = useState<AtsCompanyRow[] | null>(null);
  const [provider, setProvider] = useState<AtsProvider>('GREENHOUSE');
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, startBusy] = useTransition();

  useEffect(() => {
    let active = true;
    listAtsCompanies()
      .then((rows) => {
        if (active) setCompanies(rows);
      })
      .catch(() => {
        if (active) setError('Could not load the companies.');
      });
    return () => {
      active = false;
    };
  }, []);

  function onAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    startBusy(async () => {
      const result = await addAtsCompany({ provider, slug, name });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setCompanies((current) =>
        [...(current ?? []), result.company].sort((a, b) => a.name.localeCompare(b.name)),
      );
      setSlug('');
      setName('');
    });
  }

  function onToggle(company: AtsCompanyRow) {
    setError(null);
    startBusy(async () => {
      const result = await setAtsCompanyEnabled(company.id, !company.enabled);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setCompanies((current) =>
        (current ?? []).map((row) =>
          row.id === company.id ? { ...row, enabled: !company.enabled } : row,
        ),
      );
    });
  }

  function onRemove(company: AtsCompanyRow) {
    setError(null);
    startBusy(async () => {
      const result = await removeAtsCompany(company.id);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setCompanies((current) => (current ?? []).filter((row) => row.id !== company.id));
    });
  }

  return (
    <div className="flex flex-col gap-4">
      {error !== null && (
        <p className="flex items-start gap-1.5 text-[15px] text-destructive">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
          {error}
        </p>
      )}

      <ul className="flex max-h-64 flex-col divide-y overflow-y-auto rounded-lg border">
        {companies === null && (
          <li className="flex items-center gap-2 px-3 py-3 text-[14px] text-muted-foreground">
            <Spinner /> Loading…
          </li>
        )}
        {companies?.length === 0 && (
          <li className="px-3 py-3 text-[14px] text-muted-foreground">
            No companies yet. This source finds nothing until you add one below.
          </li>
        )}
        {companies?.map((company) => (
          <li key={company.id} className="flex items-center gap-2 px-3 py-2">
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="flex items-center gap-2">
                <span
                  className={`truncate text-[14.5px] ${company.enabled ? '' : 'text-muted-foreground'}`}
                >
                  {company.name}
                </span>
                <Badge variant="outline">{providerLabel(company.provider)}</Badge>
              </span>
              <span className="truncate text-[13px] text-muted-foreground">{company.slug}</span>
              {company.lastError !== null && (
                <span className="truncate text-[13px] text-destructive">
                  Last run: {company.lastError}
                </span>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={`Search ${company.name}`}
              aria-pressed={company.enabled}
              disabled={busy}
              onClick={() => onToggle(company)}
            >
              {company.enabled ? 'On' : 'Off'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove ${company.name}`}
              disabled={busy}
              onClick={() => onRemove(company)}
            >
              <Trash2 strokeWidth={1.75} />
            </Button>
          </li>
        ))}
      </ul>

      <form onSubmit={onAdd} className="flex flex-col gap-2">
        <div className="flex gap-2">
          <Select value={provider} onValueChange={(value) => setProvider(value as AtsProvider)}>
            <SelectTrigger aria-label="Provider" className="h-10 w-36 text-[15px]" disabled={busy}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ATS_PROVIDERS.map((entry) => (
                <SelectItem key={entry.value} value={entry.value}>
                  {entry.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            id={`${fieldId}-slug`}
            aria-label="Board slug"
            placeholder="Board slug (e.g. gitlab)"
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            disabled={busy}
            className="h-10 text-[15px] md:text-[15px]"
          />
        </div>
        <div className="flex gap-2">
          <Input
            aria-label="Company name"
            placeholder="Company name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={busy}
            className="h-10 text-[15px] md:text-[15px]"
          />
          <Button type="submit" disabled={busy || slug.trim() === '' || name.trim() === ''}>
            {busy && <Spinner data-icon="inline-start" />}
            Add
          </Button>
        </div>
        <p className="text-[13.5px] text-muted-foreground">
          The slug is the board name in its public URL. It is checked against the provider before it
          is saved.
        </p>
      </form>
    </div>
  );
}
