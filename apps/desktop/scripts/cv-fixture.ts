import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createLocalClient, startLocalDatabase } from '@jobs-finder/database/local';

const title = 'Synthetic Rust Developer';
const company = 'Fixture Labs';

const applyPage = 'https://127.0.0.1:1/apply';

export const missingSkill = 'shadcn/ui';
export const fixtureModel = 'fixture-fast';
export const frontendCv =
  '<h1>Synthetic Candidate</h1><p><strong>Senior Frontend Engineer</strong></p><h2>Experience</h2><h3>Example Labs, 2020 to 2024</h3><ul><li>Built React interfaces.</li></ul><p>React, Rust</p>';

const cvHtml = `<h1>Synthetic Candidate</h1><p>Senior Software Engineer</p><h2>Experience</h2>
<h3>Example Labs, 2020 to 2024</h3><ul><li>Built React interfaces.</li>
<li>Designed Rust services.</li></ul><p>React, Rust</p>`;

const kinds = ['name', 'headline', 'heading', 'entry', 'bullet', 'bullet', 'skills'];
const responses = {
  models: {
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: 'models-1',
      response: {
        claude_code_version: '1.0.0',
        models: [
          {
            value: fixtureModel,
            displayName: 'Fixture Fast',
            supportedEffortLevels: ['low', 'high'],
          },
          { value: 'fixture-cv', displayName: 'Fixture CV', supportedEffortLevels: ['medium'] },
        ],
      },
    },
  },
  roles: {
    structured_output: {
      pieces: kinds.map((kind, index) => ({ kind, from: index + 1, to: index + 1 })),
      roles: [
        { role: 'FRONTEND', supported: true, reason: 'React work.', skills: [7], bullets: [5] },
        { role: 'BACKEND', supported: true, reason: 'Rust work.', skills: [7], bullets: [6] },
        { role: 'QA', supported: true, reason: 'Test work.', skills: [7], bullets: [5] },
        { role: 'DEVOPS', supported: true, reason: 'Rust work.', skills: [7], bullets: [6] },
        { role: 'AI', supported: false, reason: 'No AI work.', skills: [], bullets: [] },
      ],
    },
  },
  covered: { structured_output: { skills: [{ number: 1, covered: false }] } },
  profile: {
    structured_output: {
      name: 'Synthetic Candidate',
      summary: null,
      yearsExperience: 4,
      preferredRoles: [],
      preferredLocations: [],
      workModes: [],
      languages: [],
      skills: [{ category: 'frontend', names: ['React'] }],
      salaryMin: null,
      salaryCurrency: null,
      distilled: {
        skills: [],
        highlights: [],
        fundamentals: [],
        domains: [],
        seniority: 'SENIOR',
        leadership: null,
      },
    },
  },
};

export const openJob = `document.querySelector('button[aria-label="Open ${title}, ${company}"]')`;
export async function seedOffer(userDataDir: string) {
  const db = await startLocalDatabase({ userDataDir });
  try {
    assert.equal(db.freshInstall, false);
    const client = createLocalClient(db.databaseUrl);
    try {
      const profile = await client.candidateProfile.findFirstOrThrow({
        where: { userId: db.user.id, isActive: true },
      });
      const job = await client.job.create({
        data: {
          title,
          company,
          technologies: ['Rust'],
          livenessCheckedAt: new Date(),
          postings: {
            create: {
              source: 'SOMEWHERE',
              externalJobId: 'synthetic',
              sourceUrl: applyPage,
              isPrimary: true,
            },
          },
          scores: {
            create: {
              candidateProfileId: profile.id,
              score: 90,
              decision: 'PASS',
              reason: 'Rust work.',
              provider: 'claude-local',
              model: fixtureModel,
              promptVersion: 'fixture',
              cvRole: 'FRONTEND',
              missingSkills: [missingSkill],
            },
          },
          userJobs: {
            create: { userId: db.user.id, status: 'PASSED', score: 90, decision: 'PASS' },
          },
        },
        include: { scores: true, userJobs: true },
      });
      await client.userJob.update({
        where: { id: job.userJobs[0]?.id },
        data: { currentScoreId: job.scores[0]?.id },
      });
    } finally {
      await client.$disconnect();
    }
  } finally {
    await db.stop();
  }
}

export async function syntheticCv(base: string, newer = false) {
  const path = join(base, newer ? 'newer.html' : 'systems.html');
  await writeFile(path, newer ? cvHtml.replace('Rust services', 'Rust platforms') : cvHtml);
  return path;
}

export async function isolateClis(base: string, env: Record<string, string>) {
  const bin = join(base, 'bin');
  await mkdir(bin);
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'PATH') delete env[key];
  }
  env.PATH = bin;
  if (process.platform !== 'win32') return;
  const windows = process.env.SystemRoot;
  assert.ok(windows);
  env.PATH = `${bin};${join(windows, 'System32')}`;
  const compiler = join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const source = `using System;
using System.IO;
class Fixture {
  static int Main(string[] args) {
    if (args.Length == 1 && args[0] == "--version") {
      Console.WriteLine("1.0.0 synthetic");
      return 0;
    }
    if (AppDomain.CurrentDomain.FriendlyName != "claude.exe") return 1;
    string dir = AppDomain.CurrentDomain.BaseDirectory;
    string input = Console.In.ReadToEnd();
    string name = "profile";
    if (Array.IndexOf(args, "--input-format") >= 0) name = "models";
    else {
      int model = Array.IndexOf(args, "--model");
      if (model < 0 || args[model + 1] != "${fixtureModel}") return 2;
      if (!input.Contains("Built React interfaces.")) return 3;
      if (input.Contains("numbered lines")) name = "roles";
      if (input.Contains("numbered skill")) name = "covered";
    }
    Console.WriteLine(File.ReadAllText(Path.Combine(dir, name + ".json")));
    return 0;
  }
}`;
  await writeFile(join(bin, 'fixture.cs'), source);
  for (const [name, response] of Object.entries(responses)) {
    await writeFile(join(bin, `${name}.json`), JSON.stringify(response));
  }
  execFileSync(compiler, ['/nologo', '/out:claude.exe', 'fixture.cs'], {
    cwd: bin,
    env,
    windowsHide: true,
    timeout: 30_000,
  });
  await copyFile(join(bin, 'claude.exe'), join(bin, 'codex.exe'));
}
