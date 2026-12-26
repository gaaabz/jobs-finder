'use client';

import type { SourceName } from '@jobs-finder/database';
import { createContext, useContext } from 'react';
import type { ActionResult } from '@/lib/jobs/actions';
import type { SearchQueryPrefill } from '@/lib/search/queries';

export type SavedSearches = Partial<Record<SourceName, SearchQueryPrefill>>;

export interface FactoryControlsValue {
  threshold: number;
  onThreshold(value: number): void;
  scoringConcurrency: number;
  onScoringConcurrency(value: number): void;
  searches: SavedSearches;
  enabledSources: SourceName[];
  onSource(source: SourceName, on: boolean): Promise<ActionResult>;
}

const FactoryControlsContext = createContext<FactoryControlsValue | null>(null);

export const FactoryControlsProvider = FactoryControlsContext.Provider;

export function useFactoryControls(): FactoryControlsValue {
  const value = useContext(FactoryControlsContext);
  if (!value) throw new Error('Factory controls are only available over the factory.');
  return value;
}
