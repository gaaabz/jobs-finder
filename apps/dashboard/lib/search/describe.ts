import type { SourceName } from '@jobs-finder/database';
import { findLocation, RECENCY_OPTIONS, SOURCING_UNIT_OPTIONS } from './options';
import type { SearchQueryPrefill } from './queries';

export function describeSearch(source: SourceName, saved: SearchQueryPrefill): string {
  const { keywords, locationKey, postedWithinSeconds, sourcingUnit } = saved;
  const location = locationKey === 'any' ? null : findLocation(source, locationKey)?.label;
  const posted =
    postedWithinSeconds !== null &&
    RECENCY_OPTIONS.find((option) => option.seconds === postedWithinSeconds)?.label;
  const unit =
    sourcingUnit !== 'any' &&
    `Sourcing unit: ${SOURCING_UNIT_OPTIONS.find(({ key }) => key === sourcingUnit)?.label.toLowerCase()}`;
  return [keywords || 'Every job', location, posted, unit].filter(Boolean).join(' · ');
}
