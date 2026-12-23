'use client';

import { createContext, useContext } from 'react';

export interface FactoryControlsValue {
  threshold: number;
  onThreshold(value: number): void;
  scoringConcurrency: number;
  onScoringConcurrency(value: number): void;
}

const FactoryControlsContext = createContext<FactoryControlsValue | null>(null);

export const FactoryControlsProvider = FactoryControlsContext.Provider;

export function useFactoryControls(): FactoryControlsValue {
  const value = useContext(FactoryControlsContext);
  if (!value) throw new Error('Factory controls are only available over the factory.');
  return value;
}
