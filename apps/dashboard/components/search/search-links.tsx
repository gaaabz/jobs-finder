import Link from 'next/link';
import { formatSource } from '@/lib/format';
import { AUTOMATIC, searchSettingsHref } from '@/lib/search/links';
import { SEARCH_CONFIGS } from './source-configs';

export function SearchLinks() {
  return (
    <nav aria-label="Search settings" className="flex flex-wrap gap-1.5">
      {SEARCH_CONFIGS.map(({ source }) => (
        <Link key={source} href={searchSettingsHref(source)} className="fc-chip">
          {formatSource(source)}
        </Link>
      ))}
      <Link href={searchSettingsHref(AUTOMATIC)} className="fc-chip">
        Automatic searches
      </Link>
    </nav>
  );
}
