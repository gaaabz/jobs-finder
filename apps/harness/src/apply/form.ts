import type { AnswerSource, FormField, PageSnapshot } from '@jobs-finder/database/apply-browser';
import { isLinkedIn } from './company-link';
import {
  type ApplyJob,
  answerKey,
  cvSays,
  isConsent,
  isIdentity,
  isPersonalDecision,
  matchOption,
  plain,
  question,
  withProtocol,
} from './questions';

export interface PlannedField {
  field: FormField;
  value: string;
  source: AnswerSource;
  refused?: number;
}

export interface FormMemory {
  known: boolean;
  modal?: boolean;
  notes: boolean;
  blanks: ReadonlySet<string>;
  answers: ReadonlyMap<string, string>;
  previous: ReadonlyMap<string, { value: string; source: AnswerSource }>;
}

export interface ModelAnswer {
  id: string;
  value: string | null;
}

const ATS_HOSTS: readonly [string, RegExp][] = [
  ['greenhouse', /(?:^|\.)greenhouse\.io$/],
  ['lever', /(?:^|\.)lever\.co$/],
  ['ashby', /(?:^|\.)ashbyhq\.com$/],
];

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};

export const atsOf = (url: string): string | null =>
  ATS_HOSTS.find(([, pattern]) => pattern.test(hostOf(url)))?.[0] ?? null;

export const siteOf = (url: string): string => atsOf(url) ?? hostOf(url).replace(/^www\./, '');

export function formUrl(raw: string): string {
  const url = new URL(raw);
  if (url.protocol === 'http:') url.protocol = 'https:';
  const path = url.pathname.replace(/\/+$/, '');
  const ats = atsOf(url.href);
  if (ats === 'lever' && /^\/[^/]+\/[0-9a-f-]{36}$/i.test(path)) url.pathname = `${path}/apply`;
  if (ats === 'ashby' && /^\/[^/]+\/[0-9a-f-]{36}$/i.test(path))
    url.pathname = `${path}/application`;
  return url.href;
}

export const embeddedForm = (snapshot: PageSnapshot): string | null =>
  snapshot.frames.find(
    (frame) => atsOf(frame) !== null && /embed|apply|application|job/i.test(frame),
  ) ?? null;

export function hasForm(snapshot: PageSnapshot, opened = false): boolean {
  const { fields } = snapshot;
  if (snapshot.modal) return findSubmit(snapshot) !== null || findNext(snapshot) !== null;
  return (
    fields.some((field) => field.kind === 'file' || field.kind === 'password') ||
    (fields.length >= 2 &&
      findSubmit(snapshot) !== null &&
      (opened || findApply(snapshot) === null)) ||
    (fields.filter((field) => field.required).length >= 3 &&
      (opened || findApply(snapshot) === null)) ||
    (fields.length >= 1 && findNext(snapshot) !== null)
  );
}

const ACCOUNT_PATH = /\/(?:log-?in|sign-?in|signin|auth|ingresar|iniciar-sesion)(?:[/?#]|$)/i;
const ACCOUNT_TEXT =
  /\b(?:(?:sign|log) in to apply|inicia(?:r)? sesi[oó]n para postular|(?:please )?(?:sign|log) in to continue)/i;

export const needsAccount = (snapshot: PageSnapshot): boolean =>
  snapshot.fields.some((field) => field.kind === 'password') ||
  (ACCOUNT_PATH.test(snapshot.url) && !snapshot.fields.some((field) => field.kind === 'file')) ||
  (snapshot.fields.length === 0 && ACCOUNT_TEXT.test(snapshot.text));

const lastMatch = ({ buttons }: PageSnapshot, pattern: RegExp) => {
  const matches = buttons.filter((button) => pattern.test(button.label.trim()));
  return matches.findLast((button) => button.inForm) ?? matches.at(-1) ?? null;
};

export const findSubmit = (snapshot: PageSnapshot) =>
  lastMatch(
    snapshot,
    /^(?:submit(?: (?:my |your |the )?application| form)?|send(?: (?:my |your )?application)?|enviar(?: (?:mi )?(?:solicitud|postulaci[oó]n|candidatura|formulario))?|finalizar(?: (?:mi )?(?:solicitud|postulaci[oó]n))?|(?:complete|finish) (?:my |your )?application)$/i,
  ) ??
  (snapshot.fields.some((field) => field.kind === 'file') && !findNext(snapshot)
    ? lastMatch(
        snapshot,
        /^(?:apply|apply now|apply for this (?:job|position|role)|postular(?:me)?|aplicar(?: ahora)?)$/i,
      )
    : null);

export const findNext = (snapshot: PageSnapshot) =>
  lastMatch(
    snapshot,
    /^(?:next(?: (?:step|page))?|(?:save (?:and|&) )?(?:continue|next)|continue (?:to next step|(?:with |to )?(?:the |your |my )?application)|(?:guardar y )?(?:siguiente(?: paso)?|continuar(?: con (?:la|tu|mi) (?:aplicaci[oó]n|postulaci[oó]n|solicitud))?)|pr[oó]xim[oa]|avan[cçz]ar|review(?: (?:your )?application)?|revisar(?: (?:tu )?solicitud)?)$/i,
  );

export const findOpener = (snapshot: PageSnapshot) =>
  findApply(snapshot) ??
  (snapshot.fields.some((field) => field.kind === 'file')
    ? null
    : (snapshot.buttons.find(
        ({ label, inForm }) =>
          !inForm &&
          /^(?:(?:submit|send) (?:an |my |your )?application|enviar (?:mi |tu |una )?(?:solicitud|postulaci[oó]n|candidatura))$/i.test(
            label.trim(),
          ),
      ) ?? null));

const EASY_APPLY =
  /^(?:easy apply|solicitud sencilla|candidatura simplificada|(?:continue|continuar)(?: applying)?|continuar (?:con la )?solicitud)$/i;

export const findApply = (snapshot: PageSnapshot) =>
  snapshot.buttons.find((button) =>
    (isLinkedIn(snapshot.url)
      ? EASY_APPLY
      : /^(?:apply|apply now|(?:apply|continue) (?:with|by|using) (?:your )?e-?mail|postula(?:r|rme|te)? (?:con|por) (?:tu |mi )?(?:e-?mail|correo)|apply here|apply (?:for|to) this (?:job|position|role)|start (?:your )?application|i(?:['’]?m| am) interested(?: in this (?:job|position|role))?|postular(?:me)?|aplicar(?: ahora)?|(?:me interesa|estoy interesad[oa])(?: (?:este|en este|el|en el) (?:empleo|puesto|trabajo))?)$/i
    ).test(button.label.trim()),
  ) ?? null;

const OTHER_SITE =
  /\b(?:with|via|using|through|con|mediante|com)\b.*\b(?:linkedin|indeed|google|facebook|apple|github|xing|glassdoor|seek)\b|^(?:linkedin|indeed)\b/i;

export const withoutOtherSites = (snapshot: PageSnapshot): PageSnapshot => ({
  ...snapshot,
  buttons: snapshot.buttons.filter(({ label }) => !OTHER_SITE.test(label)),
});

export const reachedEasyApplyLimit = (text: string): boolean =>
  /easy apply[^.\n]{0,60}\blimit|\blimit(?:s|ed)? easy apply|l[ií]mite[^.\n]{0,60}(?:solicitud(?:es)? sencillas?|candidaturas? simplificadas?)/i.test(
    text,
  );

export const isLinkedInExtra = ({ kind, label }: FormField): boolean =>
  kind === 'checkbox' &&
  /^(?:follow|seguir|sigue|siga)\b|top choice|opci[oó]n preferida|principal opci[oó]n/i.test(label);

const isContact = ({ label, options }: FormField): boolean =>
  options.some((option) => option.includes('@')) ||
  /\b(?:e-?mail|phone|country code|correo|tel[eé]fono|m[oó]vil|celular|telefone|c[oó]digo)\b/i.test(
    label,
  );

const CONFIRMED =
  /thank(?:s| you)[^.!\n]{0,40}\b(?:for (?:applying|your application|submitting)|application)|(?:your )?application (?:has been |was )?(?:successfully )?(?:submitted|received|sent)|successfully (?:submitted|applied)|we(?:'ve|’ve| have) received your application|gracias por (?:postular|tu postulaci[oó]n|aplicar)|(?:solicitud|postulaci[oó]n|candidatura) (?:ha sido |fue |foi |se ha )?(?:enviada|enviado|recibida)|se ha enviado tu (?:solicitud|candidatura)/i;

export function confirmation(before: string, now: string): string | null {
  const match = CONFIRMED.exec(now);
  if (!match || CONFIRMED.test(before)) return null;
  const line = now
    .slice(Math.max(0, now.lastIndexOf('\n', match.index) + 1))
    .split('\n')[0]
    ?.trim();
  return (line || match[0]).slice(0, 300);
}

export function cvField(fields: readonly FormField[]): FormField | null {
  const all = fields.filter((field) => field.kind === 'file');
  const files = all.filter(
    (field) => !/autofill|auto fill|autocomplete|easy apply/i.test(field.label),
  );
  const named = (files.length > 0 || all.length > 1 ? files : all).find((field) =>
    /resume|résumé|curr[ií]cul|hoja de vida|\bcv\b/i.test(field.label),
  );
  if (named) return named;
  const [only] = files;
  return files.length === 1 && only && !/cover|letter|portfolio|transcript/i.test(only.label)
    ? only
    : null;
}

export const fieldName = (field: Pick<FormField, 'kind' | 'label'>): string =>
  `${field.kind}:${question(field)}`;

export function planFields(
  fields: readonly FormField[],
  memory: FormMemory,
  job: ApplyJob,
): { plan: PlannedField[]; ask: FormField[] } {
  const cv = cvField(fields);
  const ask: FormField[] = [];
  const plan = fields.map((field): PlannedField => {
    if (field.kind === 'file') {
      if (field === cv) return { field, value: field.value, source: 'file' };
      return { field, value: '', source: field.required ? 'missing' : 'blank' };
    }
    if (field.kind === 'password') return { field, value: '', source: 'missing' };
    if (memory.modal && isLinkedInExtra(field)) return { field, value: '', source: 'blank' };
    if (memory.modal && field.value && isContact(field))
      return { field, value: field.value, source: 'cv' };

    const saved = memory.answers.get(answerKey(field, job));
    const usable = saved && field.options.length > 0 ? matchOption(field, saved) : saved;
    if (usable) return { field, value: withProtocol(field, usable), source: 'saved' };

    const previous = memory.previous.get(question(field));
    if (previous && previous.source !== 'file') {
      const value =
        previous.value && field.options.length > 0
          ? matchOption(field, previous.value)
          : previous.value;
      if (
        (previous.source === 'blank' && !field.required) ||
        (previous.source === 'missing' && !memory.notes)
      )
        return {
          field,
          value: '',
          source: field.required ? 'missing' : 'blank',
        };
      if (value)
        return {
          field,
          value: withProtocol(field, value),
          source: previous.source === 'cv' ? 'cv' : 'draft',
        };
    }
    const newChoice =
      (field.kind === 'choice' || field.kind === 'choices') && !isPersonalDecision(field);
    if (
      !field.required &&
      ((memory.known && !newChoice) || memory.blanks.has(fieldName(field)) || field.value)
    ) {
      return { field, value: '', source: 'blank' };
    }
    const answered = memory.answers.size > 0 && !isConsent(field);
    if (isPersonalDecision(field) && !memory.notes && !answered) {
      return { field, value: '', source: field.required ? 'missing' : 'blank' };
    }
    ask.push(field);
    return { field, value: '', source: field.required ? 'missing' : 'blank' };
  });
  return { plan, ask };
}

export function useAnswers(
  plan: readonly PlannedField[],
  ask: readonly FormField[],
  answers: readonly ModelAnswer[],
  facts: string,
): PlannedField[] {
  const asked = new Set(ask.map((field) => field.id));
  return plan.map((entry) => {
    if (!asked.has(entry.field.id)) return entry;
    const raw = answers.find((answer) => answer.id === entry.field.id)?.value?.trim();
    if (!raw) return entry;
    const value =
      entry.field.options.length > 0
        ? matchOption(entry.field, raw)
        : withProtocol(entry.field, raw);
    if (!value) return entry;
    const fromCv = isIdentity(entry.field) && cvSays(facts, value);
    return { ...entry, value, source: fromCv ? 'cv' : 'draft' };
  });
}

export function reread(
  fields: readonly FormField[],
  plan: readonly PlannedField[],
  cv: FormField | null,
  approved: boolean,
): PlannedField[] {
  const wrote = new Map(plan.map((entry) => [entry.field.id, entry]));
  return fields.map((field): PlannedField => {
    if (field === cv) return { field, value: field.value, source: 'file' };
    const mine = wrote.get(field.id);
    const same = mine?.field.value === field.value;
    if (mine && same && !approved) return { ...mine, field };
    const value = mine && same && mine.value !== '' ? mine.value : field.value;
    if (field.kind === 'password' || (field.required && value === ''))
      return { field, value: '', source: 'missing', refused: mine?.refused };
    if (value === '') return { field, value, source: 'blank' };
    if (field.kind === 'file') return { field, value, source: 'file' };
    if (mine || approved) return { field, value, source: 'saved' };
    return { field, value, source: field.required ? 'draft' : 'blank' };
  });
}

const amount = (value: string): number | null =>
  /^[\s\p{Sc}]*(?:\d{1,3}(?:[ ,]\d{3})+|\d+)(?:\.\d+)?[\s\p{Sc}]*$/u.test(value)
    ? Number(value.replace(/[^\d.]/g, ''))
    : null;

export function tookValue(field: FormField, wanted: string, shown: string): boolean {
  const seen = plain(shown);
  if (seen === '') return false;
  if (seen === plain(wanted) || plain(withProtocol(field, shown)) === plain(wanted)) return true;
  if (field.kind === 'lookup') {
    const words = new Set(seen.split(' '));
    return plain(wanted)
      .split(' ')
      .every((word) => words.has(word));
  }
  if (field.kind === 'choice') {
    return !field.options.some((option) => plain(option) === seen) && plain(wanted).includes(seen);
  }
  if (field.kind === 'text' && amount(wanted) !== null && amount(wanted) === amount(shown))
    return true;
  if (field.kind === 'text' && /\d{6,}/.test(wanted.replace(/\D/g, ''))) {
    const digits = (value: string) => value.replace(/\D/g, '');
    return digits(wanted).endsWith(digits(shown)) && digits(shown).length >= 6;
  }
  return false;
}

export const missingLabels = (plan: readonly PlannedField[]): string[] =>
  plan.filter((entry) => entry.source === 'missing').map((entry) => entry.field.label);

export function canGoAlone(
  plan: readonly PlannedField[],
  snapshot: PageSnapshot,
  known: boolean,
): boolean {
  return (
    known &&
    !snapshot.challenge &&
    (plan.length > 0 || snapshot.modal === true) &&
    plan.every((entry) => entry.source !== 'missing' && entry.source !== 'draft')
  );
}
