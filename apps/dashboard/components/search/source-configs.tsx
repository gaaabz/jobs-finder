import type { SourceName } from '@jobs-finder/database';
import {
  type LocationOption,
  locationsForSource,
  RECENCY_OPTIONS,
  SOURCING_UNIT_OPTIONS,
} from '@/lib/search/options';

/**
 * What one dialog field renders, and how it validates — the same shape
 * `saveSearch` (lib/search/actions.ts) checks server-side, so the dialog can never
 * offer a choice the server would reject. `label`/`description` are presentational only;
 * `lib/search/options.ts` owns the actual curated values and validation rules.
 */
export type SearchField =
  | {
      kind: 'text';
      name: 'keywords' | 'terms';
      label: string;
      description?: string;
      required: boolean;
    }
  | {
      kind: 'select';
      name: 'location';
      label: string;
      description?: string;
      options: readonly LocationOption[];
    }
  | {
      kind: 'toggle';
      name: 'recency' | 'sourcingUnit';
      label: string;
      description?: string;
      options: readonly string[];
    };

export interface SourceSearchConfig {
  source: SourceName;
  /** Used verbatim as both the menu item label and the DialogTitle. */
  title: string;
  description: string;
  fields: SearchField[];
  /** Adds the ATS companies editor next to the search form. */
  companiesEditor?: boolean;
  excludesCompanies?: boolean;
}

const RECENCY_FIELD_OPTIONS = RECENCY_OPTIONS.map((option) => option.key);
const SOURCING_UNIT_FIELD_OPTIONS = SOURCING_UNIT_OPTIONS.map((option) => option.key);

/**
 * One entry per registered search source — the menu renders exactly these, in order.
 *
 * See lib/search/options.ts REGISTERED_SEARCH_SOURCES, which `saveSearch` enforces
 * server-side regardless of what this array contains — a config here without an entry
 * there would render a dialog whose save always fails.
 */
export const SEARCH_CONFIGS: readonly SourceSearchConfig[] = [
  {
    source: 'LINKEDIN',
    title: 'LinkedIn search',
    description: 'Configure the LinkedIn search. It runs the next time you press Run search.',
    excludesCompanies: true,
    fields: [
      {
        kind: 'text',
        name: 'keywords',
        label: 'Keywords',
        description: 'Role-level terms only. Stack preferences belong to your profile.',
        required: true,
      },
      {
        kind: 'select',
        name: 'location',
        label: 'Location',
        options: locationsForSource('LINKEDIN'),
      },
      {
        kind: 'toggle',
        name: 'recency',
        label: 'Recency',
        options: RECENCY_FIELD_OPTIONS,
      },
    ],
  },
  {
    source: 'SOMEWHERE',
    title: 'Somewhere search',
    description: 'Configure the Somewhere search. It runs the next time you press Run search.',
    fields: [
      {
        kind: 'text',
        name: 'terms',
        label: 'Search terms',
        description: 'Leave empty to browse everything — capped at 300 postings per search.',
        required: false,
      },
      {
        kind: 'select',
        name: 'location',
        label: 'Countries',
        options: locationsForSource('SOMEWHERE'),
      },
      {
        kind: 'toggle',
        name: 'sourcingUnit',
        label: 'Sourcing-unit jobs',
        description: 'Any includes both. Only or Exclude narrows to one group.',
        options: SOURCING_UNIT_FIELD_OPTIONS,
      },
    ],
  },
  {
    source: 'GETONBOARD',
    title: 'Get on Board search',
    description: 'Configure the Get on Board search. It runs the next time you press Run search.',
    fields: [
      {
        kind: 'text',
        name: 'terms',
        label: 'Search terms',
        description: 'Leave empty to browse everything — capped at 300 postings per search.',
        required: false,
      },
      {
        kind: 'select',
        name: 'location',
        label: 'Location',
        options: locationsForSource('GETONBOARD'),
      },
      {
        kind: 'toggle',
        name: 'recency',
        label: 'Recency',
        options: RECENCY_FIELD_OPTIONS,
      },
    ],
  },
  {
    source: 'ATS',
    title: 'ATS boards search',
    description:
      'Reads the public Greenhouse, Lever and Ashby boards of your companies. It runs the next time you press Run search.',
    companiesEditor: true,
    fields: [
      {
        kind: 'text',
        name: 'keywords',
        label: 'Keywords',
        description:
          'Optional, comma-separated. Whole words matched against the job title; empty keeps every posting.',
        required: false,
      },
      {
        kind: 'select',
        name: 'location',
        label: 'Location',
        options: locationsForSource('ATS'),
      },
      {
        kind: 'toggle',
        name: 'recency',
        label: 'Recency',
        options: RECENCY_FIELD_OPTIONS,
      },
    ],
  },
  {
    source: 'HOWDY',
    title: 'Howdy search',
    description:
      'Reads the Howdy careers site, which hires for US companies across LATAM. It runs the next time you press Run search.',
    fields: [
      {
        kind: 'text',
        name: 'keywords',
        label: 'Keywords',
        description:
          'Optional, comma-separated. Whole words matched against the job title; empty keeps every posting.',
        required: false,
      },
    ],
  },
  {
    source: 'STRIDER',
    title: 'Strider search',
    description:
      'Reads the public Strider jobs page, which hires remote developers across LATAM for US companies. It runs the next time you press Run search.',
    fields: [
      {
        kind: 'text',
        name: 'keywords',
        label: 'Keywords',
        description:
          'Optional, comma-separated. Whole words matched against the job title; empty keeps every posting.',
        required: false,
      },
    ],
  },
];
