export const DATA_PARTS = [
  'good',
  'rejected',
  'applied',
  'waiting',
  'searches',
  'cvs',
  'answers',
] as const;

export const STOPS_AUTO_APPLY: readonly DataPart[] = ['good', 'rejected', 'applied'];

export type DataPart = (typeof DATA_PARTS)[number];
export type DataSelection = 'everything' | DataPart[];
export type DataResetResult = 'deleted' | 'sending' | 'error';

export function parseDataSelection(value: unknown): DataSelection | null {
  if (value === 'everything') return value;
  if (!Array.isArray(value) || value.length === 0) return null;
  return value.every((part) => DATA_PARTS.includes(part)) ? [...new Set<DataPart>(value)] : null;
}
