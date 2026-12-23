import type { AtsProvider } from '@jobs-finder/database';

export const ATS_PROVIDERS: readonly { value: AtsProvider; label: string }[] = [
  { value: 'GREENHOUSE', label: 'Greenhouse' },
  { value: 'LEVER', label: 'Lever' },
  { value: 'ASHBY', label: 'Ashby' },
];

export interface AtsCompanyRow {
  id: string;
  provider: AtsProvider;
  slug: string;
  name: string;
  enabled: boolean;
  lastError: string | null;
}

export interface AtsSelectionRow {
  id: string;
  provider: AtsProvider;
  slug: string;
  name: string;
  selected: boolean;
}

export interface AtsCompanyInput {
  provider: AtsProvider;
  slug: string;
  name: string;
}
