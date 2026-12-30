import type { AttemptField, GivenAnswers, PageSnapshot } from '@jobs-finder/database/apply-browser';
import { createGate, type Gate } from '../lib/gate';
import { sleep } from '../lib/http';
import { type Logger, logger } from '../lib/logger';
import { QuotaExhaustedError } from '../scoring/types';
import { type ApplyBrowser, type ApplyBrowsers, askForUser, connectApplyBrowser } from './browser';
import {
  directLink,
  easyApplyUrl,
  findOnBoards,
  isCompanyPage,
  isEasyApply,
  isLinkedIn,
  linkedInTarget,
} from './company-link';
import {
  canGoAlone,
  confirmation,
  cvField,
  embeddedForm,
  fieldName,
  findApply,
  findNext,
  findOpener,
  findSubmit,
  formUrl,
  hasForm,
  isLinkedInExtra,
  missingLabels,
  needsAccount,
  type PlannedField,
  planFields,
  reachedEasyApplyLimit,
  reread,
  siteOf,
  tookValue,
  useAnswers,
  withoutOtherSites,
} from './form';
import { type ApplyModel, localApplyModel, type NextStep } from './model';
import { answerKey, isReusable, matchOption, plain, question, withProtocol } from './questions';
import { type ApplyStore, type AttemptRow, AttemptStopped, prismaApplyStore } from './store';

const POLL_MS = 2_000;
const QUOTA_COOLDOWN_MS = 15 * 60_000;
const SIGN_IN_GRACE_MS = 8_000;
const MAX_PAGES = 10;
const MAX_CLICKS = 5;
const MAX_PRESSES = 2;
const MAX_WAITS = 3;
const MAX_EMPTY_WAITS = 10;
const MAX_OPEN = 20;
const MAX_BUSY = 3;
const MAX_LINKEDIN_WAITS = 15;
const LIMIT_COOLDOWN_MS = 3 * 60 * 60_000;

class EasyApplyLimit extends Error {
  override name = 'EasyApplyLimit';
}

export interface ApplyDeps {
  store: ApplyStore;
  browser: ApplyBrowser;
  model: ApplyModel;
  findLink: typeof findOnBoards;
  log: Logger;
  pollMs: number;
  confirmMs: number;
  busy: Gate;
  linkedIn: Gate;
  sending: Gate;
}

const summary = (plan: readonly PlannedField[]): AttemptField[] =>
  plan.map(({ field: { id, kind, label, required, options }, value, source, refused = 0 }) => ({
    label,
    required,
    value,
    source,
    ...((source === 'missing' || source === 'draft') && kind !== 'file' && kind !== 'password'
      ? { ask: { id, kind, options, refused } }
      : {}),
  }));

const list = (labels: readonly string[]): string =>
  labels
    .slice(0, 4)
    .map((label) => `“${label.replace(/[*✱]/g, '').trim().slice(0, 80)}”`)
    .join(', ') + (labels.length > 4 ? ` and ${labels.length - 4} more` : '');

const PAGE_CHANGED = 'The page changed';

async function press(browser: ApplyBrowser, id: string): Promise<void> {
  try {
    await browser('press', { id });
  } catch (error) {
    if ((error as Error).message !== PAGE_CHANGED) throw error;
  }
}

async function look(deps: ApplyDeps, signal: AbortSignal): Promise<PageSnapshot> {
  for (let tries = 1; ; tries += 1) {
    try {
      return withoutOtherSites(await deps.browser('snapshot', {}));
    } catch (error) {
      if (tries >= 4 || (error as Error).message !== PAGE_CHANGED) throw error;
      await sleep(Math.min(deps.pollMs, 1_000), signal);
    }
  }
}

async function completeLinks(browser: ApplyBrowser, { fields }: PageSnapshot): Promise<void> {
  for (const field of fields) {
    const link = withProtocol(field, field.value);
    if (link !== field.value)
      field.value = await browser('fill', { id: field.id, value: link }).catch(() => field.value);
  }
}

const ASKING = new Set(['NEEDS_LINK', 'NEEDS_REVIEW', 'UNCERTAIN']);

export function withAttention(
  store: ApplyStore,
  row: Pick<AttemptRow, 'job'>,
  ask: typeof askForUser,
  signInGraceMs = SIGN_IN_GRACE_MS,
): ApplyStore {
  return {
    ...store,
    async change(id, change, from) {
      await store.change(id, change, from);
      const { status, message } = change;
      if (typeof status !== 'string' || !ASKING.has(status)) return;
      const tell = (): void =>
        ask({
          attemptId: id,
          title: 'The browser needs you',
          body: [`${row.job.title}, ${row.job.company}.`, message].filter(Boolean).join(' '),
        });
      if (status !== 'NEEDS_LINK') return tell();
      setTimeout(() => {
        void store.status(id).then(
          (now) => now === status && tell(),
          () => undefined,
        );
      }, signInGraceMs).unref();
    },
  };
}

interface Review {
  plan: readonly PlannedField[];
  site: string;
  applied: Map<string, number>;
  tried: Set<string>;
}

interface Answer {
  entry: PlannedField;
  value: string;
  byUser: boolean;
}

type Decision =
  | { type: 'approved' }
  | { type: 'typed' }
  | { type: 'sent'; text: string; values: Record<string, string> }
  | { type: 'answered'; answers: Answer[] };

function newAnswers(given: GivenAnswers, { plan, applied }: Review): Answer[] {
  return Object.entries(given).flatMap(([id, { question: label, value, at }]) => {
    if (applied.get(id) === at) return [];
    applied.set(id, at);
    const entry =
      plan.find(({ field }) => field.id === id) ?? plan.find(({ field }) => field.label === label);
    return entry ? [{ entry, value, byUser: true }] : [];
  });
}

async function answeredElsewhere(
  row: AttemptRow,
  store: ApplyStore,
  { plan, site, tried }: Review,
): Promise<Answer[]> {
  const open = plan.filter(({ source }) => source === 'missing' || source === 'draft');
  if (open.length === 0) return [];
  const { answers } = await store.memory(row.userId, site);
  const saved = new Map(answers.map(({ key, answer }) => [key, answer]));
  return open.flatMap((entry) => {
    const { field } = entry;
    const known = saved.get(answerKey(field, row.job));
    const value = known && field.options.length > 0 ? matchOption(field, known) : known;
    const attempt = `${field.id}\n${value}`;
    if (!value || tried.has(attempt)) return [];
    tried.add(attempt);
    return [{ entry, value, byUser: false }];
  });
}

async function decision(
  row: AttemptRow,
  deps: ApplyDeps,
  signal: AbortSignal,
  before: string,
  review: Review | null,
): Promise<Decision> {
  let values: Record<string, string> = {};
  for (;;) {
    await sleep(deps.pollMs, signal);
    const status = await deps.store.status(row.id);
    if (status !== 'APPROVED' && status !== 'NEEDS_REVIEW' && status !== 'UNCERTAIN')
      throw new AttemptStopped('The application was stopped');
    if (review) {
      const answers = newAnswers(await deps.store.given(row.id), review);
      if (answers.length > 0) return { type: 'answered', answers };
    }
    if (status === 'APPROVED') return { type: 'approved' };

    const state = await deps.browser('state', {});
    const text = confirmation(before, state.text);
    if (text) return { type: 'sent', text, values };
    if (!review) continue;
    const typed = review.plan.some(({ field: { id, kind, value } }) => {
      const now = state.values[id];
      return now !== undefined && kind !== 'password' && now !== value && now === values[id];
    });
    if (Object.keys(state.values).length > 0) values = state.values;
    if (typed) return { type: 'typed' };
    const answers = await answeredElsewhere(row, deps.store, review);
    if (answers.length > 0) return { type: 'answered', answers };
  }
}

async function learn(
  row: AttemptRow,
  store: ApplyStore,
  plan: readonly PlannedField[],
  recipe: Parameters<ApplyStore['remember']>[2] = null,
): Promise<void> {
  const usable = plan.filter(
    ({ field, source }) => source === 'saved' && isReusable(field, row.job),
  );
  if (usable.length === 0 && !recipe) return;
  await store.remember(
    row.userId,
    usable.map(({ field, value }) => ({
      key: answerKey(field, row.job),
      question: field.label,
      answer: value,
    })),
    recipe,
  );
}

async function writeAnswers(
  row: AttemptRow,
  deps: ApplyDeps,
  answers: readonly Answer[],
): Promise<void> {
  const taken: PlannedField[] = [];
  for (const { entry, value: given, byUser } of answers) {
    const value = withProtocol(entry.field, given);
    const shown = await deps
      .browser('fill', { id: entry.field.id, value })
      .catch(() => entry.field.value);
    entry.field.value = shown;
    if (tookValue(entry.field, value, shown)) {
      entry.value = value;
      entry.source = 'saved';
      if (byUser) taken.push(entry);
    } else if (byUser) {
      entry.value = '';
      entry.source = 'missing';
      entry.refused = (entry.refused ?? 0) + 1;
    }
  }
  await learn(row, deps.store, taken);
}

async function companyUrl(row: AttemptRow, deps: ApplyDeps, signal: AbortSignal): Promise<string> {
  const easy = isEasyApply(row.applyUrl);
  const known = easy ? null : (row.applyUrl ?? directLink(row.job.postings));
  if (known) return known;
  const found = easy ? null : await deps.busy(() => deps.findLink(row.job, signal));
  if (found) return found;

  const posting = easy
    ? row.applyUrl
    : row.job.postings.find((entry) => isLinkedIn(entry.sourceUrl))?.sourceUrl;
  if (!posting) throw new Error('This job has no page to apply on.');
  const show = (): Promise<void> =>
    deps.linkedIn(async () => {
      await deps.browser('open', { url: posting });
      await sleep(deps.pollMs, signal);
    });
  await show();
  let waits = 0;
  await deps.store.change(row.id, {
    status: 'NEEDS_LINK',
    browserOpen: true,
    message:
      'Sign in to LinkedIn here once, so I can find the company page. If I do not continue by myself, press Apply.',
  });

  let signedIn = (await deps.browser('state', {})).signedIn;
  for (;;) {
    if ((await deps.store.status(row.id)) !== 'NEEDS_LINK')
      throw new AttemptStopped('The application was stopped');
    const state = await deps.browser('state', {});
    const target =
      linkedInTarget(state.applyLink) ??
      (state.text && isCompanyPage(state.url) ? state.url : null);
    if (target) {
      await deps.store.change(row.id, { status: 'FILLING', message: null });
      return target;
    }
    if (state.easyApply && state.signedIn) {
      if (easy) {
        await deps.store.change(row.id, { status: 'FILLING', message: null });
        return posting;
      }
      await deps.store.change(row.id, {
        status: 'QUEUED',
        applyUrl: easyApplyUrl(posting),
        browserOpen: false,
        message: 'Easy Apply jobs go one at a time. This one starts when the one before it ends.',
      });
      throw new AttemptStopped('Waiting for its Easy Apply turn');
    }
    if (state.signedIn && reachedEasyApplyLimit(state.text)) {
      await deps.store.change(row.id, { applyUrl: easyApplyUrl(posting) });
      throw new EasyApplyLimit();
    }
    if (state.signedIn && !signedIn) {
      await show();
      waits = 0;
    }
    if (state.signedIn && isEasyApply(state.url) && ++waits > MAX_LINKEDIN_WAITS)
      throw new Error('LinkedIn shows no way to apply to this job. It may be closed.');
    signedIn = state.signedIn;
    await sleep(deps.pollMs, signal);
  }
}

const without = (
  snapshot: PageSnapshot,
  pressed: ReadonlyMap<string, number>,
  limit = 1,
): PageSnapshot => ({
  ...snapshot,
  buttons: snapshot.buttons.filter(({ id }) => (pressed.get(id) ?? 0) < limit),
});

const hasNew = (snapshot: PageSnapshot, before: PageSnapshot | null): boolean =>
  before !== null &&
  snapshot.fields.some(({ id }) => !before.fields.some((field) => field.id === id));

async function lookForForm(
  deps: ApplyDeps,
  signal: AbortSignal,
  pressed: ReadonlyMap<string, number>,
  before: PageSnapshot | null,
  first: boolean,
): Promise<PageSnapshot> {
  let snapshot = await look(deps, signal);
  for (let waits = 0; ; waits += 1) {
    const rest = without(snapshot, pressed);
    if (hasForm(snapshot, hasNew(snapshot, before)) || embeddedForm(snapshot)) break;
    if (first ? findOpener(rest) : findApply(rest)) break;
    const empty =
      isEasyApply(snapshot.url) || (snapshot.fields.length === 0 && snapshot.buttons.length === 0);
    if (waits >= (empty ? MAX_EMPTY_WAITS : MAX_WAITS)) break;
    await sleep(Math.min(deps.pollMs, 1_000), signal);
    snapshot = await look(deps, signal);
  }
  return snapshot;
}

async function reachForm(
  deps: ApplyDeps,
  remembered: readonly string[],
  first: boolean,
  signal: AbortSignal,
): Promise<{ snapshot: PageSnapshot; clicks: string[]; opened: boolean }> {
  const clicks: string[] = [];
  const pressed = new Map<string, number>();
  const open = first ? findOpener : findApply;
  let before: PageSnapshot | null = null;
  let snapshot = await lookForForm(deps, signal, pressed, before, first);
  for (let step = 0; step < MAX_CLICKS && !hasForm(snapshot, hasNew(snapshot, before)); step += 1) {
    const frame = embeddedForm(snapshot);
    const rest = without(snapshot, pressed);
    if (frame) await deps.busy(() => deps.browser('open', { url: frame }));
    else {
      const wanted = remembered[clicks.length];
      const button =
        rest.buttons.find(
          (entry) => wanted && !entry.inForm && plain(entry.label) === plain(wanted),
        ) ??
        open(rest) ??
        (needsAccount(snapshot) ? null : open(without(snapshot, pressed, MAX_PRESSES)));
      if (!button && (needsAccount(snapshot) || isEasyApply(snapshot.url))) break;
      const id =
        button?.id ??
        (await deps.busy(() => deps.model.chooseButton(rest, signal)).catch(() => null));
      const label = snapshot.buttons.find((entry) => entry.id === id)?.label;
      if (!id || !label) break;
      pressed.set(id, (pressed.get(id) ?? 0) + 1);
      before = snapshot;
      await press(deps.browser, id);
      if (pressed.get(id) === 1) clicks.push(label);
      await sleep(Math.min(deps.pollMs, 1_000), signal);
    }
    snapshot = await lookForForm(deps, signal, pressed, before, first);
  }
  return { snapshot, clicks, opened: hasNew(snapshot, before) };
}

export async function runAttempt(
  row: AttemptRow,
  deps: ApplyDeps,
  signal: AbortSignal,
): Promise<void> {
  const { store, browser, model } = deps;
  const stop = async (message: string): Promise<void> =>
    store.change(row.id, { status: 'FAILED', browserOpen: false, message });

  const refused = await store.blocked(row);
  if (refused) {
    if (!row.automatic) return stop(refused);
    return store.change(row.id, { status: 'CANCELLED' });
  }
  const cv = await store.cv(row);
  if (!cv) return stop('Add your CV first, so there is something to send.');

  const notes = await store.notes(row.userId);

  const link = await companyUrl(row, deps, signal);
  const url = formUrl(link);
  await store.change(row.id, { applyUrl: url, browserOpen: true });
  const easy = isEasyApply(url);
  const landed = easy
    ? await browser('state', {})
    : await deps.busy(() => browser('open', { url }));

  let clicks: string[] = [];
  let clicked = row.submitClickedAt !== null;
  let attached = false;
  const sites = new Set<string>();
  const blanks = new Set<string>();
  const previous = new Map(
    (row.fields as unknown as AttemptField[]).map((entry) => [
      question(entry),
      { value: entry.value, source: entry.source },
    ]),
  );
  const seen: AttemptField[] = [];
  const applied = new Map<string, number>();
  let opened = false;
  let account = false;
  let passed: { plan: readonly PlannedField[]; from: number } | null = null;
  let guess: { key: string; step: NextStep | null } = { key: '', step: null };

  const formIn = (snapshot: PageSnapshot): boolean => hasForm(snapshot, opened);
  const moves = async (page: PageSnapshot) => {
    const snapshot = {
      ...page,
      buttons: page.buttons.some(({ inForm }) => inForm)
        ? page.buttons.filter(({ label, inForm }) => inForm || !clicks.includes(label))
        : page.buttons,
    };
    const final = findSubmit(snapshot);
    const next = final ? null : findNext(snapshot);
    if (final || next || needsAccount(snapshot) || !formIn(snapshot))
      return { final, next, guessed: false };
    const key = snapshot.buttons.map(({ id }) => id).join();
    if (guess.key !== key)
      guess = {
        key,
        step: await deps.busy(() => model.chooseStep(snapshot, signal)).catch(() => null),
      };
    const button = snapshot.buttons.find(({ id }) => id === guess.step?.id) ?? null;
    return guess.step?.sends
      ? { final: button, next: null, guessed: button !== null }
      : { final: null, next: button, guessed: button !== null };
  };

  for (let step = 0; step < MAX_PAGES; step += 1) {
    const site = siteOf((await browser('state', {})).url || landed.url);
    const start = await store.memory(row.userId, site);
    if (account) {
      account = false;
      const now = await look(deps, signal);
      if (!hasForm(now) && !findApply(now)) await deps.busy(() => browser('open', { url }));
    }
    const reached = await reachForm(
      deps,
      start.recipe?.clicks ?? [],
      seen.length === 0 && !attached && !clicked,
      signal,
    );
    let snapshot = reached.snapshot;
    opened ||= reached.opened;
    account = needsAccount(snapshot);
    if (easy && !formIn(snapshot) && reachedEasyApplyLimit(snapshot.text))
      throw new EasyApplyLimit();
    const kept = new Set(passed?.plan.map(({ field }) => field.id));
    if (passed && snapshot.fields.some(({ id }) => kept.has(id))) {
      seen.length = passed.from;
      for (const { field, value, source } of passed.plan)
        previous.set(question(field), { value, source });
    }
    passed = null;
    const formSite = siteOf(snapshot.url);
    const { recipe, answers } =
      formSite === site ? start : await store.memory(row.userId, formSite);
    sites.add(site).add(formSite);
    if (reached.clicks.length > 0) clicks = [...clicks, ...reached.clicks];

    let plan: PlannedField[] = [];
    if (formIn(snapshot)) {
      const file = cvField(snapshot.fields);
      if (file) {
        const name = snapshot.modal ? `${cv.name} ${row.job.company.slice(0, 40)}` : cv.name;
        const taken = await browser('attach', {
          id: file.id,
          role: cv.role,
          fileName: `${name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/-$/, '')}-CV.pdf`,
        });
        attached = taken !== '';
        snapshot = await look(deps, signal);
      }
      await completeLinks(browser, snapshot);
      if (snapshot.modal)
        for (const field of snapshot.fields)
          if (field.value && isLinkedInExtra(field))
            field.value = await browser('fill', { id: field.id, value: '' });
      const memory = {
        known: recipe !== null,
        modal: snapshot.modal === true,
        notes: notes !== null,
        blanks: new Set(recipe?.blanks ?? []),
        answers: new Map(answers.map((entry) => [entry.key, entry.answer])),
        previous,
      };
      const first = planFields(snapshot.fields, memory, row.job);
      plan =
        first.ask.length === 0
          ? first.plan
          : useAnswers(
              first.plan,
              first.ask,
              await deps.busy(() =>
                model.answer(
                  { fields: first.ask, job: row.job, cv: cv.text, notes, saved: answers },
                  signal,
                ),
              ),
              `${cv.text}\n${notes ?? ''}`,
            );
      for (const entry of plan) {
        if (!entry.value || entry.source === 'file' || entry.source === 'blank') continue;
        const shown = await browser('fill', { id: entry.field.id, value: entry.value }).catch(
          () => '',
        );
        if (!tookValue(entry.field, entry.value, shown)) {
          entry.source = 'missing';
          entry.value = '';
        }
        entry.field.value = shown;
        if ((await store.status(row.id)) !== 'FILLING')
          throw new AttemptStopped('The application was stopped');
      }
      if (plan.some((entry) => entry.source !== 'file' && entry.value)) {
        const again = await look(deps, signal);
        await completeLinks(browser, again);
        const fresh = planFields(again.fields, { ...memory, known: true }, row.job);
        const have = new Set(plan.map((entry) => fieldName(entry.field)));
        const now = new Map(again.fields.map((entry) => [entry.id, entry.value]));
        for (const entry of plan) {
          const { id, value } = entry.field;
          if (!entry.value || entry.source === 'file' || now.get(id) === value) continue;
          entry.source = now.get(id) ? 'draft' : 'missing';
          entry.value = now.get(id) ?? '';
          entry.field.value = entry.value;
        }
        plan = [...plan, ...fresh.plan.filter((entry) => !have.has(fieldName(entry.field)))];
        snapshot = again;
      }
    }

    let { final, next, guessed } = await moves(snapshot);
    let alone = canGoAlone(plan, snapshot, recipe !== null) && !clicked && !guessed;
    if ((!final && !next) || (final && !attached)) alone = false;

    const before = (await browser('state', {})).text;
    const tried = new Set<string>();
    let asking = false;
    while (!alone) {
      const missing = missingLabels(plan);
      const inPage = plan.filter(
        ({ field, source }) =>
          source === 'missing' && (field.kind === 'file' || field.kind === 'password'),
      );
      const drafts = plan.filter((entry) => entry.source === 'draft').length;
      const reason = account
        ? 'This site asks for an account. Sign in or create it in the page, then press Continue.'
        : easy && !attached && cvField(snapshot.fields)
          ? 'LinkedIn did not take your CV. Choose or upload it in the page, then press Continue.'
          : !formIn(snapshot)
            ? 'I could not find the form. Open it in the page, then press Continue.'
            : snapshot.challenge
              ? 'This page asks to check that you are a person. Solve it in the page, then continue.'
              : inPage.length > 0
                ? `Add it in the page: ${list(missingLabels(inPage))}.`
                : missing.length > 0
                  ? `I need your answer: ${list(missing)}.`
                  : drafts > 0
                    ? `I wrote ${drafts === 1 ? 'one answer' : `${drafts} answers`} for you. Check them before sending.`
                    : clicked
                      ? 'This was sent once without a clear confirmation. Check before sending it again.'
                      : 'Check the form before it is sent.';
      await store.change(
        row.id,
        {
          ...(asking ? {} : { status: 'NEEDS_REVIEW', browserOpen: true }),
          readyToSend: final !== null && missing.length === 0 && formIn(snapshot),
          message:
            snapshot.errors.length > 0 && (clicked || step > 0)
              ? `The page did not accept it: ${snapshot.errors.slice(0, 3).join(' · ')}`
              : reason,
          fields: [...seen, ...summary(plan)],
        },
        asking ? ['NEEDS_REVIEW', 'APPROVED'] : ['FILLING', 'APPROVED', 'SUBMITTING'],
      );
      asking = true;
      const answer = await decision(row, deps, signal, before, {
        plan,
        site: formSite,
        applied,
        tried,
      });
      if (answer.type === 'sent') {
        const typed = plan.map(({ field }) => ({
          ...field,
          value: answer.values[field.id] ?? field.value,
        }));
        await learn(row, store, reread(typed, plan, null, false));
        return store.submitted(row, answer.text);
      }
      if (answer.type === 'answered') await writeAnswers(row, deps, answer.answers);

      const approved = answer.type === 'approved';
      const known = new Set(plan.map((entry) => entry.field.id));
      snapshot = await look(deps, signal);
      if (approved) await completeLinks(browser, snapshot);
      ({ final, next } = await moves(snapshot));
      if (!snapshot.fields.some((field) => known.has(field.id))) {
        if (approved) break;
        for (const { field, value, source } of plan)
          previous.set(question(field), { value, source });
        if (answer.type === 'answered')
          for (const { entry, value } of answer.answers)
            previous.set(question(entry.field), { value, source: 'draft' });
        break;
      }
      const cvInput = attached ? cvField(snapshot.fields) : null;
      const complete = reread(snapshot.fields, plan, cvInput, true);
      const accepted = approved && missingLabels(complete).length === 0;
      plan = accepted ? complete : reread(snapshot.fields, plan, cvInput, false);
      if (!approved) continue;

      asking = false;
      if (!formIn(snapshot) || (!final && !next)) break;
      alone = accepted;
      if (alone)
        for (const entry of plan) if (entry.source === 'blank') blanks.add(fieldName(entry.field));
      const recipe = { sites: [...sites], clicks, blanks: [...blanks] };
      await learn(row, store, plan, alone && final ? recipe : null);
    }

    if (!alone) {
      await store.change(row.id, { status: 'FILLING', message: null }, [
        'APPROVED',
        'NEEDS_REVIEW',
      ]);
      continue;
    }
    seen.push(...summary(plan));
    if (next) {
      passed = { plan, from: seen.length - plan.length };
      await store.change(row.id, { status: 'FILLING', message: null, fields: seen }, [
        'FILLING',
        'APPROVED',
      ]);
      await press(browser, next.id);
      await sleep(Math.min(deps.pollMs, 1_000), signal);
      continue;
    }
    if (!final) break;

    const shownBefore = (await browser('state', {})).text;
    const late = await deps.sending(async () => {
      const reason = await store.blocked(row);
      if (!reason)
        await store.change(
          row.id,
          { status: 'SUBMITTING', submitClickedAt: new Date(), fields: seen, message: null },
          ['FILLING', 'APPROVED'],
        );
      return reason;
    });
    if (late) return stop(late);
    clicked = true;
    await press(browser, final.id);

    const until = Date.now() + deps.confirmMs;
    let rejected = false;
    while (Date.now() < until && !rejected) {
      await sleep(deps.pollMs, signal);
      const sent = confirmation(shownBefore, (await browser('state', {})).text);
      if (sent) return store.submitted(row, sent);
      if (Date.now() > until - deps.confirmMs / 2) {
        const now = await look(deps, signal);
        rejected = now.errors.length > 0 && findSubmit(now) !== null && !now.challenge;
      }
    }
    if (rejected) {
      seen.length = 0;
      previous.clear();
      for (const { field, value, source } of plan) previous.set(question(field), { value, source });
      await store.change(row.id, { status: 'FILLING', message: null }, ['SUBMITTING']);
      continue;
    }
    await store.change(row.id, {
      status: 'UNCERTAIN',
      message:
        'I pressed send but the page did not confirm it. Look at the page and tell me if it was sent.',
    });
    const answer = await decision(row, deps, signal, shownBefore, null);
    if (answer.type === 'sent') return store.submitted(row, answer.text);
    return store.change(row.id, { browserOpen: false });
  }
  return stop('The form has more steps than I can follow. Finish it from the job page.');
}

export async function runApplyWorker(
  signal: AbortSignal,
  store: ApplyStore = prismaApplyStore,
  browsers: ApplyBrowsers | null = connectApplyBrowser(),
  attempt: typeof runAttempt = runAttempt,
): Promise<void> {
  if (!browsers) return;
  const log = logger.child({ worker: 'apply' });
  const shared = {
    model: localApplyModel,
    findLink: findOnBoards,
    log,
    pollMs: POLL_MS,
    confirmMs: 60_000,
    busy: createGate(MAX_BUSY),
    linkedIn: createGate(1),
    sending: createGate(1),
  };
  const running = new Map<string, Promise<void>>();
  const easy = new Set<string>();
  let pausedUntil = 0;
  let easyPausedUntil = 0;

  const work = async (row: AttemptRow): Promise<void> => {
    const browser = browsers(row.id);
    const watched = withAttention(store, row, askForUser);
    log.info('application started', { attemptId: row.id });
    try {
      await attempt(row, { ...shared, browser, store: watched }, signal);
      log.info('application left', { attemptId: row.id, status: await store.status(row.id) });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof QuotaExhaustedError) {
        log.warn('applications paused: provider quota exhausted', { attemptId: row.id });
        pausedUntil = Date.now() + QUOTA_COOLDOWN_MS;
        await pauseAttempt(
          store,
          row.id,
          'Your AI plan has no quota left. I will try again in a few minutes.',
        );
      } else if (error instanceof EasyApplyLimit) {
        log.warn('easy apply paused: daily limit reached', { attemptId: row.id });
        easyPausedUntil = Date.now() + LIMIT_COOLDOWN_MS;
        await pauseAttempt(
          store,
          row.id,
          'LinkedIn accepts no more Easy Apply today. I will keep trying every few hours.',
        );
      } else if (!(error instanceof AttemptStopped)) {
        const message = error instanceof Error ? error.message : String(error);
        log.warn('application failed', { attemptId: row.id, error: message });
        await failAttempt(watched, row.id, message, log);
      }
    }
    await browser('close', {}).catch(() => undefined);
  };

  let recovered = false;
  while (!signal.aborted) {
    try {
      if (!recovered) await store.recover();
      recovered = true;
      await store.queueAutomatic();
      while (running.size < MAX_OPEN && Date.now() > pausedUntil) {
        const row = await store.claim(
          [...running.keys()],
          easy.size === 0 && Date.now() > easyPausedUntil,
        );
        if (!row) break;
        if (isEasyApply(row.applyUrl)) easy.add(row.id);
        running.set(
          row.id,
          work(row)
            .catch((error: unknown) => log.error('apply cycle failed, continuing', { error }))
            .finally(() => {
              running.delete(row.id);
              easy.delete(row.id);
            }),
        );
      }
    } catch (error) {
      if (!signal.aborted) log.error('apply cycle failed, continuing', { error });
    }
    await sleep(POLL_MS, signal).catch(() => undefined);
  }
  await Promise.allSettled(running.values());
}

async function pauseAttempt(store: ApplyStore, id: string, message: string): Promise<void> {
  await store
    .change(
      id,
      {
        status: 'QUEUED',
        browserOpen: false,
        message,
      },
      ['FILLING', 'NEEDS_LINK'],
    )
    .catch(() => undefined);
}

async function failAttempt(
  store: ApplyStore,
  id: string,
  message: string,
  log: Logger,
): Promise<void> {
  try {
    const status = await store.status(id);
    const sending = status === 'SUBMITTING' || status === 'UNCERTAIN';
    await store.change(id, {
      status: sending ? 'UNCERTAIN' : 'FAILED',
      browserOpen: false,
      message: sending
        ? 'Something failed while sending. Check your email before trying again.'
        : message,
    });
  } catch (error) {
    if (!(error instanceof AttemptStopped)) log.error('could not record the failure', { error });
  }
}
