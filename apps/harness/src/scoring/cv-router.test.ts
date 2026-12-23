import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CvRole } from '@jobs-finder/database';
import { chooseCv, rolesInTitle } from './cv-router';
import type { ScorableJob, ScoringProfile } from './types';

const CVS = (['FRONTEND', 'FULLSTACK', 'BACKEND'] as const).map((role) => ({
  role,
  text: `${role} text`,
}));

function choose(
  job: { title: string; description?: string; cvRole?: CvRole },
  answer: unknown = null,
  profile: object = {},
) {
  const prompts: string[] = [];
  const router = {
    model: 'test',
    invoke: async (prompt: string) => {
      prompts.push(prompt);
      return answer;
    },
  };
  const chosen = chooseCv(
    { id: 'job', company: 'Acme', description: null, ...job } as unknown as ScorableJob,
    { roleCvs: CVS, ...profile } as unknown as ScoringProfile,
    router as never,
  );
  return { chosen, prompts };
}

test('reads the position from the title', () => {
  const cases: [string, CvRole[]][] = [
    ['Front-End Developer', ['FRONTEND']],
    ['React Engineer', ['FRONTEND']],
    ['Vue.js Developer', ['FRONTEND']],
    ['React + Node Developer', ['FULLSTACK']],
    ['Desarrollador Full Stack', ['FULLSTACK']],
    ['Fullstack Engineer (React)', ['FULLSTACK']],
    ['Node.js Developer', ['BACKEND']],
    ['React Native Developer', ['MOBILE']],
    ['AI Engineer', ['AI']],
    ['Software Engineer', []],
    ['Email Campaign Manager', []],
  ];
  for (const [title, roles] of cases) assert.deepEqual(rolesInTitle(title), roles, title);
});

test('a clear title picks the CV without a model call', async () => {
  const { chosen, prompts } = choose({ title: 'React Engineer' });
  assert.equal((await chosen)?.role, 'FRONTEND');
  assert.equal(prompts.length, 0);
});

test('an unclear title compares the description with every CV first', async () => {
  const { chosen, prompts } = choose(
    { title: 'Software Engineer', description: 'Own our Go services' },
    { role: 'BACKEND', reason: 'It asks for Go services.' },
  );
  assert.deepEqual(await chosen, {
    role: 'BACKEND',
    text: 'BACKEND text',
    reason: 'It asks for Go services.',
  });
  assert.match(prompts[0] ?? '', /Own our Go services/);
  for (const { text } of CVS) assert.ok(prompts[0]?.includes(text));
});

test('a title for a CV the user does not have also goes to the model', async () => {
  const { chosen, prompts } = choose({ title: 'AI Engineer' }, { role: 'FULLSTACK', reason: 'x' });
  assert.equal((await chosen)?.role, 'FULLSTACK');
  assert.equal(prompts.length, 1);
  await assert.rejects(choose({ title: 'AI Engineer' }, { role: 'AI', reason: 'x' }).chosen);
});

test('the user choice wins: first the one for the job, then the one for every job', async () => {
  const profile = { scoringCvRole: 'BACKEND' };
  assert.equal((await choose({ title: 'React' }, null, profile).chosen)?.role, 'BACKEND');
  const both = choose({ title: 'React', cvRole: 'FULLSTACK' }, null, profile);
  assert.equal((await both.chosen)?.role, 'FULLSTACK');
  assert.equal(both.prompts.length, 0);
});

test('without role CVs the job is scored with the profile alone', async () => {
  assert.equal(await choose({ title: 'React' }, null, { roleCvs: [] }).chosen, null);
});
