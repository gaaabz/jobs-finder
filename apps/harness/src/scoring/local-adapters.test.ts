import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { CandidateProfile } from '@jobs-finder/database';
import { buildLocalClaudeArgs, LocalClaudeInvoker } from './local-claude';
import { buildLocalCodexArgs, CODEX_DISABLED_FEATURES, LocalCodexInvoker } from './local-codex';
import { LocalCliScorer } from './local-scorer';
import { RESPONSE_SCHEMA } from './prompt';
import type { ScorableJob } from './types';
import { QuotaExhaustedError, ScoringInterruptedError } from './types';

const dir = mkdtempSync(join(tmpdir(), 'jf-local-adapters-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const profile = {
  name: 'Ada',
  summary: null,
  yearsExperience: 5,
  preferredRoles: ['Frontend Engineer'],
  preferredLocations: [],
  workModes: [],
  languages: [],
  salaryMin: null,
  salaryCurrency: null,
} as unknown as CandidateProfile;

function job(id: string): ScorableJob {
  return {
    id,
    title: 'Frontend Engineer',
    company: 'Acme',
    location: null,
    description: null,
    workMode: null,
    seniority: null,
    employmentType: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
  };
}

function script(name: string, source: string): string {
  const path = join(dir, name);
  writeFileSync(path, source, 'utf8');
  return path;
}

const RESULT_BODY = (keyExpr: string) =>
  `({key:${keyExpr},score:80,decision:'PASS',reason:'ok',reasonCategory:null,breakdown:{skills:80,experience:80,remote:null,salary:null},matchingSkills:['TS'],missingSkills:[],summary:'s'})`;

const FAKE_CLAUDE = script(
  'fake-claude.mjs',
  `import {writeFileSync} from 'node:fs';
let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{
const key=/<<<JOB key="([^"]+)">>>/.exec(d)?.[1]??'none';
if(process.env.FAKE_RECORD)writeFileSync(process.env.FAKE_RECORD,JSON.stringify({argv:process.argv.slice(2),env:Object.keys(process.env),cwd:process.cwd(),stdinHasJob:d.includes('<<<JOB'),stdinLen:d.length}));
if(process.env.FAKE_MODE==='quota'){process.stdout.write(JSON.stringify({is_error:true,result:'Claude usage limit reached'}));process.exit(0)}
if(process.env.FAKE_MODE==='garbage'){process.stdout.write('not json');process.exit(0)}
if(process.env.FAKE_MODE==='exit'){process.stderr.write('kaput');process.exit(2)}
if(process.env.FAKE_MODE==='fail-key'&&key==='bad'){process.stderr.write('kaput');process.exit(2)}
if(process.env.FAKE_MODE==='noresults'){process.stdout.write(JSON.stringify({structured_output:{}}));process.exit(0)}
process.stdout.write(JSON.stringify({is_error:false,structured_output:{results:[${RESULT_BODY('key')}]}}));
});`,
);

const FAKE_CODEX = script(
  'fake-codex.mjs',
  `import {writeFileSync,readFileSync} from 'node:fs';
const a=process.argv.slice(2);
const at=f=>a[a.indexOf(f)+1];
let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{
const key=/<<<JOB key="([^"]+)">>>/.exec(d)?.[1]??'none';
if(process.env.FAKE_RECORD)writeFileSync(process.env.FAKE_RECORD,JSON.stringify({argv:a,env:Object.keys(process.env),cwd:process.cwd(),schema:JSON.parse(readFileSync(at('--output-schema'),'utf8')),stdin:d}));
if(process.env.FAKE_MODE==='quota'){process.stderr.write("You've hit your usage limit");process.exit(1)}
if(process.env.FAKE_MODE==='nofile'){process.exit(0)}
if(process.env.FAKE_MODE==='garbage'){writeFileSync(at('--output-last-message'),'sure! here you go');process.exit(0)}
writeFileSync(at('--output-last-message'),JSON.stringify({results:[${RESULT_BODY('key')}]}));
});`,
);

async function withEnv<T>(vars: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const previous: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(vars)) {
    previous[name] = process.env[name];
    process.env[name] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

interface FakeOptions {
  mode?: string;
  record?: string;
  timeoutMs?: number;
  tempRoot?: string;
  model?: string;
}

function fakeEnv(options: FakeOptions): Record<string, string> {
  const extra: Record<string, string> = {};
  if (options.mode) extra.FAKE_MODE = options.mode;
  if (options.record) extra.FAKE_RECORD = options.record;
  return extra;
}

const unusedRouter = {
  model: 'router',
  invoke: async () => assert.fail('no CV choice is needed here'),
};

function claudeScorer(options: FakeOptions = {}, script = FAKE_CLAUDE): LocalCliScorer {
  return new LocalCliScorer({
    provider: 'claude-local',
    router: unusedRouter,
    invoker: new LocalClaudeInvoker({
      binary: process.execPath,
      binaryArgs: [script],
      timeoutMs: options.timeoutMs ?? 10_000,
      extraEnv: fakeEnv(options),
      tempRoot: options.tempRoot,
    }),
    concurrency: 1,
  });
}

function codexScorer(options: FakeOptions = {}): LocalCliScorer {
  return new LocalCliScorer({
    provider: 'codex-local',
    router: unusedRouter,
    invoker: new LocalCodexInvoker({
      binary: process.execPath,
      binaryArgs: [FAKE_CODEX],
      model: options.model,
      extraEnv: fakeEnv(options),
      tempRoot: options.tempRoot,
    }),
  });
}

function emptyTempRoot(name: string): string {
  return mkdtempSync(join(dir, `${name}-`));
}

test('claude args keep the isolation flags and add no-session-persistence, never --bare', () => {
  const args = buildLocalClaudeArgs('haiku');
  for (const flag of [
    '-p',
    '--tools',
    '--setting-sources',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-session-persistence',
  ]) {
    assert.ok(args.includes(flag), flag);
  }
  assert.ok(!args.includes('--bare'));
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.equal(args[args.indexOf('--model') + 1], 'haiku');
  assert.equal(args[args.indexOf('--output-format') + 1], 'json');
});

const CODEX_PATHS = { workDir: '/w', schemaPath: '/s.json', outputPath: '/o.json' };

function disabledFeatures(args: string[]): string[] {
  return args.flatMap((arg, index) => (arg === '--disable' ? [args[index + 1] ?? ''] : []));
}

test('codex args are non-interactive, read-only, ephemeral, read the prompt from stdin and take the model only when given', () => {
  const args = buildLocalCodexArgs(CODEX_PATHS);
  assert.equal(args[0], 'exec');
  for (const flag of [
    '--ephemeral',
    '--ignore-user-config',
    '--ignore-rules',
    '--skip-git-repo-check',
  ]) {
    assert.ok(args.includes(flag), flag);
  }
  assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
  assert.equal(args[args.indexOf('--output-schema') + 1], '/s.json');
  assert.equal(args[args.indexOf('--output-last-message') + 1], '/o.json');
  assert.equal(args.at(-1), '-');
  assert.ok(!args.includes('--model'));
  assert.ok(!args.includes('--dangerously-bypass-approvals-and-sandbox'));
  const withModel = buildLocalCodexArgs(CODEX_PATHS, 'gpt-x');
  assert.equal(withModel[withModel.indexOf('--model') + 1], 'gpt-x');
});

test('codex args disable the shell, unified exec, file viewing, hooks, plugins and every other tool surface', () => {
  const disabled = disabledFeatures(buildLocalCodexArgs(CODEX_PATHS));
  for (const feature of [
    'shell_tool',
    'unified_exec',
    'view_image',
    'hooks',
    'plugins',
    'apps',
    'browser_use',
    'computer_use',
    'image_generation',
    'goals',
    'multi_agent',
    'code_mode_host',
  ]) {
    assert.ok(disabled.includes(feature), feature);
  }
  assert.deepEqual(disabled, [...CODEX_DISABLED_FEATURES]);
  assert.equal(new Set(disabled).size, disabled.length);
});

test('codex args never ask a human for approval, turn analytics off and keep extra args before the stdin marker', () => {
  const args = buildLocalCodexArgs(CODEX_PATHS, undefined, ['-c', 'x=1']);
  assert.ok(args.join(' ').includes('approval_policy="never"'));
  assert.ok(args.includes('analytics.enabled=false'));
  assert.ok(args.indexOf('x=1') < args.lastIndexOf('-'));
  assert.equal(args.at(-1), '-');
  assert.ok(!buildLocalCodexArgs(CODEX_PATHS).includes('x=1'));
});

test('claude scorer returns validated verdicts, keeps credentials and unrelated env out and the prompt on stdin', async () => {
  const record = join(dir, 'claude-record.json');
  const results = await withEnv(
    {
      ANTHROPIC_API_KEY: 'k',
      CLAUDE_CODE_OAUTH_TOKEN: 't',
      OPENAI_API_KEY: 'o',
      GITHUB_TOKEN: 'g',
      DATABASE_URL: 'postgres://secret',
    },
    () => claudeScorer({ record }).scoreBatch([job('j1')], profile),
  );
  assert.equal(results.length, 1);
  assert.equal(results[0]?.jobId, 'j1');
  assert.equal(results[0]?.score, 80);
  assert.deepEqual(results[0]?.matchingSkills, ['TS']);
  const seen = JSON.parse(readFileSync(record, 'utf8')) as {
    argv: string[];
    env: string[];
    stdinHasJob: boolean;
    cwd: string;
  };
  assert.ok(seen.stdinHasJob);
  assert.ok(!seen.argv.some((arg) => arg.includes('<<<JOB')));
  for (const key of [
    'ANTHROPIC_API_KEY',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'OPENAI_API_KEY',
    'GITHUB_TOKEN',
    'DATABASE_URL',
  ]) {
    assert.ok(!seen.env.includes(key), key);
  }
  assert.ok(seen.env.includes('MAX_THINKING_TOKENS'));
  assert.ok(seen.cwd.includes('jobs-finder-local-claude-'));
});

test('claude scorer maps usage limit to QuotaExhaustedError carrying partial results', async () => {
  await assert.rejects(
    claudeScorer({ mode: 'quota' }).scoreBatch([job('j1')], profile),
    (error) => {
      assert.ok(error instanceof QuotaExhaustedError);
      assert.deepEqual(error.partialResults, []);
      return true;
    },
  );
});

test('claude scorer rejects invalid output as ScoringInterruptedError and keeps earlier verdicts', async () => {
  for (const mode of ['garbage', 'exit', 'noresults']) {
    await assert.rejects(
      claudeScorer({ mode }).scoreBatch([job('j1')], profile),
      ScoringInterruptedError,
      mode,
    );
  }
  await assert.rejects(
    claudeScorer({ mode: 'fail-key' }).scoreBatch([job('good'), job('bad'), job('never')], profile),
    (error) => {
      assert.ok(error instanceof ScoringInterruptedError);
      assert.deepEqual(
        error.partialResults.map((r) => r.jobId),
        ['good'],
      );
      return true;
    },
  );
});

test('claude scorer times out a hung CLI', async () => {
  const hang = script('hang-claude.mjs', 'setInterval(()=>{},1000);');
  await assert.rejects(
    claudeScorer({ timeoutMs: 200 }, hang).scoreBatch([job('j1')], profile),
    /timed out after 200ms/,
  );
});

test('claude scorer aborts through the signal', async () => {
  const hang = script('hang-claude2.mjs', 'setInterval(()=>{},1000);');
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(
    claudeScorer({}, hang).scoreBatch([job('j1')], profile, { signal: controller.signal }),
    /aborted/,
  );
});

test('claude scorer leaves no temporary directory behind on success, failure, timeout or abort', async () => {
  const root = emptyTempRoot('claude-clean');
  assert.deepEqual(readdirSync(root), []);
  await claudeScorer({ tempRoot: root }).scoreBatch([job('j1')], profile);
  assert.deepEqual(readdirSync(root), []);
  for (const mode of ['quota', 'garbage', 'exit', 'noresults']) {
    await claudeScorer({ tempRoot: root, mode })
      .scoreBatch([job('j1')], profile)
      .catch(() => undefined);
    assert.deepEqual(readdirSync(root), [], mode);
  }
  const hang = script('hang-claude3.mjs', 'setInterval(()=>{},1000);');
  await claudeScorer({ tempRoot: root, timeoutMs: 150 }, hang)
    .scoreBatch([job('j1')], profile)
    .catch(() => undefined);
  assert.deepEqual(readdirSync(root), []);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  await claudeScorer({ tempRoot: root }, hang)
    .scoreBatch([job('j1')], profile, { signal: controller.signal })
    .catch(() => undefined);
  assert.deepEqual(readdirSync(root), []);
});

test('constructing a claude scorer creates no temporary directory', () => {
  const root = emptyTempRoot('claude-construct');
  claudeScorer({ tempRoot: root });
  assert.deepEqual(readdirSync(root), []);
});

test('codex scorer returns validated verdicts via schema file and last-message file', async () => {
  const record = join(dir, 'codex-record.json');
  const results = await withEnv(
    { OPENAI_API_KEY: 'o', CODEX_API_KEY: 'c', AWS_SECRET_ACCESS_KEY: 'a' },
    () => codexScorer({ record, model: 'gpt-x' }).scoreBatch([job('j9')], profile),
  );
  assert.equal(results[0]?.jobId, 'j9');
  assert.equal(results[0]?.decision, 'PASS');
  const seen = JSON.parse(readFileSync(record, 'utf8')) as {
    argv: string[];
    env: string[];
    schema: unknown;
    stdin: string;
    cwd: string;
  };
  assert.deepEqual(seen.schema, JSON.parse(JSON.stringify(RESPONSE_SCHEMA)));
  assert.ok(seen.stdin.includes('<<<JOB key="j9">>>'));
  assert.ok(seen.stdin.startsWith('You score job postings'));
  assert.equal(seen.argv[seen.argv.indexOf('--model') + 1], 'gpt-x');
  for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'AWS_SECRET_ACCESS_KEY']) {
    assert.ok(!seen.env.includes(key), key);
  }
  assert.ok(!seen.argv.some((arg) => arg.includes('<<<JOB')));
  assert.deepEqual(disabledFeatures(seen.argv), [...CODEX_DISABLED_FEATURES]);
});

test('codex scorer maps usage limit, missing and malformed last message to the right errors', async () => {
  await assert.rejects(
    codexScorer({ mode: 'quota' }).scoreBatch([job('j1')], profile),
    QuotaExhaustedError,
  );
  for (const mode of ['nofile', 'garbage']) {
    await assert.rejects(
      codexScorer({ mode }).scoreBatch([job('j1')], profile),
      ScoringInterruptedError,
      mode,
    );
  }
});

test('codex scorer leaves no temporary directory behind', async () => {
  const root = emptyTempRoot('codex-clean');
  await codexScorer({ tempRoot: root }).scoreBatch([job('j1')], profile);
  assert.deepEqual(readdirSync(root), []);
  for (const mode of ['quota', 'nofile', 'garbage']) {
    await codexScorer({ tempRoot: root, mode })
      .scoreBatch([job('j1')], profile)
      .catch(() => undefined);
    assert.deepEqual(readdirSync(root), [], mode);
  }
});

test('scorers expose provider, model and prompt version for persistence', () => {
  assert.equal(codexScorer().provider, 'codex-local');
  assert.equal(codexScorer().model, 'codex-default');
  assert.equal(codexScorer({ model: 'gpt-x' }).model, 'gpt-x');
  assert.equal(claudeScorer().provider, 'claude-local');
  assert.match(claudeScorer().promptVersion, /^claude-cli-v/);
});

test('empty batch returns no results without spawning anything', async () => {
  const scorer = new LocalCliScorer({
    provider: 'claude-local',
    router: unusedRouter,
    invoker: new LocalClaudeInvoker({ binary: 'jobs-finder-no-such-cli' }),
  });
  assert.deepEqual(await scorer.scoreBatch([], profile), []);
});

test('selected Claude effort replaces the thinking cap and keeps isolation', async () => {
  const record = join(dir, 'effort-claude.json');
  const invoker = new LocalClaudeInvoker({
    binary: process.execPath,
    binaryArgs: [FAKE_CLAUDE],
    model: 'claude-sonnet-4-6',
    effort: 'medium',
    extraEnv: { FAKE_RECORD: record },
  });
  await invoker.invoke('example');
  const { argv, env } = JSON.parse(readFileSync(record, 'utf8'));
  assert.equal(argv[argv.indexOf('--model') + 1], invoker.model);
  assert.equal(argv[argv.indexOf('--effort') + 1], 'medium');
  assert.equal(argv[argv.indexOf('--tools') + 1], '');
  assert.ok(!env.includes('MAX_THINKING_TOKENS'));
  assert.ok(!buildLocalClaudeArgs('cli-default').includes('--model'));
});

test('Codex effort is a single config value before stdin', async () => {
  const record = join(dir, 'effort-codex.json');
  const invoker = new LocalCodexInvoker({
    binary: process.execPath,
    binaryArgs: [FAKE_CODEX],
    model: 'gpt-5.4',
    effort: 'xhigh',
    extraEnv: { FAKE_RECORD: record },
  });
  await invoker.invoke('example');
  const { argv } = JSON.parse(readFileSync(record, 'utf8'));
  assert.deepEqual(argv.slice(-5), [
    '--model',
    invoker.model,
    '-c',
    'model_reasoning_effort="xhigh"',
    '-',
  ]);
  assert.deepEqual(disabledFeatures(argv), [...CODEX_DISABLED_FEATURES]);
});
