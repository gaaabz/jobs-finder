import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blockText, type CvSkill, type RoleCvBlock, withSkills } from './role-cv';

const block = (kind: RoleCvBlock['kind'], text: string): RoleCvBlock => ({
  kind,
  runs: [{ text }],
});
const cvOf = (blocks: RoleCvBlock[]) => ({
  role: 'FRONTEND' as const,
  blocks,
  text: blocks.map(blockText).join('\n'),
});
const skill = (name: string, over: Partial<CvSkill> = {}): CvSkill => ({
  name,
  status: 'IN_CV',
  roles: ['FRONTEND'],
  entry: null,
  detail: null,
  ...over,
});

const cv = cvOf([
  block('h1', 'Ada'),
  block('h2', 'Technical Skills'),
  block('p', 'React, TypeScript'),
  block('h2', 'Experience'),
  block('h3', 'Acme, 2022 to 2024'),
  block('li', 'Built the store.'),
  block('p', 'Remote'),
  block('h4', 'Checkout'),
  block('li', 'Rewrote payments.'),
  block('h3', 'Globex, 2020 to 2022'),
]);

test('skills go to the skills section and the line to its job, above its projects', () => {
  const result = withSkills(cv, [
    skill('shadcn/ui', { entry: 'Acme, 2022 to 2024', detail: 'Moved the UI to shadcn/ui.' }),
    skill('Zod'),
  ]);
  assert.deepEqual(result.text.split('\n'), [
    'Ada',
    'Technical Skills',
    'React, TypeScript',
    'shadcn/ui, Zod',
    'Experience',
    'Acme, 2022 to 2024',
    'Built the store.',
    'Moved the UI to shadcn/ui.',
    'Remote',
    'Checkout',
    'Rewrote payments.',
    'Globex, 2020 to 2022',
  ]);
  assert.equal(cv.blocks.length, 10, 'the uploaded CV is never changed');
});

test('a CV without a skills section gets one', () => {
  const result = withSkills(cvOf([block('h1', 'Ada')]), [skill('C++')]);
  assert.equal(result.text, 'Ada\nSkills\nC++');
});

test('a skill the CV already names is not repeated, but its line is added', () => {
  const result = withSkills(cv, [
    skill('react', { entry: 'Globex, 2020 to 2022', detail: 'Led the React migration.' }),
  ]);
  assert.equal(result.text, `${cv.text}\nLed the React migration.`);
});

test('only skills the user put in this CV are written', () => {
  const others = [
    skill('A', { status: 'SAVED' }),
    skill('B', { status: 'ASK' }),
    skill('C', { status: 'COVERED' }),
    skill('D', { roles: ['BACKEND'] }),
  ];
  assert.equal(withSkills(cv, others), cv);
});
