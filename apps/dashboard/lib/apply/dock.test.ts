import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApplicationStatus } from '@jobs-finder/database';
import { activeApplications, clampDockWidth, justFinished, openQuestions } from './dock';
import type { ApplicationView } from './types';

const item = (id: string, status: ApplicationStatus, browserOpen = false): ApplicationView => ({
  id,
  jobId: id,
  title: id,
  company: 'Acme',
  status,
  browserOpen,
  readyToSend: false,
  message: null,
  confirmation: null,
  fields: [],
  createdAt: '2026-12-23T00:00:00.000Z',
});

test('the panel leaves room for itself and for the factory', () => {
  assert.equal(clampDockWidth(100, 1600), 420);
  assert.equal(clampDockWidth(700, 1600), 700);
  assert.equal(clampDockWidth(5_000, 1600), 1120);
  assert.equal(clampDockWidth(700, 800), 420);
});

test('the preview shows the open browser first, then what waits for the user', () => {
  const items = [
    item('queued', 'QUEUED'),
    item('sent', 'SUBMITTED'),
    item('parked', 'NEEDS_REVIEW'),
    item('filling', 'FILLING', true),
  ];
  assert.deepEqual(
    activeApplications(items).map((entry) => entry.id),
    ['filling', 'parked', 'queued'],
  );
});

test('an application is announced once, when it ends', () => {
  const before = [item('a', 'SUBMITTING'), item('b', 'FAILED')];
  const now = [item('a', 'SUBMITTED'), item('b', 'FAILED'), item('c', 'FAILED')];
  assert.deepEqual(
    justFinished(before, now).map((entry) => entry.id),
    ['a'],
  );
  assert.deepEqual(justFinished(now, now), []);
});

test('questions disappear when answered and return when the page refuses the answer', () => {
  const question = (id: string, source: 'missing' | 'draft', refused = 0) => ({
    label: id,
    required: true,
    value: '',
    source,
    ask: { id, kind: 'text' as const, options: [], refused },
  });
  const waiting = {
    ...item('a', 'NEEDS_REVIEW', true),
    fields: [question('draft', 'draft'), question('pay', 'missing')],
  };
  const names = (view: ApplicationView, sent = new Map<string, number>()) =>
    openQuestions(view, sent).map((field) => field.label);
  assert.deepEqual(names(waiting), ['pay', 'draft']);
  assert.deepEqual(names(waiting, new Map([['pay', 0]])), ['draft']);
  const refused = { ...waiting, fields: [question('pay', 'missing', 1)] };
  assert.deepEqual(names(refused, new Map([['pay', 0]])), ['pay']);
  assert.deepEqual(names({ ...waiting, browserOpen: false }), []);
});
