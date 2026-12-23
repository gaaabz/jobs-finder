'use client';

import type { AtsProvider } from '@jobs-finder/database';
import { CircleAlert } from 'lucide-react';
import { useEffect, useState, useTransition } from 'react';
import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';
import { listAtsSelection, setAtsCompanySelected } from '@/lib/ats/actions';
import { ATS_PROVIDERS, type AtsSelectionRow } from '@/lib/ats/types';

const providerLabel = (provider: AtsProvider): string =>
  ATS_PROVIDERS.find((entry) => entry.value === provider)?.label ?? provider;

/** The catalog companies your ATS searches read; every change saves at once and only affects you. */
export function AtsSelectionEditor() {
  const [companies, setCompanies] = useState<AtsSelectionRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, startBusy] = useTransition();

  useEffect(() => {
    let active = true;
    listAtsSelection()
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

  function onToggle(company: AtsSelectionRow) {
    setError(null);
    startBusy(async () => {
      const result = await setAtsCompanySelected(company.id, !company.selected);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setCompanies((current) =>
        (current ?? []).map((row) =>
          row.id === company.id ? { ...row, selected: !company.selected } : row,
        ),
      );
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
            The administrator has not enabled any company yet.
          </li>
        )}
        {companies?.map((company) => (
          <li key={company.id}>
            <label className="flex cursor-pointer items-center gap-3 px-3 py-2">
              <input
                type="checkbox"
                checked={company.selected}
                disabled={busy}
                onChange={() => onToggle(company)}
                className="size-4 accent-primary"
              />
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <span
                  className={`truncate text-[14.5px] ${company.selected ? '' : 'text-muted-foreground'}`}
                >
                  {company.name}
                </span>
                <Badge variant="outline">{providerLabel(company.provider)}</Badge>
              </span>
            </label>
          </li>
        ))}
      </ul>

      <p className="text-[13.5px] text-muted-foreground">
        Unchecked companies are skipped in your ATS searches. New companies start checked.
      </p>
    </div>
  );
}
