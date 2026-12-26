import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectClosedBanner, parseJobDetail } from './parser';

test('parseJobDetail keeps the paragraphs and lists, without the page buttons', () => {
  const { description } = parseJobDetail(`
    <div class="description__text description__text--rich">
      <section class="show-more-less-html">
        <div class="show-more-less-html__markup"><strong>About us</strong><br>We build tools.<ul><li>React</li><li>Node</li></ul></div>
        <button>Show more</button>
      </section>
    </div>`);
  assert.equal(description, 'About us\nWe build tools.\n- React\n- Node');
});

/** The real markup a closed guest detail page renders, trimmed to the essentials. */
const CLOSED_TOP_CARD_HTML = `
<div class="top-card-layout">
  <h1 class="top-card-layout__title">Frontend Engineer</h1>
  <figure class="closed-job closed-job__flavor topcard__flavor-row">
    <figcaption>No longer accepting applications</figcaption>
  </figure>
</div>
<div class="description__text">
  <p>We are looking for a great engineer to join our team.</p>
</div>`;

/** No banner anywhere: an ordinary, still-open posting. */
const OPEN_HTML = `
<div class="top-card-layout">
  <h1 class="top-card-layout__title">Frontend Engineer</h1>
</div>
<div class="description__text">
  <p>We are looking for a great engineer to join our team.</p>
</div>`;

/**
 * Recruiter boilerplate quoting the exact closed phrase, but only inside the description —
 * never in the top card. This is the case detectClosedBanner exists to get right: a naive
 * whole-page search would false-positive here and talk the user out of a live job.
 */
const DESCRIPTION_ONLY_PHRASE_HTML = `
<div class="top-card-layout">
  <h1 class="top-card-layout__title">Frontend Engineer</h1>
</div>
<div class="description__text">
  <p>Apply soon — once this role is no longer accepting applications, it closes for good.</p>
</div>`;

test('detectClosedBanner returns true when the banner is in the top card', () => {
  assert.equal(detectClosedBanner(CLOSED_TOP_CARD_HTML), true);
});

test('detectClosedBanner returns false when no banner is present anywhere', () => {
  assert.equal(detectClosedBanner(OPEN_HTML), false);
});

test('detectClosedBanner ignores the closed phrase when it only appears in the description', () => {
  assert.equal(detectClosedBanner(DESCRIPTION_ONLY_PHRASE_HTML), false);
});

test('parseJobDetail sets closed:true for a closed top card and still parses the description', () => {
  const detail = parseJobDetail(CLOSED_TOP_CARD_HTML);
  assert.equal(detail.closed, true);
  assert.equal(detail.description, 'We are looking for a great engineer to join our team.');
});

test('parseJobDetail sets closed:false for an open posting', () => {
  const detail = parseJobDetail(OPEN_HTML);
  assert.equal(detail.closed, false);
});
