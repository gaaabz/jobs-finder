'use client';

import type { SourceName } from '@jobs-finder/database';
import Link from 'next/link';
import { useEffect, useState, useTransition } from 'react';
import { useFactoryControls } from '@/components/factory/factory-context';
import { ChipList } from '@/components/profile/fields';
import { updateProfile } from '@/lib/profile/actions';
import type { AutomaticSearchesView } from '@/lib/search/queries';
import { AutomaticSearches } from './automatic-searches';
import { SourceCard } from './source-card';
import { SEARCH_CONFIGS } from './source-configs';

interface ProfileExclusions {
  id: string;
  excludedCompanies: string[];
}

function ExcludedCompanies({ profile }: { profile: ProfileExclusions }) {
  const [companies, setCompanies] = useState(profile.excludedCompanies);
  const [error, setError] = useState('');
  const [, startSaving] = useTransition();
  return (
    <>
      <ChipList
        label="Add an excluded company"
        placeholder="Add a company…"
        value={companies}
        onChange={(next) => {
          setCompanies(next);
          setError('');
          startSaving(async () => {
            const result = await updateProfile(profile.id, { excludedCompanies: next }).catch(
              () => null,
            );
            if (result?.ok) return;
            setCompanies(companies);
            setError(result?.message ?? 'Could not save the companies. Try again.');
          });
        }}
      />
      <p role="alert" className="text-sm text-destructive empty:hidden">
        {error}
      </p>
    </>
  );
}

export function SearchSettings({
  target,
  automatic,
  profile,
}: {
  target: string | null;
  automatic: AutomaticSearchesView;
  profile: ProfileExclusions | null;
}) {
  const { enabledSources, searches, onSource } = useFactoryControls();
  const [open, setOpen] = useState<SourceName | null>(
    SEARCH_CONFIGS.find((config) => config.source === target)?.source ??
      (target === null && !searches.LINKEDIN ? 'LINKEDIN' : null),
  );

  useEffect(() => {
    if (target) document.getElementById(`search-${target}`)?.scrollIntoView();
  }, [target]);

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="search-sources" className="flex flex-col gap-3">
        <h3 id="search-sources" className="fc-section">
          Where to search
        </h3>
        <ul className="flex flex-col gap-2">
          {SEARCH_CONFIGS.map((config) => {
            const { source } = config;
            const on = enabledSources.includes(source);
            return (
              <SourceCard
                key={source}
                config={config}
                saved={searches[source]}
                on={on}
                last={on && enabledSources.length === 1}
                open={open === source}
                onOpen={(next) => setOpen(next ? source : null)}
                onToggle={onSource}
              />
            );
          })}
        </ul>
      </section>
      <section aria-labelledby="search-excluded" className="flex flex-col gap-3">
        <h3 id="search-excluded" className="fc-section">
          Excluded companies
        </h3>
        <p className="text-sm text-muted-foreground">
          Their jobs are discarded and never saved, whichever source they come from.
        </p>
        {profile ? (
          <ExcludedCompanies profile={profile} />
        ) : (
          <p className="text-sm">
            They are part of your profile.{' '}
            <Link href="/welcome" className="fc-notice__link">
              Add your CV first
            </Link>
          </p>
        )}
      </section>
      <section
        id="search-automatic"
        aria-labelledby="search-automatic-title"
        className="flex flex-col gap-3"
      >
        <h3 id="search-automatic-title" className="fc-section">
          Automatic searches
        </h3>
        <AutomaticSearches
          {...automatic}
          ready={enabledSources.filter((source) => searches[source])}
        />
      </section>
    </div>
  );
}
