import { createHash } from 'node:crypto';
import type { FormField } from '@jobs-finder/database/apply-browser';

export interface ApplyJob {
  title: string;
  company: string;
  location: string | null;
  description: string | null;
}

export function plain(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#@.]+/gu, ' ')
    .trim();
}

export const question = (field: Pick<FormField, 'label'>): string =>
  plain(field.label)
    .replace(/\b(?:required|optional)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);

const DEPENDS_ON_PLACE =
  /\b(?:authori[sz]ed|authori[sz]ation|eligible|right to work|work permit|visa|sponsor\w*|relocat\w*|commut\w*|time ?zone)\b/;

const PERSONAL_DECISION =
  /\b(?:authori[sz]ed|(?<!authentication (?:(?:and|or) )?)authori[sz]ation|eligible|right to work|work permit|visa|sponsor\w*|relocat\w*|citizen\w*|salary|compensation|pay|rate|remuneration|gender|sex|sexual|race|racial|ethnic\w*|hispanic|latin[oax]|veteran|disabilit\w*|pronouns?|transgender|age|birth|born|18|criminal|convict\w*|felony|background check|consent|agree\w*|acknowledge\w*|certify|confirm|privacy|terms|policy|notice period|start date|non ?compete|accommodations?|adjustments?|restrictions)\b/;

const ABOUT_THIS_COMPANY =
  /\b(?:why|cover letter|motivat\w*|excite\w*|interest(?:s|ed)? (?:you )?in|hear about|find (?:out|us)|this (?:role|position|job|company|opportunity)|our (?:company|team|mission|product)|about us|with us|for us|refer\w*)\b/;

const IDENTITY =
  /^(?:(?:your )?(?:full|first|last|legal|given|family)?(?: legal)? ?name|first name last name|surname|(?:confirm )?(?:your )?e ?mail(?: address)?|(?:your )?(?:mobile |cell |contact )?phone(?: number)?|(?:your )?(?:linkedin|github|portfolio|personal website|website)(?: (?:profile|url|link|or portfolio|or portfolio url|profile url))*|current (?:location|city|company|employer|title|job title))$/;

export const isConsent = (field: FormField): boolean =>
  field.kind === 'checkbox' ||
  field.options.some((option) => /\b(?:consent|agree)\b/i.test(option));

export const isPersonalDecision = (field: FormField): boolean =>
  isConsent(field) || (PERSONAL_DECISION.test(question(field)) && !IDENTITY.test(question(field)));

export const isIdentity = (field: FormField): boolean =>
  (field.kind === 'text' || field.kind === 'lookup') && IDENTITY.test(question(field));

export function isReusable(field: FormField, job: ApplyJob): boolean {
  if (field.kind === 'textarea' || field.kind === 'file' || field.kind === 'password') return false;
  const text = question(field);
  if (field.kind === 'date' && !/\b(?:birth|born|nacimiento)\b/.test(text)) return false;
  if (text === '' || ABOUT_THIS_COMPANY.test(text)) return false;
  const company = plain(job.company);
  return company === '' || !` ${text} `.includes(` ${company} `);
}

export function answerKey(field: FormField, job: ApplyJob): string {
  const text = question(field);
  const parts = [
    text,
    field.options.length > 0 ? field.options.map(plain).sort().join('|') : '',
    field.options.length === 0 && field.kind === 'textarea' ? 'textarea' : '',
    DEPENDS_ON_PLACE.test(text) ? plain(job.location ?? 'unknown') : '',
  ];
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 32);
}

const ASKS_FOR_LINK =
  /\b(?:urls?|links?|enlaces?|web ?sites?|web ?pages?|home ?page|(?:personal|company) site|sitio web|pagina web|portfolio|portafolio|linkedin|github|gitlab|behance|dribbble|twitter|stack ?overflow|medium|blog)\b/;
const DOMAIN = /^(?:[a-z\d-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i;
const PROFILE_LINK = /(?<![\w./@:-])(?=(?:[a-z\d-]+\.)?(?:linkedin|github|gitlab)\.com\/\S)/gi;

export function withProtocol(field: FormField, value: string): string {
  if (field.options.length > 0 || field.kind === 'file' || field.kind === 'password') return value;
  const link = value.trim();
  if (DOMAIN.test(link) && ASKS_FOR_LINK.test(question(field))) return `https://${link}`;
  return value.replace(PROFILE_LINK, 'https://');
}

const bare = (value: string): string =>
  plain(value.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/+$/, ''));

export function cvSays(cv: string, value: string): boolean {
  const wanted = bare(value);
  if (wanted.length < 2) return false;
  if (/^[+\d\s().-]{7,}$/.test(value)) {
    return cv.replace(/\D/g, '').includes(value.replace(/\D/g, ''));
  }
  const text = plain(cv.replace(/https?:\/\/(?:www\.)?/gi, '')).replace(/\.(?=\s|$)/g, '');
  return ` ${text} `.includes(` ${wanted.replace(/\.$/, '')} `);
}

export function matchOption(field: FormField, value: string): string | null {
  const pick = (wanted: string) =>
    field.options.find((option) => plain(option) === plain(wanted)) ?? null;
  if (field.kind !== 'choices') return pick(value);
  const chosen = value.split('\n').map(pick);
  return chosen.length > 0 && chosen.every((entry) => entry !== null) ? chosen.join('\n') : null;
}
