import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CV_ROLES } from '@jobs-finder/database';
import { buildRoleCvPrompt, buildRoleCvSet } from './role-cv';

const CV = [
  'Ada Lovelace',
  'Senior Software Engineer',
  'ada@example.com',
  'Experience',
  'Acme, 2020 to 2024',
  '• Built the React design',
  'system used by six teams',
  '• Designed the PostgreSQL schema',
  'Frontend: React, TypeScript',
  'Backend: Node.js, PostgreSQL',
].join('\n');

const pieces = [
  { kind: 'name', from: 1, to: 1 },
  { kind: 'headline', from: 2, to: 2 },
  { kind: 'contact', from: 3, to: 3 },
  { kind: 'heading', from: 4, to: 4 },
  { kind: 'entry', from: 5, to: 5 },
  { kind: 'bullet', from: 6, to: 7 },
  { kind: 'bullet', from: 8, to: 8 },
  { kind: 'skills', from: 9, to: 9 },
  { kind: 'skills', from: 10, to: 10 },
];

function role(name: string, extra: object = {}) {
  return { role: name, supported: true, reason: 'why', skills: [], bullets: [], ...extra };
}

test('each role CV only reorders and drops lines of the source CV', () => {
  const { cvs, notes } = buildRoleCvSet(
    CV,
    {
      pieces,
      roles: [
        role('FRONTEND', { bullets: [6], skills: [9] }),
        role('BACKEND', { bullets: [8, 6], skills: [10] }),
        role('AI', { supported: false, reason: 'No AI work.' }),
      ],
    },
    CV_ROLES,
  );
  assert.deepEqual(
    cvs.map((cv) => cv.role),
    ['FRONTEND', 'BACKEND'],
  );
  assert.deepEqual(notes[2], { role: 'AI', supported: false, reason: 'No AI work.' });

  const [frontend, backend] = cvs;
  assert.deepEqual(frontend?.text.split('\n'), [
    'Ada Lovelace',
    'Senior Frontend Engineer',
    'ada@example.com',
    'Experience',
    'Acme, 2020 to 2024',
    'Built the React design system used by six teams',
    'Frontend: React, TypeScript',
    'Backend: Node.js, PostgreSQL',
  ]);
  assert.deepEqual(frontend?.omitted, ['Designed the PostgreSQL schema']);
  assert.deepEqual(backend?.text.split('\n').slice(5), [
    'Designed the PostgreSQL schema',
    'Built the React design system used by six teams',
    'Backend: Node.js, PostgreSQL',
    'Frontend: React, TypeScript',
  ]);
  assert.deepEqual(backend?.omitted, []);
});

test('text the model writes on its own never reaches a CV', () => {
  const { cvs } = buildRoleCvSet(
    CV,
    {
      pieces: pieces.map((piece) => ({ ...piece, text: 'Invented' })),
      roles: [role('FRONTEND', { bullets: [6, 99], skills: ['Rust'], headline: 'Invented' })],
    },
    CV_ROLES,
  );
  assert.doesNotMatch(cvs[0]?.text ?? '', /Invented|Rust/);
});

test('rejects line ranges that overlap, leave the CV or skip too much of it', () => {
  const roles = [role('FRONTEND')];
  for (const bad of [
    [
      { kind: 'name', from: 1, to: 3 },
      { kind: 'text', from: 3, to: 10 },
    ],
    [{ kind: 'text', from: 1, to: 11 }],
    [{ kind: 'text', from: 1, to: 5 }],
    null,
  ]) {
    assert.throws(
      () => buildRoleCvSet(CV, { pieces: bad, roles }, CV_ROLES),
      /did not match the CV/,
    );
  }
});

test('only the positions the candidate chose are asked for and built', () => {
  assert.match(buildRoleCvPrompt(CV, ['FRONTEND', 'AI']), /each of FRONTEND, AI, strongest/);
  const { cvs, notes } = buildRoleCvSet(
    CV,
    { pieces, roles: [role('BACKEND'), role('FRONTEND'), role('QA')] },
    ['FRONTEND', 'AI'],
  );
  assert.deepEqual(
    cvs.map((cv) => cv.role),
    ['FRONTEND'],
  );
  assert.deepEqual(
    notes.map((note) => note.role),
    ['FRONTEND'],
  );
});
