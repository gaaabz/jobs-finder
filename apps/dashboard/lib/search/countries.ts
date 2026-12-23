export interface Country {
  code: string;
  name: string;
}

// Exceptional reservations, aggregates, private-use codes and retired aliases that
// Intl.DisplayNames still names; none is a country LinkedIn can filter on.
const EXCLUDED_CODES = new Set([
  'AC',
  'CP',
  'CQ',
  'DG',
  'EA',
  'IC',
  'TA',
  'UM',
  'EU',
  'EZ',
  'UN',
  'QO',
  'XA',
  'XB',
  'ZZ',
  'AN',
  'BU',
  'CS',
  'DD',
  'DY',
  'FX',
  'HV',
  'NH',
  'RH',
  'SU',
  'TP',
  'UK',
  'VD',
  'YD',
  'YU',
  'ZR',
]);

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function buildCountries(): readonly Country[] {
  const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const seen = new Set<string>();
  const countries: Country[] = [];
  for (const first of LETTERS) {
    for (const second of LETTERS) {
      const code = first + second;
      if (EXCLUDED_CODES.has(code)) continue;
      const name = names.of(code);
      if (name === undefined || name === code || seen.has(name)) continue;
      seen.add(name);
      countries.push({ code, name });
    }
  }
  return countries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

/** Computed from the runtime's ICU data; client and server share this module so both agree. */
export const COUNTRIES: readonly Country[] = buildCountries();
