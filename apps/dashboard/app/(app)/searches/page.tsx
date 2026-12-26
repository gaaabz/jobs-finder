import { FactoryPanel } from '@/components/factory/factory-panel';
import { SearchSettings } from '@/components/search/search-settings';
import { getActiveProfile } from '@/lib/profile/queries';
import { readAutomaticSearches } from '@/lib/search/queries';

export const metadata = { title: 'Search settings · Jobs Finder' };

export default async function SearchesPage({
  searchParams,
}: {
  searchParams: Promise<{ open?: string | string[] }>;
}) {
  const [{ open }, automatic, active] = await Promise.all([
    searchParams,
    readAutomaticSearches(),
    getActiveProfile(),
  ]);
  return (
    <FactoryPanel
      title="Search settings"
      description="Where to search, what to look for and when. Changes apply to the next search."
    >
      <SearchSettings
        key={String(open)}
        target={typeof open === 'string' ? open : null}
        automatic={automatic}
        profile={active && { id: active.id, excludedCompanies: active.profile.excludedCompanies }}
      />
    </FactoryPanel>
  );
}
