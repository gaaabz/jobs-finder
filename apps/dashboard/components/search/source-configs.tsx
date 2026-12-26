import type { SourceName } from '@jobs-finder/database';
import {
  type LocationOption,
  locationsForSource,
  RECENCY_OPTIONS,
  SOURCING_UNIT_OPTIONS,
} from '@/lib/search/options';

export type SearchField =
  | {
      kind: 'text';
      name: 'keywords' | 'terms';
      label: string;
      description?: string;
      placeholder?: string;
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
      options: readonly { key: string; label: string }[];
    };

export interface SourceSearchConfig {
  source: SourceName;
  description: string;
  fields: SearchField[];
  companiesEditor?: boolean;
}

export const SEARCH_CONFIGS: readonly SourceSearchConfig[] = [
  {
    source: 'LINKEDIN',
    description: 'Reads the public LinkedIn job pages, without your account.',
    fields: [
      {
        kind: 'text',
        name: 'keywords',
        label: 'Keywords',
        description: 'Role-level terms only. Stack preferences belong to your profile.',
        placeholder: 'Frontend developer',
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
        label: 'Posted',
        options: RECENCY_OPTIONS,
      },
    ],
  },
  {
    source: 'SOMEWHERE',
    description: 'Reads the public Somewhere job board.',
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
        options: SOURCING_UNIT_OPTIONS,
      },
    ],
  },
  {
    source: 'GETONBOARD',
    description: 'Reads the public Get on Board job board.',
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
        label: 'Posted',
        options: RECENCY_OPTIONS,
      },
    ],
  },
  {
    source: 'ATS',
    description: 'Reads the public Greenhouse, Lever and Ashby boards of the companies you choose.',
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
        label: 'Posted',
        options: RECENCY_OPTIONS,
      },
    ],
  },
  {
    source: 'HOWDY',
    description: 'Reads the Howdy careers site, which hires for US companies across LATAM.',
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
    description:
      'Reads the public Strider jobs page, which hires remote developers across LATAM for US companies.',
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
