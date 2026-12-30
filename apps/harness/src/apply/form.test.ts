import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FormField, PageSnapshot } from '@jobs-finder/database/apply-browser';
import {
  boardSlugs,
  directLink,
  easyApplyUrl,
  findOnBoards,
  isCompanyPage,
  isEasyApply,
  linkedInTarget,
} from './company-link';
import {
  canGoAlone,
  confirmation,
  cvField,
  type FormMemory,
  fieldName,
  findApply,
  findNext,
  findOpener,
  findSubmit,
  formUrl,
  hasForm,
  needsAccount,
  planFields,
  reachedEasyApplyLimit,
  reread,
  siteOf,
  tookValue,
  useAnswers,
  withoutOtherSites,
} from './form';
import {
  type ApplyJob,
  answerKey,
  cvSays,
  isPersonalDecision,
  isReusable,
  question,
  withProtocol,
} from './questions';

const CV =
  'Ana Pérez\nLima, Peru | ana@example.com | +51 999 111 222\nlinkedin.com/in/anaperez\nReact';
const job: ApplyJob = {
  title: 'React Engineer',
  company: 'Acme',
  location: 'Berlin',
  description: null,
};
let ids = 0;
const field = (label: string, change: Partial<FormField> = {}): FormField => {
  ids += 1;
  return { id: `f${ids}`, kind: 'text', label, required: true, options: [], value: '', ...change };
};
const page = (change: Partial<PageSnapshot> = {}): PageSnapshot => ({
  url: 'https://jobs.lever.co/acme/1/apply',
  title: '',
  text: '',
  fields: [],
  buttons: [],
  frames: [],
  errors: [],
  challenge: false,
  ...change,
});
const memory = (change: Partial<FormMemory> = {}): FormMemory => ({
  known: true,
  notes: false,
  blanks: new Set(),
  answers: new Map(),
  previous: new Map(),
  ...change,
});

test('personal decisions are never sent to the model', () => {
  const asked = [
    field('Are you legally authorized to work in Germany?', { options: ['Yes', 'No'] }),
    field('What are your salary expectations?'),
    field('I agree to the privacy policy', { kind: 'checkbox', options: ['Yes'] }),
    field('Email *'),
  ];
  const { plan, ask } = planFields(asked, memory(), job);
  assert.deepEqual(
    ask.map((entry) => entry.label),
    ['Email *'],
  );
  assert.deepEqual(
    plan.map((entry) => entry.source),
    ['missing', 'missing', 'missing', 'missing'],
  );
});

test('a new list is asked even on a known site, unless it is personal or was left blank', () => {
  const list = { kind: 'choice' as const, required: false, options: ['Chile', 'Peru'] };
  const place = field('Which location are you applying for?', list);
  const gender = field('Gender', { ...list, options: ['Woman', 'Man'] });
  const asked = (fields: FormField[], change: Partial<FormMemory> = {}) =>
    planFields(fields, memory(change), job).ask;
  assert.deepEqual(asked([place, gender, field('Nickname', { required: false })]), [place]);
  assert.deepEqual(asked([place], { blanks: new Set([fieldName(place)]) }), []);

  const previous = new Map([[question(place), { value: '', source: 'blank' as const }]]);
  assert.deepEqual(asked([place], { previous }), []);
  const needed = { ...place, required: true };
  assert.deepEqual(asked([needed], { previous, blanks: new Set([fieldName(place)]) }), [needed]);
});

test('only contact details written in the CV count as coming from the CV', () => {
  const fields = [
    field('Email *'),
    field('Phone'),
    field('LinkedIn Profile URL'),
    field('First Name *'),
    field('Years with React'),
    field('Email address'),
  ];
  const [email, phone, linkedin, first, years, wrong] = fields.map((entry) => entry.id) as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const { plan, ask } = planFields(fields, memory(), job);
  const answered = useAnswers(
    plan,
    ask,
    [
      { id: email, value: 'ana@example.com' },
      { id: phone, value: '+51999111222' },
      { id: linkedin, value: 'https://www.linkedin.com/in/anaperez/' },
      { id: first, value: 'Ana' },
      { id: years, value: '9' },
      { id: wrong, value: 'other@example.com' },
    ],
    CV,
  );
  assert.deepEqual(
    answered.map((entry) => entry.source),
    ['cv', 'cv', 'cv', 'cv', 'draft', 'draft'],
  );
  assert.equal(canGoAlone(answered, page(), true), false);
  assert.equal(canGoAlone(answered.slice(0, 4), page(), true), true);
  assert.equal(canGoAlone(answered.slice(0, 4), page(), false), false);
  assert.equal(canGoAlone(answered.slice(0, 4), page({ challenge: true }), true), false);
  assert.equal(cvSays(CV, 'Lima, Peru'), true);
  assert.equal(cvSays(CV, 'Lima, Ohio'), false);
});

test('answers taken from the notes about personal decisions always wait for the user', () => {
  const visa = field('Will you require visa sponsorship?', {
    kind: 'choice',
    options: ['Yes', 'No'],
  });
  const { plan, ask } = planFields([visa], memory({ notes: true }), job);
  const answered = useAnswers(plan, ask, [{ id: visa.id, value: 'No' }], `${CV} No`);
  assert.deepEqual([answered[0]?.value, answered[0]?.source], ['No', 'draft']);
  assert.equal(canGoAlone(answered, page(), true), false);
});

test('an approved answer returns for the same question, options and place only', () => {
  const visa = field('Will you require visa sponsorship?', {
    kind: 'choice',
    options: ['Yes', 'No'],
  });
  const answers = new Map([[answerKey(visa, job), 'No']]);
  const again = (entry: FormField, where = job) =>
    planFields([entry], memory({ answers }), where).plan[0]?.source;
  assert.equal(again({ ...visa, options: ['No', 'Yes'], label: `${visa.label} *` }), 'saved');
  assert.equal(again(visa, { ...job, location: 'Lima' }), 'missing');
  assert.equal(again({ ...visa, options: ['Yes', 'No', 'Later'] }), 'missing');
});

test('answers about one company are not reused in another', () => {
  assert.equal(isReusable(field('Why do you want to join us?'), job), false);
  assert.equal(isReusable(field('Have you worked at Acme before?'), job), false);
  assert.equal(isReusable(field('How did you hear about this job?'), job), false);
  assert.equal(isReusable(field('Tell us about you', { kind: 'textarea' }), job), false);
  assert.equal(isReusable(field('Earliest start date', { kind: 'date' }), job), false);
  assert.equal(isReusable(field('Date of birth', { kind: 'date' }), job), true);
  assert.equal(isReusable(field('Notice period'), job), true);
  assert.equal(isPersonalDecision(field('Gender')), true);
  const sms = field('SMS', { kind: 'choice', options: ['Yes - I consent', 'No'] });
  assert.equal(isPersonalDecision(sms), true);
});

test('drafts and approved text of an interrupted application are kept as drafts', () => {
  const why = field('Why Acme?', { kind: 'textarea' });
  for (const source of ['draft', 'saved'] as const) {
    const previous = new Map([['why acme', { value: 'Because', source }]]);
    const { plan, ask } = planFields([why], memory({ previous }), job);
    assert.equal(ask.length, 0);
    assert.deepEqual([plan[0]?.value, plan[0]?.source], ['Because', 'draft']);
  }
});

test('the CV goes to the CV field, never to autofill or cover letter', () => {
  const file = (label: string) => field(label, { kind: 'file' });
  assert.equal(cvField([file('Autofill from resume'), file('Resume')])?.label, 'Resume');
  assert.equal(cvField([file('Cover Letter'), file('Resume/CV *')])?.label, 'Resume/CV *');
  assert.equal(cvField([file('Easy Apply resume'), file('Resume file')])?.label, 'Resume file');
  assert.equal(cvField([file('Cover Letter')]), null);
});

test('a value counts only when the page shows it', () => {
  const country = field('Country', { kind: 'choice', options: ['Peru +51', 'Chile +56'] });
  assert.equal(tookValue(country, 'Peru +51', '+51'), true);
  assert.equal(tookValue(country, 'Peru +51', ''), false);
  const visa = field('Visa', { kind: 'choice', options: ['Yes', 'Yes, EU'] });
  assert.equal(tookValue(visa, 'Yes, EU', 'Yes'), false);
  const city = field('City', { kind: 'lookup' });
  assert.equal(tookValue(city, 'Lima, Peru', 'Lima, Lima, Peru'), true);
  assert.equal(tookValue(city, 'Lima, Peru', 'Lima, Ohio, United States'), false);
});

test('an amount counts when the page adds its own format', () => {
  const pay = field('Salary');
  assert.equal(tookValue(pay, '4000', '$4,000'), true);
  assert.equal(tookValue(pay, '4000', '40.00'), false);
  assert.equal(tookValue(pay, '4000', '$400'), false);
});

test('a confirmation must be new text', () => {
  assert.equal(
    confirmation('Apply', 'Header\nThank you for applying!\nBye'),
    'Thank you for applying!',
  );
  assert.equal(confirmation('Thank you for applying', 'Thank you for applying'), null);
  assert.equal(confirmation('Apply', 'Your application could not be submitted'), null);
  assert.equal(confirmation('Apply', 'Sending…'), null);
});

test('the send button is told apart from the button that opens the form', () => {
  const buttons = [
    { id: 'a', label: 'Apply' },
    { id: 'b', label: 'Submit application' },
  ];
  assert.equal(findSubmit(page({ buttons }))?.id, 'b');
  assert.equal(findSubmit(page({ buttons: buttons.slice(0, 1) })), null);
});

test('the button that opens the form is found, never one that applies through another site', () => {
  const named = (label: string) => page({ buttons: [{ id: 'a', label }] });
  for (const label of ["I'm interested", 'I’m interested', 'Me interesa', 'Estoy interesado'])
    assert.equal(findApply(named(label))?.id, 'a', label);
  assert.equal(findApply(named('Jobs you may be interested in')), null);
  for (const label of ['Apply With LinkedIn', 'Apply With Indeed', 'Postular con LinkedIn'])
    assert.deepEqual(withoutOtherSites(named(label)).buttons, [], label);
  for (const label of ['Apply', 'Apply with resume', 'Next'])
    assert.equal(withoutOtherSites(named(label)).buttons.length, 1, label);
});

test('a send label opens the form only from outside of it', () => {
  const opener = { id: 'a', label: 'Enviar solicitud' };
  const send = { id: 'b', label: 'Enviar solicitud', inForm: true };
  assert.equal(findOpener(page({ buttons: [opener] }))?.id, 'a');
  assert.equal(findOpener(page({ buttons: [send] })), null);
  assert.equal(findSubmit(page({ buttons: [send, opener] }))?.id, 'b');
  const cv = field('CV', { kind: 'file' });
  assert.equal(findOpener(page({ buttons: [opener], fields: [cv] })), null);
});

test('an Apply button behind a form never takes the place of its next step', () => {
  const buttons = [
    { id: 'a', label: 'APPLY' },
    { id: 'b', label: 'NEXT', inForm: true },
  ];
  const step = page({ buttons, fields: [field('CV', { kind: 'file' })] });
  assert.equal(findSubmit(step), null);
  assert.equal(findNext(step)?.id, 'b');
  const last = page({
    buttons: [
      { id: 'a', label: 'APPLY' },
      { id: 'c', label: 'Submit', inForm: true },
    ],
    fields: [field('Country'), field('City')],
  });
  assert.equal(hasForm(last), false);
  assert.equal(hasForm(last, true), true);
});

test('a page that asks for an account is told apart from a missing form', () => {
  assert.equal(needsAccount(page({ url: 'https://jobs.test/webpros/login' })), true);
  assert.equal(needsAccount(page({ text: 'Inicia sesión para postular.' })), true);
  assert.equal(needsAccount(page({ fields: [field('Password', { kind: 'password' })] })), true);
  assert.equal(needsAccount(page({ text: 'Sign in' })), false);
  assert.equal(needsAccount(page()), false);
});

test('a lone CV upload is used even when it also fills in the form', () => {
  const lone = field('Autofill application form file Upload your CV', { kind: 'file' });
  const resume = field('Resume', { kind: 'file' });
  assert.equal(cvField([lone]), lone);
  assert.equal(cvField([lone, resume]), resume);
  assert.equal(cvField([field('Easy apply', { kind: 'file' })]), null);
});

test('a technical question about authorization is not a personal decision', () => {
  const asks = (label: string) => isPersonalDecision(field(label));
  assert.equal(asks('Have you built APIs, including authentication and authorization?'), false);
  assert.equal(asks('Do you have work authorization?'), true);
  assert.equal(asks('Are you authorized to work in Peru?'), true);
});

test('known boards open on their form', () => {
  const id = '08cc2f67-7c10-442b-85cb-323d6855a0fa';
  assert.equal(formUrl(`http://jobs.lever.co/a/${id}`), `https://jobs.lever.co/a/${id}/apply`);
  assert.equal(
    formUrl(`https://jobs.ashbyhq.com/a/${id}`),
    `https://jobs.ashbyhq.com/a/${id}/application`,
  );
  assert.equal(siteOf('https://job-boards.greenhouse.io/a/jobs/1'), 'greenhouse');
  assert.equal(siteOf('https://greenhouse.io.evil.test/a'), 'greenhouse.io.evil.test');
});

test('a link must leave LinkedIn and sign-in pages', () => {
  assert.equal(isCompanyPage('https://www.linkedin.com/jobs/view/1'), false);
  assert.equal(isCompanyPage('https://accounts.google.com/x'), false);
  assert.equal(isCompanyPage('javascript:alert(1)'), false);
  const through = (url: string) =>
    linkedInTarget(`https://www.linkedin.com/safety/go/?url=${encodeURIComponent(url)}&trk=x`);
  assert.equal(through('https://acme.test/jobs/1?a=b'), 'https://acme.test/jobs/1?a=b');
  assert.equal(through('https://www.linkedin.com/jobs/2'), null);
  assert.equal(through('file:///c:/x'), null);
  assert.equal(linkedInTarget('https://evil.test/?url=https://acme.test'), null);
  assert.equal(
    directLink([
      { sourceUrl: 'https://linkedin.com/jobs/1', applicationUrl: null },
      { sourceUrl: 'https://acme.test/jobs/1', applicationUrl: null },
    ]),
    'https://acme.test/jobs/1',
  );
});

test('a company board matches only with the same title and description', async () => {
  const words = Array.from({ length: 40 }, (_, index) => `keyword${index}`).join(' ');
  const request = async (url: string) =>
    url.includes('greenhouse')
      ? {
          status: 200,
          body: JSON.stringify({
            jobs: [
              {
                id: 1,
                title: 'React Engineer',
                absolute_url: 'https://boards.greenhouse.io/acme/jobs/1',
                content: words,
              },
            ],
          }),
        }
      : { status: 404, body: '' };
  assert.deepEqual(boardSlugs('Acme Labs, Inc.'), ['acmelabs', 'acme-labs']);
  assert.equal(
    await findOnBoards({ ...job, description: words }, undefined, request),
    'https://boards.greenhouse.io/acme/jobs/1',
  );
  const other = words.replaceAll('keyword', 'different');
  assert.equal(await findOnBoards({ ...job, description: other }, undefined, request), null);
  assert.equal(
    await findOnBoards({ ...job, title: 'Designer', description: words }, undefined, request),
    null,
  );
});

test('an answer in the page counts as given, but a draft waits until it is approved', () => {
  const typed = field('Notice period');
  const draft = field('Editor', { value: 'Vim' });
  const plan = [
    { field: typed, value: '', source: 'missing' as const },
    { field: draft, value: 'Vim', source: 'draft' as const },
  ];
  const extra = field('Visa type');
  const now = [{ ...typed, value: 'Now' }, { ...draft }, extra];
  const sources = (approved: boolean) =>
    reread(now, plan, null, approved).map((entry) => entry.source);
  assert.deepEqual(sources(false), ['saved', 'draft', 'missing']);
  assert.deepEqual(sources(true), ['saved', 'saved', 'missing']);
});

test('a decision with other wording is drafted only when there are saved answers', () => {
  const pay = field('Expected monthly compensation (USD)');
  const agree = field('I agree to the terms', { kind: 'checkbox', options: ['Yes'] });
  const sms = field('Text messages', { kind: 'choice', options: ['Yes - I consent', 'No'] });
  const asked = (answers: Map<string, string>) =>
    planFields([pay, agree, sms], memory({ answers }), job).ask.map((entry) => entry.label);
  assert.deepEqual(asked(new Map()), []);
  assert.deepEqual(asked(new Map([['other', '4000']])), [pay.label]);
});

test('links always carry the protocol, wherever the value comes from', () => {
  const linkedin = field('LinkedIn Profile URL');
  const cases: [string, string, string][] = [
    ['LinkedIn Profile', 'linkedin.com/in/ana', 'https://linkedin.com/in/ana'],
    ['GitHub', 'www.github.com/ana', 'https://www.github.com/ana'],
    ['Portfolio *', 'ana.dev', 'https://ana.dev'],
    ['Personal site', 'ana.dev', 'https://ana.dev'],
    ['Twitter', 'x.com/ana', 'https://x.com/ana'],
    ['Website', 'https://ana.dev', 'https://ana.dev'],
    ['Website', 'http://ana.dev', 'http://ana.dev'],
    ['GitHub username', 'ana', 'ana'],
    ['Website', 'N/A', 'N/A'],
    ['Favorite framework', 'Node.js', 'Node.js'],
    ['Email', 'ana@github.com', 'ana@github.com'],
    [
      'Anything else?',
      'See github.com/ana and https://www.linkedin.com/in/ana.',
      'See https://github.com/ana and https://www.linkedin.com/in/ana.',
    ],
  ];
  for (const [label, value, expected] of cases)
    assert.equal(withProtocol(field(label), value), expected, `${label}: ${value}`);

  const saved = new Map([[answerKey(linkedin, job), 'linkedin.com/in/ana']]);
  const previous = new Map([
    ['linkedin profile url', { value: 'linkedin.com/in/ana', source: 'cv' as const }],
  ]);
  const asked = planFields([linkedin], memory(), job);
  const plans = [
    planFields([linkedin], memory({ answers: saved }), job).plan,
    planFields([linkedin], memory({ previous }), job).plan,
    useAnswers(asked.plan, asked.ask, [{ id: linkedin.id, value: 'linkedin.com/in/anaperez' }], CV),
  ];
  assert.deepEqual(
    plans.map(([entry]) => [entry?.value, entry?.source]),
    [
      ['https://linkedin.com/in/ana', 'saved'],
      ['https://linkedin.com/in/ana', 'cv'],
      ['https://linkedin.com/in/anaperez', 'cv'],
    ],
  );
  assert.equal(tookValue(linkedin, 'https://linkedin.com/in/ana', 'linkedin.com/in/ana'), true);
});

test('Easy Apply is a LinkedIn posting, opened at one fixed address', () => {
  const url = 'https://www.linkedin.com/jobs/view/4490786468/';
  assert.equal(easyApplyUrl('https://pe.linkedin.com/jobs/view/dev-at-acme-4490786468?x=1'), url);
  assert.equal(isEasyApply(url), true);
  for (const other of [null, `https://acme.test/?from=${url}`])
    assert.equal(isEasyApply(other), false);
});

test('on LinkedIn only the dialog is a form, and only Easy Apply opens it', () => {
  const url = 'https://www.linkedin.com/jobs/view/1/';
  const button = (label: string) => ({ id: label, label });
  const posting = page({ url, buttons: [button('Apply now'), button('Easy Apply')] });
  assert.equal(findApply(posting)?.label, 'Easy Apply');
  assert.equal(hasForm(posting), false);
  assert.equal(hasForm(page({ url, buttons: [button('Continue')] })), false);
  for (const label of ['Next', 'Review', 'Submit application', 'Revisar', 'Enviar solicitud'])
    assert.equal(hasForm(page({ url, modal: true, buttons: [button(label)] })), true, label);
  const safety = page({ url, modal: true, buttons: [button('Continue applying')] });
  assert.equal(hasForm(safety), false);
  assert.equal(findApply(safety)?.label, 'Continue applying');
});

test('LinkedIn contact details stay as they are, and its extras are left out', () => {
  const memory: FormMemory = {
    known: false,
    modal: true,
    notes: true,
    blanks: new Set(),
    answers: new Map(),
    previous: new Map(),
  };
  const { plan, ask } = planFields(
    [
      field('Phone country code*', {
        kind: 'choice',
        options: ['Peru (+51)'],
        value: 'Peru (+51)',
      }),
      field('Expected salary in BRL', { value: '4500' }),
      field('Follow Acme to stay up to date', { kind: 'checkbox', required: false }),
      field('Mark job as a top choice', { kind: 'checkbox', required: false }),
    ],
    memory,
    job,
  );
  assert.deepEqual(
    plan.map(({ source }) => source),
    ['cv', 'missing', 'blank', 'blank'],
  );
  assert.deepEqual(
    ask.map(({ label }) => label),
    ['Expected salary in BRL'],
  );
});

test('the daily limit and the confirmation of LinkedIn are understood', () => {
  for (const text of [
    'You’ve reached the Easy Apply application limit for today.',
    'We limit Easy Apply submissions to help each application.',
  ])
    assert.equal(reachedEasyApplyLimit(text), true, text);
  assert.equal(reachedEasyApplyLimit('Easy Apply\nUnlimited PTO. We limit meetings.'), false);
  for (const text of [
    'Your application was sent to Acme!',
    'Tu solicitud se ha enviado a Acme',
    'Sua candidatura foi enviada para Acme',
  ])
    assert.equal(confirmation('', text), text);
});
