/** The only non-empty location scope; anything else means no location filter. */
export const REMOTE_LATAM_SCOPE = 'remote-latam';

const LATAM_PLACES = [
  'latam',
  'latin america',
  'south america',
  'central america',
  'americas',
  'argentina',
  'bolivia',
  'brazil',
  'brasil',
  'chile',
  'colombia',
  'costa rica',
  'cuba',
  'dominican republic',
  'republica dominicana',
  'ecuador',
  'el salvador',
  'guatemala',
  'honduras',
  'mexico',
  'nicaragua',
  'panama',
  'paraguay',
  'peru',
  'puerto rico',
  'uruguay',
  'venezuela',
  'sao paulo',
  'buenos aires',
  'bogota',
  'medellin',
  'cdmx',
];

const GLOBAL_WORDS = ['anywhere', 'worldwide', 'world wide', 'global', 'globally'];

const ELSEWHERE = [
  'usa',
  'united states',
  'canada',
  'north america',
  'uk',
  'united kingdom',
  'england',
  'scotland',
  'ireland',
  'europe',
  'european',
  'eu',
  'emea',
  'apac',
  'anz',
  'asia',
  'india',
  'australia',
  'new zealand',
  'africa',
  'middle east',
  'israel',
  'singapore',
  'japan',
  'germany',
  'france',
  'spain',
  'portugal',
  'italy',
  'netherlands',
  'poland',
  'romania',
  'london',
  'dach',
  'nordics',
];

const wordsRegex = (words: string[]): RegExp => new RegExp(`\\b(?:${words.join('|')})\\b`);

const LATAM = wordsRegex(LATAM_PLACES);
const GLOBAL = wordsRegex(GLOBAL_WORDS);
const ELSEWHERE_RE = wordsRegex(ELSEWHERE);
const REMOTE = /\b(?:remote|remoto|work from home|distributed)\b/;
// "us" is also a pronoun, so it is only read as the country in capitals.
const UNITED_STATES = /\b(?:US|U\.S\.A?)(?![a-z])/;

const withoutAccents = (value: string): string => value.normalize('NFD').replace(/\p{M}/gu, '');

function pieceOpenToLatam(piece: string, remoteFlag: boolean): boolean {
  const plain = withoutAccents(piece);
  const text = plain.toLowerCase();
  if (LATAM.test(text) || GLOBAL.test(text)) {
    return remoteFlag || REMOTE.test(text) || GLOBAL.test(text);
  }
  // A bare city is the office, not evidence of an open remote role, even under a remote flag.
  if (!REMOTE.test(text)) return false;
  return !(ELSEWHERE_RE.test(text) || UNITED_STATES.test(plain));
}

/**
 * Whether a posting could be worked from Latin America. A plain "Remote" is kept because it
 * is ambiguous, not because it is confirmed; only explicit restrictions elsewhere exclude it.
 */
export function isOpenToLatam(locations: string[], remote?: boolean): boolean {
  const pieces = locations
    .flatMap((entry) => entry.split(/[;|\n]/))
    .map((piece) => piece.trim())
    .filter(Boolean);
  return pieces.some((piece) => pieceOpenToLatam(piece, remote === true));
}

/** Whole-word, case-insensitive; no terms means no filter. */
export function titleMatchesKeywords(title: string, keywords: string): boolean {
  const terms = keywords
    .split(',')
    .map((term) => term.trim())
    .filter(Boolean);
  if (terms.length === 0) return true;
  return terms.some((term) => {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').test(title);
  });
}
