import assert from 'node:assert/strict';
import type { AttemptField, GivenAnswers, PageSnapshot } from '@jobs-finder/database/apply-browser';
import { app, BrowserWindow, session } from 'electron';
import type { ApplyModel } from '../../harness/src/apply/model';
import { type ApplyStore, type AttemptRow, AttemptStopped } from '../../harness/src/apply/store';
import { type ApplyDeps, runAttempt, withAttention } from '../../harness/src/apply/worker';
import { createGate } from '../../harness/src/lib/gate';
import { logger } from '../../harness/src/lib/logger';
import { createApplyBrowser } from '../src/apply-browser';

const SITE = 'https://jobs.acme.test';
const CV = 'Ana Perez\nana@example.com\n+51 999 111 222\nReact';

const form = (extra = '') => `<!doctype html><title>Job</title><h1>React Engineer</h1>
<form method="post" action="${extra ? '/sent-new' : ''}" enctype="multipart/form-data">
<label>Full name * <input name="name" required></label>
<label>Email * <input name="email" type="email" required></label>
<label>Resume * <input name="resume" type="file" required></label>
<label>Notice period * <select name="notice" required><option value="">Choose</option><option value="0">Now</option><option value="1">One month</option></select></label>
<fieldset><legend>Do you need visa sponsorship? *</legend>
<label><input type="radio" name="visa" value="y" required> Yes</label>
<label><input type="radio" name="visa" value="n" required> No</label></fieldset>
<label>Nickname <input name="nick"></label>
<div style="position:absolute;left:-5000px"><label>Leave empty <input name="trap"></label></div>
${extra}
<button type="submit">Submit application</button></form>`;

const NEW_QUESTION = '<label>Favourite framework * <input name="framework" required></label>';
const EDITOR = '<label>Preferred editor * <input name="editor" required></label>';
const PAIR = 'https://pair.test';
let signedIn = false;
const posts: { path: string; values: Record<string, string>; cv: string }[] = [];

const WIZARD = 'https://wizard.test';
const wizard = `<!doctype html><h1>React Engineer</h1><form>
<label>LinkedIn <input name="linkedin"></label>
<label>Email * <input name="email" type="email" required oninput="this.form.linkedin.value = 'linkedin.com/in/ana'"></label>
<label>Resume * <input name="resume" type="file" required onchange="document.getElementById('sent').textContent = this.files[0].name; this.value = ''"></label>
<p id="sent"></p><label>Notice period * <input name="notice" required></label>
<button type="button" onclick="location.href = '/last'">Next</button></form>`;
const last = `<!doctype html><h1>React Engineer</h1><form method="post">
<label>Nickname <input name="nick"></label><label>Portfolio <input name="web"></label>
<button type="submit">Submit application</button></form>`;

const PARTS = 'https://parts.test';
const parts = `<!doctype html><title>Job</title><main></main><script>
const define = (name, html, ready) => customElements.define(name, class extends HTMLElement {
  connectedCallback() {
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = html(this);
    ready?.(root, this);
  }
});
define('x-label', () => '<slot></slot>');
define('x-input', (host) => '<label for="in"><x-label style="display:contents">' + host.getAttribute('label') + '</x-label></label><input id="in" aria-required="' + host.hasAttribute('must') + '">');
define('x-drop', () => '<label for="in">Choose a file or drop it here</label><input id="in" type="file">');
define('x-option', () => '<div role="option"><slot></slot></div>', (root, host) => {
  root.firstChild.onclick = () => host.dispatchEvent(new CustomEvent('chosen', { bubbles: true, detail: host.textContent }));
});
define('x-select', () => '<button type="button" role="combobox" aria-label="Seniority *" aria-expanded="false" aria-controls="list">Select</button><div id="list" role="listbox" hidden><x-option>Senior</x-option><x-option>Junior</x-option></div>', (root) => {
  const [button, menu] = root.children;
  const show = (open) => { menu.hidden = !open; button.setAttribute('aria-expanded', String(open)); };
  button.onclick = () => show(menu.hidden);
  button.onkeydown = (event) => event.key === 'Escape' && show(false);
  menu.addEventListener('chosen', (event) => { button.textContent = event.detail; show(false); });
});
define('x-button', () => '<button type="button"><slot></slot></button>');
define('x-sent', () => '<p>Thank you for applying!</p>');
setTimeout(() => {
  document.querySelector('main').innerHTML = '<section><h3>Easy Apply</h3><x-drop id="auto"></x-drop><button onclick="location.href = \\'/indeed\\'">Apply With Indeed</button></section><x-input id="name" label="Full name *" must></x-input><x-input id="email" label="Email *" must></x-input><x-select></x-select><section><h3>Resume</h3><x-drop id="cv"></x-drop></section><x-button id="send"><span>Submit</span></x-button>';
  document.querySelector('#send').onclick = async () => {
    const inner = (id) => document.querySelector(id).shadowRoot.querySelector('input, button');
    const data = new FormData();
    data.set('name', inner('#name').value);
    data.set('email', inner('#email').value);
    data.set('level', inner('x-select').textContent);
    data.set('auto', String(inner('#auto').files.length));
    data.set('cv', inner('#cv').files[0]);
    await fetch(location.href, { method: 'POST', body: data });
    document.querySelector('main').innerHTML = '<x-sent></x-sent>';
  };
}, 1500);
</script>`;

const LEVER = 'https://lever.test';
const lever = `<!doctype html><h1>React Engineer</h1><form method="post" enctype="multipart/form-data"><ul>
<li><div>Which location are you applying for?</div><div><select name="opportunityLocationId"><option value="">Select...</option><option value="mx">México</option><option value="pe">Peru</option></select></div></li>
<li><label>Resume/CV ✱ <input name="resume" type="file" required></label></li>
<li><label>Full name ✱ <input name="name" required></label></li>
<li><label><div>Current location ✱</div><div><input class="location-input" name="location" required><input type="hidden" name="selectedLocation"><div id="menu" style="display:none"><div class="dropdown-results"></div></div></div></label></li></ul>
<button type="submit">Submit application</button></form><script>
const input = document.querySelector('.location-input');
const picked = document.querySelector('[name=selectedLocation]');
const menu = document.querySelector('#menu');
const results = document.querySelector('.dropdown-results');
let timer;
input.addEventListener('input', () => { menu.style.display = 'flex'; });
input.addEventListener('keydown', () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    results.innerHTML = input.value ? '<div class="dropdown-location">Lima, Peru</div>' : '';
  }, 500);
});
input.addEventListener('blur', () => {
  if (menu.style.display === 'none') return;
  menu.style.display = 'none';
  results.innerHTML = input.value = picked.value = '';
});
document.addEventListener('mousedown', ({ target }) => {
  if (!target.matches('.dropdown-location')) return;
  menu.style.display = 'none';
  input.value = target.textContent;
  picked.value = JSON.stringify({ name: target.textContent });
  results.innerHTML = '';
});
</script>`;

const CUSTOM = 'https://custom.test';
const custom = `<!doctype html><style>.hide{display:none}.select2-hidden-accessible{position:absolute;width:1px;height:1px;overflow:hidden}</style>
<h1>React Engineer</h1><header><button type="button" aria-haspopup="listbox">Language</button></header>
<form method="post" enctype="multipart/form-data">
<p><label>Resume * <input name="resume" type="file" required></label></p>
<p><label>Full name * <input name="name" required></label></p>
<p><span class="single-value">Neighbour</span><label>City * <input name="city" required></label></p>
<p><label>Start day * <input name="native" type="date" required></label></p>
<p><label>Start month * <input name="month" type="month" required></label></p>
<p><label>End day * <input name="typed" placeholder="DD/MM/AAAA" required></label></p>
<p><label>Review day (M/D/YYYY) * <input name="picker" readonly></label></p>
<p><label for="enhanced">Country *</label><select id="enhanced" name="enhanced" class="select2-hidden-accessible" aria-hidden="true"><option value=""></option><option value="pe">Peru</option><option value="cl">Chile</option></select><span class="select2-container"><span role="combobox" tabindex="0">Pick</span></span></p>
<div><label for="phone">Phone *</label><div><div><div role="combobox" tabindex="0" aria-expanded="false" style="width:40px;height:20px"></div></div></div><input id="phone" name="phone" type="tel" required></div>
<p><label>Free day * <input name="calendar" readonly required placeholder="Select date"></label></p><div id="days" class="hide"></div>
<div><span>Team size *</span><div class="pick"><div class="my-select" tabindex="0">Choose one</div><div class="hide rows"><div>Small</div><div>Large</div></div></div><input type="hidden" name="size"></div>
<div><span>Contract *</span><div class="pick"><input readonly class="field" name="contract"><ul class="hide rows"><li>Full time</li><li>Part time</li></ul></div></div>
<div><span id="mode-label">Work mode *</span><div id="mode" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="mode-label mode" tabindex="0">Pick</div><input type="hidden" name="mode"></div>
<div><span>Remote? *</span><button type="button" class="answer selected" onclick="this.form.toggled.value += 'x'">Yes</button><input type="hidden" name="toggled"></div>
<button type="submit">Submit application</button></form>
<script>
for (const box of document.querySelectorAll('.pick')) {
  const [trigger, rows] = box.children;
  trigger.addEventListener('click', () => rows.classList.toggle('hide'));
  rows.addEventListener('click', ({ target }) => {
    if (trigger.name) trigger.value = target.textContent;
    else { trigger.textContent = target.textContent; document.querySelector('[name=size]').value = target.textContent; }
    rows.classList.add('hide');
  });
}
const days = document.querySelector('#days');
days.innerHTML = Array.from({ length: 31 }, (_, day) => '<span>' + (day + 1) + '</span>').join(' ');
const calendar = document.querySelector('[name=calendar]');
calendar.addEventListener('click', () => days.classList.remove('hide'));
document.addEventListener('mousedown', ({ target }) => {
  if (target !== calendar) days.classList.add('hide');
});
const mode = document.querySelector('#mode');
mode.addEventListener('mousedown', () => {
  if (mode.getAttribute('aria-expanded') === 'true') return;
  const list = document.createElement('div');
  list.innerHTML = '<div role="option">Remote</div><div role="option">Hybrid</div>';
  const close = () => { list.remove(); mode.setAttribute('aria-expanded', 'false'); };
  list.addEventListener('keydown', ({ key }) => key === 'Escape' && close());
  list.addEventListener('click', ({ target }) => {
    mode.textContent = target.textContent;
    document.querySelector('[name=mode]').value = target.textContent;
    close();
  });
  document.body.append(list);
  mode.setAttribute('aria-expanded', 'true');
});
</script>`;

const SLOW = 'https://slow.test';
const icon = '<svg width="8" height="8"><desc>No pictures here</desc></svg>';
const radio = (value: string) =>
  `<label><div role="radio" aria-checked="false" aria-labelledby="mode-label mode-${value}" tabindex="-1"><input type="radio" name="mode" value="${value}" tabindex="-1" aria-hidden="true">${icon}</div><span id="mode-${value}">${value}</span></label>`;
const slowForm = `<form id="form"><div id="one">
<label>Full name * <input name="name" required></label>
<div><span>Prefix</span><div role="listbox"><div role="option">Peru +51</div><div role="option">Chile +56</div></div></div>
<div><label for="town">Town *</label><input id="town" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="towns" required><div id="towns" role="listbox" hidden style="min-height:9px"></div></div>
<fieldset role="radiogroup" aria-labelledby="mode-label"><span id="mode-label">Remote work *</span>${radio('Yes')}${radio('No')}</fieldset>
<div class="my-dropzone">Drag your CV here *</div>
<button type="button" id="ahead">Go ahead</button></div>
<div id="two" hidden><label>Nickname * <input name="nick" required></label><button type="submit">Enviar solicitud</button></div></form>`;
const slow = `<!doctype html><title>Job</title><h1>React Engineer</h1><button id="open">Enviar solicitud</button>
<form><label>Email for job alerts <input name="alerts" type="email"></label></form>
<section id="overlay" hidden><div id="lazy">Loading</div></section><script>
const at = (id) => document.getElementById(id);
setTimeout(() => {
  at('open').onclick = () => requestAnimationFrame(() => { at('overlay').hidden = false; });
}, 1500);
let cv;
const ready = () => {
  at('lazy').innerHTML = ${JSON.stringify(slowForm)};
  const town = at('town');
  const towns = at('towns');
  const show = (open) => { towns.hidden = !open; town.setAttribute('aria-expanded', String(open)); };
  town.addEventListener('mousedown', () => show(true));
  town.addEventListener('input', () => setTimeout(() => {
    show(true);
    towns.innerHTML = '<div role="option">Lima, Peru</div>';
    towns.firstChild.onclick = () => { town.value = 'Lima, Peru'; town.dataset.chosen = 'lima'; show(false); };
  }, 300));
  town.addEventListener('keydown', ({ key }) => key === 'Escape' && show(false));
  const zone = document.querySelector('.my-dropzone');
  zone.ondragover = (event) => event.preventDefault();
  zone.ondrop = (event) => { event.preventDefault(); cv = event.dataTransfer.files[0]; };
  at('ahead').onclick = () => { at('one').hidden = true; at('two').hidden = false; };
  at('form').onsubmit = async (event) => {
    event.preventDefault();
    const data = new FormData(at('form'));
    data.set('town', town.dataset.chosen ?? '');
    data.set('cv', cv);
    await fetch('/slow', { method: 'POST', body: data });
    document.body.innerHTML = '<p>Thank you for applying!</p>';
  };
};
const watcher = new IntersectionObserver((entries) => {
  if (!entries.some((entry) => entry.isIntersecting)) return;
  watcher.disconnect();
  ready();
});
watcher.observe(at('lazy'));
</script>`;

const easyApply = `<!doctype html><body><header><input role="combobox" aria-label="Search" required></header>
<main><h1>React Engineer</h1><p>We limit our stack to React.</p><button aria-label="Easy Apply to this job">Easy Apply</button><div id="outlet"></div></main>
<script>
const root = document.getElementById('outlet').attachShadow({ mode: 'open' });
const answers = { typed: {} };
let step = 0;
let cv = null;
let escaped = false;
const resumes = Array.from({ length: 90 }, (_, index) => 'Old-' + index + '.pdf');
let chosen = resumes[0];
const steps = [
  () => '<label for="mail">Email address*</label><select id="mail"><option>Select an option</option><option selected>ana@linkedin.test</option></select>' +
    '<label for="tel">Mobile phone number*</label><input id="tel" required value="996000111">',
  () => '<p>Resume*</p>' + resumes.map((name) => '<div><button>PDF ' + name + '</button><input type="radio" name="' + name + '" aria-label="' + name + '"' + (name === chosen ? ' checked' : '') + '></div>').join('') +
    '<input type="file" hidden><button id="up">Upload resume</button>',
  () => '<div><p>Do you work with React?*</p><div id="react"><div><input type="radio" name="r" aria-label="Do you work with React?" value="y"><span>Yes</span></div><div><input type="radio" name="r" aria-label="Do you work with React?" value="n"><span>No</span></div></div></div>' +
    '<label for="english">English level*</label><select id="english" required><option>Select an option</option><option>Basic</option><option>Fluent</option></select>',
  () => '<h3>Review your application</h3><button>Edit Resume</button><p>' + chosen + '</p><input type="checkbox" id="follow" checked><label for="follow">Follow Acme to stay up to date with their page</label>',
];
const draw = () => {
  const name = step === 3 ? 'Submit application' : step === 2 ? 'Review' : 'Next';
  root.innerHTML = '<dialog><button aria-label="Dismiss">x</button><h2>Apply to Acme</h2><p>' + (step + 1) + '/4 pages</p>' + steps[step]() + '<footer>' + (step ? '<button>Back</button>' : '') + '<button id="go">' + name + '</button></footer></dialog>';
  const dialog = root.querySelector('dialog');
  dialog.showModal();
  dialog.addEventListener('keydown', ({ key }) => { if (key === 'Escape') escaped = true; });
  const file = root.querySelector('input[type=file]');
  if (file) file.onchange = () => {
    cv = file.files[0];
    setTimeout(() => { resumes.unshift(cv.name); chosen = cv.name; draw(); }, 2500);
  };
  root.getElementById('go').onclick = async () => {
    if (step === 0) answers.typed.phone = root.getElementById('tel').value;
    if (step === 0) answers.typed.email = root.getElementById('mail').value;
    if (step === 2) {
      answers.typed.react = root.querySelector('[name=r]:checked')?.value ?? '';
      answers.typed.english = root.getElementById('english').value;
    }
    if (step < 3) { step += 1; setTimeout(draw, 200); return; }
    const data = new FormData();
    for (const [key, value] of Object.entries(answers.typed)) data.set(key, value);
    data.set('follow', String(root.getElementById('follow').checked));
    data.set('escaped', String(escaped));
    data.set('resume', chosen);
    data.set('cv', cv);
    await fetch('/easy', { method: 'POST', body: data });
    root.innerHTML = '<dialog><p>Your application was sent to Acme!</p></dialog>';
    root.querySelector('dialog').showModal();
  };
};
setTimeout(() => { document.querySelector('main button').onclick = draw; }, 300);
</script>`;

async function serve(request: Request): Promise<Response> {
  const { pathname, hostname } = new URL(request.url);
  const html = (body: string) =>
    new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  if (request.method === 'POST') {
    const data = await request.formData();
    const values: Record<string, string> = {};
    let cv = '';
    for (const [name, value] of data) {
      if (typeof value === 'string') values[name] = value;
      else cv = `${value.name}:${(await value.text()).slice(0, 5)}`;
    }
    posts.push({ path: pathname, values, cv });
    return html(pathname === '/silent' ? '<p>Working…</p>' : '<h1>Thank you for applying!</h1>');
  }
  if (hostname === 'www.linkedin.com') {
    if (pathname === '/jobs/view/3' && !signedIn) return html('<h1>Sign in</h1>');
    if (/^\/jobs\/view\/[24]\/?$/.test(pathname)) return html(easyApply);
    if (pathname === '/jobs/view/5/')
      return html(
        '<button>Easy Apply</button><p>You have reached the Easy Apply limit for today.</p>',
      );
    const target = encodeURIComponent(`${SITE}/posting`);
    return html(
      `<a aria-label="Apply on company website" href="/safety/go/?url=${target}">Apply</a>`,
    );
  }
  if (pathname === '/wizard') return html(wizard);
  if (pathname === '/last') return html(last);
  if (pathname === '/posting') return html('<h1>React Engineer</h1><a href="/form">Apply now</a>');
  if (pathname === '/interested')
    return html('<h1>React Engineer</h1><a href="/oneclick">I\'m interested</a>');
  if (hostname === 'lever.test') return html(lever);
  if (hostname === 'custom.test') return html(custom);
  if (hostname === 'secret.test')
    return html(
      '<form><label>Key <input type="password" value="hunter2"></label><label>Again <input name="password" type="password" value="hunter2"></label><button>Log in</button></form>',
    );
  if (hostname === 'slow.test') return html(slow);
  if (hostname === 'parts.test') return html(parts);
  if (hostname === 'pair.test') return html(form(EDITOR));
  if (pathname === '/new') return html(form(NEW_QUESTION));
  return html(form());
}

interface Saved {
  status: AttemptRow['status'];
  message: string;
  applyUrl?: string;
  clickedBeforePost: boolean;
  fields: AttemptField[];
  given: GivenAnswers;
}

const saved = new Map<string, Saved>();
const recipes = new Map<string, { clicks: string[]; blanks: string[] }>();
const answers = new Map<string, { key: string; question: string; answer: string }>();

const store: ApplyStore = {
  recover: async () => undefined,
  queueAutomatic: async () => undefined,
  claim: async () => null,
  status: async (id) => saved.get(id)?.status ?? null,
  given: async (id) => saved.get(id)?.given ?? {},
  async change(id, change, from) {
    const row = saved.get(id);
    assert.ok(row);
    if (from ? !from.includes(row.status) : row.status === 'CANCELLED')
      throw new AttemptStopped('stopped');
    if (typeof change.status === 'string') row.status = change.status;
    if (typeof change.applyUrl === 'string') row.applyUrl = change.applyUrl;
    if (typeof change.message === 'string') row.message = change.message;
    if (change.fields) row.fields = change.fields;
    if (change.submitClickedAt) row.clickedBeforePost = !posts.some((post) => post.path === id);
  },
  blocked: async () => null,
  async submitted(row, text) {
    const entry = saved.get(row.id);
    assert.ok(entry);
    entry.status = 'SUBMITTED';
    entry.message = text;
  },
  cv: async () => ({ role: 'FRONTEND', text: CV, name: 'Ana Perez' }),
  notes: async () => null,
  memory: async (_user, site) => ({
    recipe: recipes.get(site) ?? null,
    answers: [...answers.values()],
  }),
  async remember(_user, learned, recipe) {
    for (const site of recipe?.sites ?? [])
      recipes.set(site, { clicks: recipe?.clicks ?? [], blanks: recipe?.blanks ?? [] });
    for (const answer of learned) answers.set(answer.key, answer);
  },
};

let asked = 0;
const model: ApplyModel = {
  async answer({ fields }) {
    asked += 1;
    return fields.flatMap(({ id, label }) => {
      if (/name [*✱]/iu.test(label)) return [{ id, value: 'Ana Perez' }];
      if (/applying for/i.test(label)) return [{ id, value: 'Peru' }];
      if (/current location/i.test(label)) return [{ id, value: 'Lima, Perú' }];
      if (/work with react/i.test(label)) return [{ id, value: 'Yes' }];
      if (/english/i.test(label)) return [{ id, value: 'Fluent' }];
      if (/editor/i.test(label)) return [{ id, value: 'Vim' }];
      if (/email/i.test(label)) return [{ id, value: 'ana@example.com' }];
      return [];
    });
  },
  chooseButton: async () => {
    throw new Error('the button was known');
  },
  chooseStep: async ({ buttons }) => {
    const button = buttons.find(({ label }) => label === 'Go ahead');
    if (!button) throw new Error('the step was known');
    return { id: button.id, sends: false };
  },
};

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const limit = Date.now() + 20_000;
  while (!(await check())) {
    if (Date.now() > limit) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const asks: string[] = [];
const open = () => {
  const owner = new BrowserWindow({ show: false, width: 1200, height: 900 });
  owner.showInactive();
  return { owner, browser: createApplyBrowser(owner, 'http://127.0.0.1:1', 'token') };
};
const start = (
  path: string,
  site = SITE,
  { owner, browser } = open(),
  applyUrl: string | null = null,
) => {
  let last = 0;
  const deps: ApplyDeps = {
    store: withAttention(
      store,
      { job: { title: 'React Engineer', company: 'Acme' } as AttemptRow['job'] },
      ({ attemptId }) => asks.push(attemptId),
      1_500,
    ),
    model,
    log: logger,
    findLink: async () => null,
    pollMs: 50,
    confirmMs: 1_500,
    busy: createGate(3),
    linkedIn: createGate(1),
    sending: createGate(1),
    browser: async (command, args) => {
      last += 1;
      const response = await browser.run({
        type: 'jobs-finder:apply-request',
        id: last,
        attemptId: path,
        command,
        args,
      });
      if (!response.ok) throw new Error(response.error);
      return response.result as never;
    },
  };
  saved.set(path, {
    status: 'FILLING',
    message: '',
    clickedBeforePost: false,
    fields: [],
    given: {},
  });
  const row: AttemptRow = {
    id: path,
    userId: 'u',
    jobId: path,
    status: 'QUEUED',
    automatic: false,
    applyUrl,
    fields: [],
    submitClickedAt: null,
    job: {
      title: 'React Engineer',
      company: 'Acme',
      location: 'Remote',
      description: null,
      postings: [{ sourceUrl: `${site}${path}`, applicationUrl: null }],
    },
  };
  const stop = new AbortController();
  const done = runAttempt(row, deps, stop.signal).catch((error: unknown) => {
    if (!stop.signal.aborted) throw error;
  });
  let view: Electron.WebContentsView | undefined;
  const page = (code: string): Promise<unknown> => {
    view ??= owner.contentView.children.at(-1) as Electron.WebContentsView;
    assert.ok(view);
    return view.webContents.executeJavaScript(code);
  };
  const entry = saved.get(path) as Saved;
  return { done, page, entry, stop, frame: () => browser.frame(path) };
};

async function alone(): Promise<void> {
  const first = start('/posting');
  await until(() => first.entry.status === 'NEEDS_REVIEW', 'the first review');
  assert.match(first.entry.message, /Notice period.*visa/i);
  assert.equal(posts.length, 0);
  assert.deepEqual(asks, ['/posting']);
  const shown = await first.frame();
  assert.equal(shown?.url, `${SITE}/form`);
  await until(async () => {
    const image = (await first.frame())?.image;
    return image !== undefined && image !== null && image.length > 2_000;
  }, 'a picture of the hidden page');
  assert.equal(await first.page("document.querySelector('[name=email]').value"), 'ana@example.com');
  assert.equal(await first.page("document.querySelector('[name=trap]').value"), '');
  first.entry.status = 'APPROVED';
  await until(() => first.entry.status === 'NEEDS_REVIEW', 'the refusal of an incomplete form');
  assert.equal(posts.length, 0);
  await first.page(
    "document.querySelector('[name=notice]').value = '1'; document.querySelector('[name=visa][value=n]').click();",
  );
  first.entry.status = 'APPROVED';
  await first.done;
  assert.equal(first.entry.status, 'SUBMITTED');
  assert.equal(first.entry.message, 'Thank you for applying!');
  assert.equal(first.entry.clickedBeforePost, true);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0]?.values, {
    name: 'Ana Perez',
    email: 'ana@example.com',
    notice: '1',
    visa: 'n',
    nick: '',
    trap: '',
  });
  assert.equal(posts[0]?.cv, 'Ana-Perez-CV.pdf:%PDF-');
  assert.deepEqual(recipes.get('jobs.acme.test')?.clicks, ['Apply now']);

  asked = 0;
  const second = start('/posting');
  await second.done;
  assert.equal(second.entry.status, 'SUBMITTED');
  assert.equal(asked, 0);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1], posts[0]);

  const third = start('/new');
  await until(() => third.entry.status === 'NEEDS_REVIEW', 'the new question');
  assert.match(third.entry.message, /Favourite framework/);
  third.entry.status = 'CANCELLED';
  await assert.rejects(third.done, AttemptStopped);
  assert.equal(posts.length, 2);

  const silent = start('/silent');
  await until(() => silent.entry.status === 'UNCERTAIN', 'the missing confirmation');
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(posts.length, 3);
  silent.stop.abort();
  await silent.done;

  const linkedIn = start('/jobs/view/1', 'https://www.linkedin.com');
  await linkedIn.done;
  assert.equal(linkedIn.entry.status, 'SUBMITTED');
  await new Promise((resolve) => setTimeout(resolve, 1_600));
  assert.equal(asks.includes('/jobs/view/1'), false);
  assert.equal(posts.length, 4);
  posts.pop();
  const steps = start('/wizard', WIZARD);
  await until(() => steps.entry.status === 'NEEDS_REVIEW', 'the review of the first page');
  assert.match(steps.entry.message, /Notice period/);
  assert.equal(
    await steps.page("document.querySelector('[name=linkedin]').value"),
    'https://linkedin.com/in/ana',
  );
  await steps.page("document.querySelector('[name=notice]').value = 'One month'");
  steps.entry.status = 'APPROVED';
  await until(() => steps.entry.status !== 'APPROVED', 'the second page');
  await until(() => steps.entry.status === 'NEEDS_REVIEW', 'the review of the last page');
  assert.equal(await steps.page('location.pathname'), '/last');
  assert.equal(recipes.has('wizard.test'), false);
  assert.equal(posts.length, 3);
  await steps.page("document.querySelector('[name=web]').value = 'ana.dev'");
  steps.entry.status = 'APPROVED';
  await steps.done;
  assert.equal(steps.entry.status, 'SUBMITTED');
  assert.equal(posts.length, 4);
  assert.equal(posts[3]?.values.web, 'https://ana.dev');

  asked = 0;
  const again = start('/wizard', WIZARD);
  await again.done;
  assert.equal(again.entry.status, 'SUBMITTED');
  assert.equal(asked, 0);
  assert.equal(posts.length, 5);
  assert.equal(posts[4]?.values.web, 'https://ana.dev');
}

async function together(): Promise<void> {
  const shared = open();
  const value = (name: string) => `document.querySelector('[name=${name}]').value`;
  const asking = ({ fields }: Saved): string[] =>
    fields.flatMap((field) => (field.ask ? [`${field.source} ${field.label}`] : []));
  const one = start('/pair-a', PAIR, shared);
  await until(() => one.entry.status === 'NEEDS_REVIEW', 'the first of two');
  await one.page('1');
  const two = start('/pair-b', PAIR, shared);
  await until(() => two.entry.status === 'NEEDS_REVIEW', 'the second of two');
  await two.page('1');
  assert.equal(one.entry.status, 'NEEDS_REVIEW');
  assert.equal(shared.owner.contentView.children.length, 2);
  for (const attempt of [one, two])
    await until(
      async () => ((await attempt.frame())?.image?.length ?? 0) > 2_000,
      'a picture of each browser',
    );
  const expected = [
    'missing Notice period *',
    'missing Do you need visa sponsorship? *',
    'draft Preferred editor *',
  ];
  assert.deepEqual(asking(one.entry), expected);
  assert.deepEqual(asking(two.entry), expected);

  asks.length = 0;
  one.entry.status = 'APPROVED';
  await until(() => one.entry.status === 'NEEDS_REVIEW', 'the refusal with questions left');
  assert.deepEqual(asking(one.entry), expected);
  assert.equal(
    [...answers.values()].some((entry) => entry.answer === 'Vim'),
    false,
  );
  assert.equal(posts.length, 0);
  answers.clear();

  const notice = one.entry.fields.find((field) => /notice/i.test(field.label));
  assert.deepEqual(notice?.ask?.options, ['Now', 'One month']);
  one.entry.given = {
    [notice?.ask?.id ?? '']: { question: notice?.label ?? '', value: 'One month', at: 1 },
  };
  await until(async () => (await one.page(value('notice'))) === '1', 'the answer in the page');
  await until(async () => (await two.page(value('notice'))) === '1', 'the same answer next door');
  assert.deepEqual(
    [...answers.values()].map((entry) => entry.answer),
    ['One month'],
  );
  await one.page("document.querySelector('[name=visa][value=n]').click()");
  await until(() => asking(one.entry).length === 1, 'the answer given in the page');
  assert.deepEqual(asking(one.entry), ['draft Preferred editor *']);
  assert.deepEqual(asks, ['/pair-a']);
  assert.equal(posts.length, 0);

  one.entry.status = 'APPROVED';
  await one.done;
  assert.equal(one.entry.status, 'SUBMITTED');
  await until(() => asking(two.entry).length === 0, 'what the first one taught');
  assert.equal(two.entry.status, 'NEEDS_REVIEW');
  assert.equal(posts.length, 1);
  await two.page(`${value('editor')} = 'Emacs'`);
  await until(
    () => two.entry.fields.some((field) => field.value === 'Emacs'),
    'the text typed in the page',
  );
  await two.page("document.querySelector('button').click()");
  await two.done;
  assert.equal(two.entry.status, 'SUBMITTED');
  assert.equal(posts.length, 2);
  assert.equal(posts[1]?.values.visa, 'n');
  assert.ok([...answers.values()].some((entry) => entry.answer === 'Emacs'));

  answers.clear();
  recipes.clear();
  const linkedIn = start('/jobs/view/3', 'https://www.linkedin.com', shared);
  await until(() => linkedIn.entry.status === 'NEEDS_LINK', 'the sign-in page');
  await linkedIn.page('1');
  signedIn = true;
  await session.fromPartition('persist:apply').cookies.set({
    url: 'https://www.linkedin.com',
    name: 'li_at',
    value: 'x',
    secure: true,
  });
  await until(() => linkedIn.entry.status === 'NEEDS_REVIEW', 'the form after signing in');

  const old = linkedIn.entry.fields.find((field) => /notice/i.test(field.label));
  await linkedIn.page('location.reload()');
  await new Promise((resolve) => setTimeout(resolve, 500));
  linkedIn.entry.given = {
    [old?.ask?.id ?? '']: { question: old?.label ?? '', value: 'Now', at: 2 },
  };
  await until(
    async () => (await linkedIn.page(value('notice')).catch(() => '')) === '0',
    'the answer after a reload',
  );
  linkedIn.stop.abort();
  await linkedIn.done;
}

async function easy(): Promise<void> {
  const linkedIn = 'https://www.linkedin.com';
  await session.fromPartition('persist:apply').cookies.set({
    url: linkedIn,
    name: 'li_at',
    value: 'x',
    secure: true,
  });
  const found = start('/jobs/view/2', linkedIn);
  await assert.rejects(found.done, AttemptStopped);
  assert.equal(found.entry.status, 'QUEUED');
  assert.equal(found.entry.applyUrl, `${linkedIn}/jobs/view/2/`);

  const turn = start('/jobs/view/2', linkedIn, open(), `${linkedIn}/jobs/view/2/`);
  const pages: string[][] = [];
  const review = async (): Promise<void> => {
    await until(() => turn.entry.status !== 'APPROVED', 'the page to move');
    await until(() => turn.entry.status === 'NEEDS_REVIEW', `the review of page ${pages.length}`);
    pages.push(turn.entry.fields.map(({ label, value }) => `${label}: ${value}`));
  };
  for (let page = 0; page < 4; page += 1) {
    await review();
    assert.equal(posts.length, 0);
    turn.entry.status = 'APPROVED';
  }
  await turn.done;
  assert.equal(turn.entry.status, 'SUBMITTED');
  assert.equal(turn.entry.message, 'Your application was sent to Acme!');
  assert.deepEqual(pages[0], [
    'Email address*: ana@linkedin.test',
    'Mobile phone number*: 996000111',
  ]);
  assert.deepEqual(pages[2]?.slice(-2), [
    'Do you work with React?*: Yes',
    'English level*: Fluent',
  ]);
  const sent = {
    phone: '996000111',
    email: 'ana@linkedin.test',
    react: 'y',
    english: 'Fluent',
    follow: 'false',
    escaped: 'false',
    resume: 'Ana-Perez-Acme-CV.pdf',
  };
  assert.deepEqual(posts, [{ path: '/easy', values: sent, cv: 'Ana-Perez-Acme-CV.pdf:%PDF-' }]);

  asked = 0;
  const alone = start('/jobs/view/4', linkedIn, open(), `${linkedIn}/jobs/view/4/`);
  await alone.done;
  assert.equal(alone.entry.status, 'SUBMITTED');
  assert.equal(asked, 0);
  assert.deepEqual(posts[1]?.values, sent);

  const limit = start('/jobs/view/5', linkedIn, open(), `${linkedIn}/jobs/view/5/`);
  await assert.rejects(limit.done, { name: 'EasyApplyLimit' });
  assert.equal(posts.length, 2);
}

async function components(): Promise<void> {
  const attempt = start('/interested', PARTS);
  await until(() => attempt.entry.status === 'NEEDS_REVIEW', 'the form made of components');
  assert.equal(await attempt.page('location.pathname'), '/oneclick');
  const level = attempt.entry.fields.find((field) => /seniority/i.test(field.label));
  assert.deepEqual(level?.ask?.options, ['Senior', 'Junior']);
  assert.equal(level?.source, 'missing');
  attempt.entry.given = {
    [level?.ask?.id ?? '']: { question: level?.label ?? '', value: 'Senior', at: 1 },
  };
  await until(
    () => attempt.entry.fields.every((field) => field.source !== 'missing'),
    'the answer in the custom list',
  );
  attempt.entry.status = 'APPROVED';
  await attempt.done;
  assert.equal(attempt.entry.status, 'SUBMITTED');
  assert.equal(attempt.entry.message, 'Thank you for applying!');
  assert.deepEqual(posts, [
    {
      path: '/oneclick',
      values: { name: 'Ana Perez', email: 'ana@example.com', level: 'Senior', auto: '0' },
      cv: 'Ana-Perez-CV.pdf:%PDF-',
    },
  ]);
  assert.deepEqual(recipes.get('parts.test')?.clicks, ["I'm interested"]);
}

async function lists(): Promise<void> {
  recipes.set('lever.test', {
    clicks: [],
    blanks: ['choice:which location are you applying for'],
  });
  const attempt = start('/apply', LEVER);
  await until(() => attempt.entry.status === 'NEEDS_REVIEW', 'the form with lists');
  assert.deepEqual(
    attempt.entry.fields.filter((field) => field.source === 'missing'),
    [],
  );
  attempt.entry.status = 'APPROVED';
  await attempt.done;
  assert.equal(attempt.entry.status, 'SUBMITTED');
  assert.deepEqual(
    posts.map((post) => post.values),
    [
      {
        opportunityLocationId: 'pe',
        name: 'Ana Perez',
        location: 'Lima, Peru',
        selectedLocation: '{"name":"Lima, Peru"}',
      },
    ],
  );
}

async function customFields(): Promise<void> {
  const attempt = start('/custom', CUSTOM);
  await until(() => attempt.entry.status === 'NEEDS_REVIEW', 'the form with custom fields');
  const asked = () =>
    attempt.entry.fields
      .filter((field) => field.source === 'missing')
      .map(({ label, ask }) => [label, ask?.kind, ask?.options]);
  assert.deepEqual(asked(), [
    ['City *', 'lookup', []],
    ['Start day *', 'date', []],
    ['Start month *', 'date', []],
    ['End day *', 'date', []],
    ['Review day (M/D/YYYY) *', 'date', []],
    ['Country *', 'choice', ['Peru', 'Chile']],
    ['Phone *', 'text', []],
    ['Free day *', 'date', []],
    ['Team size *', 'choice', ['Small', 'Large']],
    ['Contract *', 'choice', ['Full time', 'Part time']],
    ['Work mode *', 'choice', ['Remote', 'Hybrid']],
  ]);
  assert.equal(await attempt.page("document.querySelector('#days').className"), 'hide');
  const values: Record<string, string> = {
    Phone: '+51 999 111 222',
    date: '2027-03-09',
    City: 'Lima',
    Country: 'Chile',
    Team: 'Large',
    Contract: 'Part time',
    Work: 'Hybrid',
  };
  attempt.entry.given = Object.fromEntries(
    attempt.entry.fields.flatMap(({ label, ask }) =>
      ask
        ? [
            [
              ask.id,
              {
                question: label,
                value: values[ask.kind] ?? values[label.split(' ')[0] ?? ''] ?? '',
                at: 1,
              },
            ],
          ]
        : [],
    ),
  );
  await until(() => asked().length === 1, 'the answers in the custom fields');
  assert.deepEqual(asked(), [['Free day *', 'date', []]]);
  await attempt.page("document.querySelector('[name=calendar]').value = 'March 9'");
  await until(() => asked().length === 0, 'the day chosen in the page');
  attempt.entry.status = 'APPROVED';
  await attempt.done;
  assert.equal(attempt.entry.status, 'SUBMITTED');
  assert.deepEqual(posts[0]?.values, {
    name: 'Ana Perez',
    city: 'Lima',
    native: '2027-03-09',
    month: '2027-03',
    typed: '09/03/2027',
    picker: '3/9/2027',
    enhanced: 'cl',
    phone: '+51 999 111 222',
    calendar: 'March 9',
    size: 'Large',
    contract: 'Part time',
    mode: 'Hybrid',
    toggled: '',
  });
}

async function slowPage(): Promise<void> {
  const attempt = start('/slow', SLOW);
  await until(() => attempt.entry.status === 'NEEDS_REVIEW', 'the form that opens late');
  const asked = attempt.entry.fields.map(({ label, ask }) => [label, ask?.kind, ask?.options]);
  assert.deepEqual(asked, [
    ['Full name *', undefined, undefined],
    ['Town *', 'lookup', []],
    ['Remote work *', 'choice', ['Yes', 'No']],
    ['Drag your CV here *', undefined, undefined],
  ]);
  attempt.entry.given = Object.fromEntries(
    attempt.entry.fields.flatMap(({ label, ask }) =>
      ask && ask.kind !== 'text'
        ? [[ask.id, { question: label, value: ask.kind === 'lookup' ? 'Lima, Peru' : 'No', at: 1 }]]
        : [],
    ),
  );
  await until(
    () => attempt.entry.fields.every((field) => field.source !== 'missing'),
    'the answers in the late form',
  );
  attempt.entry.status = 'APPROVED';
  await until(() => attempt.entry.fields.some(({ label }) => /nick/i.test(label)), 'the last step');
  assert.equal(posts.length, 0);
  await until(() => attempt.entry.status === 'NEEDS_REVIEW', 'the review of the last step');
  await attempt.page("document.querySelector('[name=nick]').value = 'ana'");
  attempt.entry.status = 'APPROVED';
  await attempt.done;
  assert.equal(attempt.entry.status, 'SUBMITTED');
  assert.deepEqual(posts, [
    {
      path: '/slow',
      values: { name: 'Ana Perez', mode: 'No', nick: 'ana', town: 'lima' },
      cv: 'Ana-Perez-CV.pdf:%PDF-',
    },
  ]);
  assert.deepEqual(recipes.get('slow.test')?.clicks, ['Enviar solicitud']);
}

async function secrets(): Promise<void> {
  const { owner, browser } = open();
  const ask = async (command: string, args: object) => {
    const response = await browser.run({
      type: 'jobs-finder:apply-request',
      id: 1,
      attemptId: 'secret',
      command: command as 'open',
      args,
    });
    assert.ok(response.ok);
    return response.result as PageSnapshot;
  };
  await ask('open', { url: 'https://secret.test/' });
  const read = async () =>
    (await ask('snapshot', {})).fields.map(({ kind, value }) => [kind, value]);
  assert.deepEqual(await read(), [
    ['password', ''],
    ['password', ''],
  ]);
  const view = owner.contentView.children.at(-1) as Electron.WebContentsView;
  await view.webContents.executeJavaScript(
    "for (const input of document.querySelectorAll('input')) input.type = 'text'",
  );
  assert.deepEqual(await read(), [
    ['password', ''],
    ['password', ''],
  ]);
  assert.equal(JSON.stringify(await ask('state', {})).includes('hunter2'), false);
}

app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.on('window-all-closed', () => undefined);
app
  .whenReady()
  .then(() => {
    session.fromPartition('persist:apply').protocol.handle('https', serve);
    globalThis.fetch = async () =>
      new Response('<!doctype html><h1>Ana Perez</h1>', {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    if (process.argv.includes('--custom')) return customFields();
    if (process.argv.includes('--easy')) return easy();
    if (process.argv.includes('--secrets')) return secrets();
    if (process.argv.includes('--slow')) return slowPage();
    if (process.argv.includes('--lists')) return lists();
    if (process.argv.includes('--components')) return components();
    return process.argv.includes('--together') ? together() : alone();
  })
  .then(() => app.exit(0))
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    app.exit(1);
  });
