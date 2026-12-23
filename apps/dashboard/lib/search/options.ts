import type { Prisma, SourceName } from '@jobs-finder/database';
import { COUNTRIES } from './countries';

/**
 * Curated per-source search domain: which sources have a registered dialog, their valid
 * locations, the shared recency buckets, and whether keywords are required.
 *
 * This is the allowlist `saveSearch` (./actions.ts) checks server-side before
 * touching the database, and the same data `components/search/source-configs.tsx`
 * (Phase 4) reads to build the `SourceSearchConfig` the dialog renders — one place so the
 * two layers cannot drift. It never trusts client-submitted location ids: `jobs.md`
 * documents an invented geoId silently returning another region, so every id here is
 * verified.
 */

/**
 * `key` is the stable identity the dialog submits and the server validates. `geoId` and
 * `locationLabel` are what gets persisted: a country has no geoId, so the harness filters
 * it by the English name in `location`.
 */
export interface LocationOption {
  key: string;
  geoId: string | null;
  locationLabel: string | null;
  label: string;
}

const ANY_KEY = 'any';
const ANY_OPTION: LocationOption = { key: ANY_KEY, geoId: null, locationLabel: null, label: 'Any' };

/**
 * Sources with a registered search dialog. `somewhere-source` (PR #8) registered
 * `SomewhereSource` in `apps/harness/src/sources/registry.ts`, so a Somewhere query now
 * reaches a real harness implementation instead of failing loud.
 */
export const REGISTERED_SEARCH_SOURCES: readonly SourceName[] = [
  'LINKEDIN',
  'SOMEWHERE',
  'GETONBOARD',
  'ATS',
  'HOWDY',
  'STRIDER',
];

export function isRegisteredSearchSource(source: SourceName): boolean {
  return REGISTERED_SEARCH_SOURCES.includes(source);
}

/** Verified against linkedin.com/jobs/search titles — an invented geoId returns another region. */
const LINKEDIN_LOCATIONS: readonly LocationOption[] = [
  ANY_OPTION,
  ...[
    { geoId: '91000011', name: 'Latin America' },
    { geoId: '103644278', name: 'United States' },
    { geoId: '91000000', name: 'European Union' },
  ].map(({ geoId, name }) => ({
    key: `geo:${geoId}`,
    geoId,
    locationLabel: name,
    label: name,
  })),
  ...COUNTRIES.map((country) => ({
    key: `country:${country.code}`,
    geoId: null,
    locationLabel: country.name,
    label: country.name,
  })),
];

/**
 * Somewhere's four verified country buckets. These strings are sent verbatim as
 * `countries: [geoId]` (`apps/harness/src/sources/somewhere/index.ts` `buildUrl`) and match
 * the exact bucket values the provider itself returns on `country` — inventing one would silently
 * scope to a country bucket the provider does not recognize.
 */
const SOMEWHERE_LOCATIONS: readonly LocationOption[] = [
  ANY_OPTION,
  ...['LATAM', 'Philippines', 'South Africa', 'India'].map((bucket) => ({
    key: bucket,
    geoId: bucket,
    locationLabel: bucket,
    label: bucket,
  })),
];

const GETONBOARD_REMOTE_KEY = 'remote';
const GETONBOARD_COUNTRY_CODES = [
  'AR',
  'BO',
  'BR',
  'CL',
  'CO',
  'CR',
  'DO',
  'EC',
  'GT',
  'HN',
  'MX',
  'NI',
  'PA',
  'PE',
  'PY',
  'SV',
  'UY',
  'VE',
] as const;

/** `geoId` is sent as `remote=true` or `country_code=<geoId>` (`getonboard/index.ts` `buildUrl`). */
const GETONBOARD_LOCATIONS: readonly LocationOption[] = (() => {
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  return [
    ANY_OPTION,
    {
      key: GETONBOARD_REMOTE_KEY,
      geoId: GETONBOARD_REMOTE_KEY,
      locationLabel: 'Fully remote',
      label: 'Fully remote',
    },
    ...GETONBOARD_COUNTRY_CODES.map((code) => {
      const name = names.of(code) ?? code;
      return { key: code, geoId: code, locationLabel: name, label: name };
    }),
  ];
})();

const ATS_REMOTE_LATAM_KEY = 'remote-latam';

/** `geoId` is the location scope the ATS source reads (`ats/eligibility.ts` REMOTE_LATAM_SCOPE). */
const ATS_LOCATIONS: readonly LocationOption[] = [
  ANY_OPTION,
  {
    key: ATS_REMOTE_LATAM_KEY,
    geoId: ATS_REMOTE_LATAM_KEY,
    locationLabel: 'Remote · LATAM-friendly',
    label: 'Remote · LATAM-friendly',
  },
];

function locationsFor(source: SourceName): readonly LocationOption[] {
  if (source === 'LINKEDIN') return LINKEDIN_LOCATIONS;
  if (source === 'SOMEWHERE') return SOMEWHERE_LOCATIONS;
  if (source === 'GETONBOARD') return GETONBOARD_LOCATIONS;
  if (source === 'ATS') return ATS_LOCATIONS;
  if (source === 'HOWDY' || source === 'STRIDER') return [ANY_OPTION];
  return [];
}

export function locationsForSource(source: SourceName): readonly LocationOption[] {
  return locationsFor(source);
}

/** `null` means the key is not one of the source's options — an invalid submission. */
export function findLocation(source: SourceName, key: string): LocationOption | null {
  return locationsFor(source).find((option) => option.key === key) ?? null;
}

/** Inverse lookup for prefill: what was persisted back to the select's option key. */
export function locationKeyFromStored(
  source: SourceName,
  geoId: string | null,
  locationLabel: string | null,
): string {
  const options = locationsFor(source);
  if (geoId !== null) return options.find((option) => option.geoId === geoId)?.key ?? ANY_KEY;
  if (locationLabel === null) return ANY_KEY;
  return (
    options.find((option) => option.geoId === null && option.locationLabel === locationLabel)
      ?.key ?? ANY_KEY
  );
}

/**
 * Recency is the one field LinkedIn and Somewhere already share (D6/LinkedIn table):
 * Any time / 24h / 7d / 30d, stored as `SearchQuery.postedWithinSeconds`.
 */
export const RECENCY_OPTIONS = [
  { key: 'any', label: 'Any time', seconds: null },
  { key: '24h', label: 'Last 24h', seconds: 86_400 },
  { key: '7d', label: 'Last 7 days', seconds: 604_800 },
  { key: '30d', label: 'Last 30 days', seconds: 2_592_000 },
] as const satisfies readonly { key: string; label: string; seconds: number | null }[];

export type RecencyKey = (typeof RECENCY_OPTIONS)[number]['key'];

/** `undefined` means the key is not one of RECENCY_OPTIONS — an invalid submission. */
export function recencyToSeconds(key: string): number | null | undefined {
  return RECENCY_OPTIONS.find((option) => option.key === key)?.seconds;
}

/** Inverse lookup for prefill: the stored seconds back to the toggle's selected key. */
export function recencyKeyFromSeconds(seconds: number | null): RecencyKey {
  return RECENCY_OPTIONS.find((option) => option.seconds === seconds)?.key ?? 'any';
}

/**
 * Whether the source's primary text field may be saved empty.
 *
 * LinkedIn requires non-empty keywords (role-broad terms sent raw to the guest endpoint).
 * Somewhere's "terms" are optional — empty means unfiltered (`query.keywords || ''` in
 * `apps/harness/src/sources/somewhere/index.ts` `buildUrl`), per D6.
 */
export function isKeywordsRequired(source: SourceName): boolean {
  return source === 'LINKEDIN';
}

/**
 * Somewhere's fourth control: whether a search should include, isolate, or drop
 * outsourcing-unit postings. Stored as `extraParams.isSourcingUnit` — omitted means "Any"
 * and is the default, since one applied-to job was itself a sourcing-unit posting, so excluding by default
 * would be the wrong call.
 */
export const SOURCING_UNIT_OPTIONS = [
  { key: 'any', label: 'Any' },
  { key: 'only', label: 'Only' },
  { key: 'exclude', label: 'Exclude' },
] as const satisfies readonly { key: string; label: string }[];

export type SourcingUnitKey = (typeof SOURCING_UNIT_OPTIONS)[number]['key'];

export function isSourcingUnitKey(value: string): value is SourcingUnitKey {
  return SOURCING_UNIT_OPTIONS.some((option) => option.key === value);
}

/** Whether `source`'s dialog has a sourcing-unit toggle at all (LinkedIn does not). */
export function supportsSourcingUnit(source: SourceName): boolean {
  return source === 'SOMEWHERE';
}

/** `undefined` means the key omits `extraParams.isSourcingUnit` entirely ("Any"). */
export function sourcingUnitToExtraValue(key: SourcingUnitKey): boolean | undefined {
  if (key === 'only') return true;
  if (key === 'exclude') return false;
  return undefined;
}

/** Inverse lookup for prefill: whatever is stored back to the toggle's selected key. */
export function sourcingUnitKeyFromExtraParams(extraParams: unknown): SourcingUnitKey {
  if (!isPlainObject(extraParams)) return 'any';
  const value = extraParams.isSourcingUnit;
  if (value === true) return 'only';
  if (value === false) return 'exclude';
  return 'any';
}

/**
 * Sets or removes only `isSourcingUnit`, leaving every other `extraParams` key (e.g. a
 * future `industries`) untouched — the same "never clobber a field this dialog does not
 * edit" rule D3 applies to `workModes`/`seniorities`/`employmentTypes`.
 */
export function mergeSourcingUnitIntoExtraParams(
  extraParams: unknown,
  isSourcingUnit: boolean | undefined,
): Prisma.InputJsonObject {
  const next: Record<string, unknown> = isPlainObject(extraParams) ? { ...extraParams } : {};
  if (isSourcingUnit === undefined) {
    delete next.isSourcingUnit;
  } else {
    next.isSourcingUnit = isSourcingUnit;
  }
  // Safe: `next` only ever holds this SearchQuery's own previously-stored JSON value plus
  // one boolean, both already JSON-serializable — never client-controlled shapes.
  return next as Prisma.InputJsonObject;
}

/** `extraParams` is a Prisma JSON value; only a plain object is safe to spread or index. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
