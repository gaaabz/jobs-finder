import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { expandGenericArgs, LocalGenericInvoker } from './local-generic';
import {
  buildLocalOpencodeArgs,
  buildLocalOpencodeModelSpec,
  LocalOpencodeInvoker,
  parseLocalOpencodeOutput,
} from './local-opencode';
import { QuotaExhaustedError } from './types';

const dir = mkdtempSync(join(tmpdir(), 'jf-local-providers-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));

function script(name: string, source: string): string {
  const path = join(dir, name);
  writeFileSync(path, source, 'utf8');
  return path;
}

const FAKE_OPENCODE = script(
  'fake-opencode.mjs',
  `import {writeFileSync} from 'node:fs';
const argv=process.argv.slice(2);
let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{
if(process.env.FAKE_RECORD)writeFileSync(process.env.FAKE_RECORD,JSON.stringify({argv,env:Object.keys(process.env),cwd:process.cwd(),stdin:d}));
const mode=process.env.FAKE_MODE;
if(mode==='quota'){process.stdout.write(JSON.stringify({type:'error',error:{message:'usage limit reached'}}));process.exit(0)}
if(mode==='error'){process.stdout.write(JSON.stringify({type:'error',error:{message:'bad model'}}));process.exit(0)}
if(mode==='exit'){process.stderr.write('kaput');process.exit(2)}
if(mode==='garbage'){process.stdout.write(JSON.stringify({type:'text',part:{id:'p1',type:'text',text:'not json'}}));process.exit(0)}
if(mode==='fenced'){process.stdout.write(JSON.stringify({type:'text',part:{id:'p1',type:'text',text:'Here\\n\\x60\\x60\\x60json\\n{\\"ok\\":true}\\n\\x60\\x60\\x60'}})+'\\n');process.exit(0)}
process.stdout.write(JSON.stringify({type:'step_start'})+'\\n'+JSON.stringify({type:'text',part:{id:'p1',type:'text',text:JSON.stringify({results:[]})}})+'\\n');
});`,
);

const FAKE_GENERIC = script(
  'fake-generic.mjs',
  `import {writeFileSync} from 'node:fs';
const argv=process.argv.slice(2);
let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{
if(process.env.FAKE_RECORD)writeFileSync(process.env.FAKE_RECORD,JSON.stringify({argv,env:Object.keys(process.env),cwd:process.cwd(),stdin:d}));
const mode=process.env.FAKE_MODE;
if(mode==='quota'){process.stderr.write('You have hit your usage limit');process.exit(1)}
if(mode==='exit'){process.stderr.write('kaput');process.exit(2)}
if(mode==='garbage'){process.stdout.write('not json');process.exit(0)}
if(mode==='fenced'){process.stdout.write('Result:\\n\\x60\\x60\\x60json\\n{\\"ok\\":true,\\"value\\":42}\\n\\x60\\x60\\x60\\n');process.exit(0)}
process.stdout.write('{"ok":true}');
});`,
);

test('OpenCode model specs map effort to a variant and reject effort without a model', () => {
  assert.equal(buildLocalOpencodeModelSpec(undefined, undefined), null);
  assert.equal(buildLocalOpencodeModelSpec('cli-default', undefined), null);
  assert.equal(buildLocalOpencodeModelSpec('opencode-go/m1', 'high'), 'opencode-go/m1#high');
  assert.equal(buildLocalOpencodeModelSpec('opencode-go/m1#low', undefined), 'opencode-go/m1#low');
  assert.equal(buildLocalOpencodeModelSpec('opencode-go/m1#low', 'default'), 'opencode-go/m1');
  assert.throws(() => buildLocalOpencodeModelSpec('cli-default', 'high'), /explicit model/);
  assert.deepEqual(
    buildLocalOpencodeArgs('opencode-go/m1', 'high', [process.execPath, 'fake.mjs']),
    [
      process.execPath,
      'fake.mjs',
      'run',
      '--format',
      'json',
      '--archived',
      '--model',
      'opencode-go/m1#high',
    ],
  );
});

test('OpenCode output parser extracts assistant text JSON from event streams and errors', () => {
  assert.deepEqual(
    parseLocalOpencodeOutput(
      `${JSON.stringify({ type: 'text', part: { id: 'p1', type: 'text', text: '{"ok":true}' } })}\n`,
    ),
    { ok: true },
  );
  assert.deepEqual(
    parseLocalOpencodeOutput(
      `${JSON.stringify({ type: 'message.part.updated', properties: { part: { type: 'text', text: '```json\\n{"value":1}\\n```' } } })}\n`,
    ),
    { value: 1 },
  );
  assert.deepEqual(
    parseLocalOpencodeOutput(`${JSON.stringify({ type: 'result', result: '{"value":2}' })}\n`),
    { value: 2 },
  );
  assert.throws(
    () => parseLocalOpencodeOutput(`${JSON.stringify({ type: 'text', text: 'plain' })}\n`),
    /non-JSON/,
  );
  assert.throws(
    () =>
      parseLocalOpencodeOutput(
        `${JSON.stringify({ type: 'error', error: { message: 'usage limit reached' } })}\n`,
      ),
    QuotaExhaustedError,
  );
  assert.throws(
    () =>
      parseLocalOpencodeOutput(
        `${JSON.stringify({ type: 'error', error: { message: 'bad model' } })}\n`,
      ),
    /bad model/,
  );
});

test('OpenCode invoker passes model variant, prompt on stdin and allowlisted env', async () => {
  const record = join(dir, 'opencode-record.json');
  const root = mkdtempSync(join(dir, 'opencode-temp-'));
  const invoker = new LocalOpencodeInvoker(
    {
      binary: process.execPath,
      binaryArgs: [FAKE_OPENCODE],
      model: 'opencode-go/deepseek-v4.1-flash',
      effort: 'high',
      env: {
        ...process.env,
        ANTHROPIC_API_KEY: 'secret',
        OPENAI_API_KEY: 'secret',
      },
      extraEnv: { FAKE_RECORD: record },
      tempRoot: root,
      timeoutMs: 10_000,
    },
    { schema: { type: 'object' }, systemPrompt: 'Be careful.' },
  );
  assert.equal(invoker.model, 'opencode-go/deepseek-v4.1-flash');
  const output = await invoker.invoke('hello job');
  assert.deepEqual(output, { results: [] });
  const seen = JSON.parse(readFileSync(record, 'utf8')) as {
    argv: string[];
    env: string[];
    cwd: string;
    stdin: string;
  };
  assert.deepEqual(seen.argv, [
    'run',
    '--format',
    'json',
    '--archived',
    '--model',
    'opencode-go/deepseek-v4.1-flash#high',
  ]);
  assert.equal(seen.stdin.includes('Be careful.'), true);
  assert.equal(seen.stdin.includes('hello job'), true);
  assert.equal(
    seen.stdin.includes('"type": "object"') || seen.stdin.includes('"type":"object"'),
    true,
  );
  assert.ok(!seen.argv.some((arg) => arg.includes('hello job')));
  for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY']) {
    assert.ok(!seen.env.includes(key));
  }
  assert.ok(seen.cwd.includes('jobs-finder-local-opencode-'));
  assert.deepEqual(readdirSync(root), []);
  await assert.rejects(
    new LocalOpencodeInvoker({
      binary: process.execPath,
      binaryArgs: [FAKE_OPENCODE],
      extraEnv: { FAKE_MODE: 'quota' },
    }).invoke('x'),
    QuotaExhaustedError,
  );
  for (const mode of ['error', 'exit', 'garbage']) {
    await assert.rejects(
      new LocalOpencodeInvoker({
        binary: process.execPath,
        binaryArgs: [FAKE_OPENCODE],
        extraEnv: { FAKE_MODE: mode },
      }).invoke('x'),
      mode === 'error' ? /bad model/ : mode === 'exit' ? /kaput/ : /non-JSON/,
    );
  }
});

test('OpenCode invoker times out and aborts a hung CLI', async () => {
  const hang = script('hang-opencode.mjs', 'setInterval(()=>{},1000);');
  await assert.rejects(
    new LocalOpencodeInvoker({
      binary: process.execPath,
      binaryArgs: [hang],
      timeoutMs: 150,
    }).invoke('x'),
    /timed out after 150ms/,
  );
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(
    new LocalOpencodeInvoker({ binary: process.execPath, binaryArgs: [hang] }).invoke(
      'x',
      controller.signal,
    ),
    /aborted/,
  );
});

test('generic invoker expands model and effort placeholders, drops missing pairs and sends prompt on stdin', async () => {
  assert.deepEqual(
    expandGenericArgs(
      ['run', '--model', '{model}', '--effort', '{effort}', '--tag={model}:{effort}'],
      'm1',
      'high',
    ),
    ['run', '--model', 'm1', '--effort', 'high', '--tag=m1:high'],
  );
  assert.deepEqual(
    expandGenericArgs(['run', '--model', '{model}', '--effort', '{effort}'], 'm1', undefined),
    ['run', '--model', 'm1'],
  );
  assert.deepEqual(expandGenericArgs(['run', '--model', '{model}'], undefined, undefined), ['run']);
  const record = join(dir, 'generic-record.json');
  const root = mkdtempSync(join(dir, 'generic-temp-'));
  const invoker = new LocalGenericInvoker(
    {
      binary: process.execPath,
      binaryArgs: [FAKE_GENERIC, '--model', '{model}', '--effort', '{effort}'],
      model: 'm1',
      effort: 'high',
      env: { ...process.env, AWS_SECRET_ACCESS_KEY: 'secret' },
      extraEnv: { FAKE_RECORD: record },
      tempRoot: root,
      timeoutMs: 10_000,
    },
    { schema: { type: 'object', required: ['ok'] }, systemPrompt: 'Sys.' },
  );
  assert.equal(invoker.model, 'm1');
  assert.deepEqual(await invoker.invoke('do it'), { ok: true });
  const seen = JSON.parse(readFileSync(record, 'utf8')) as {
    argv: string[];
    env: string[];
    cwd: string;
    stdin: string;
  };
  assert.deepEqual(seen.argv, ['--model', 'm1', '--effort', 'high']);
  assert.ok(seen.stdin.includes('Sys.'));
  assert.ok(seen.stdin.includes('"required"'));
  assert.ok(seen.stdin.includes('do it'));
  assert.ok(!seen.argv.some((arg) => arg.includes('do it')));
  assert.ok(!seen.env.includes('AWS_SECRET_ACCESS_KEY'));
  assert.ok(seen.cwd.includes('jobs-finder-local-generic-'));
  assert.deepEqual(readdirSync(root), []);
  const fenced = await new LocalGenericInvoker({
    binary: process.execPath,
    binaryArgs: [FAKE_GENERIC],
    extraEnv: { FAKE_MODE: 'fenced' },
  }).invoke('x');
  assert.deepEqual(fenced, { ok: true, value: 42 });
  await assert.rejects(
    new LocalGenericInvoker({
      binary: process.execPath,
      binaryArgs: [FAKE_GENERIC],
      extraEnv: { FAKE_MODE: 'quota' },
    }).invoke('x'),
    QuotaExhaustedError,
  );
  for (const mode of ['exit', 'garbage']) {
    await assert.rejects(
      new LocalGenericInvoker({
        binary: process.execPath,
        binaryArgs: [FAKE_GENERIC],
        extraEnv: { FAKE_MODE: mode },
      }).invoke('x'),
      mode === 'exit' ? /kaput/ : /non-JSON/,
    );
  }
});

test('generic invoker times out and aborts a hung CLI', async () => {
  const hang = script('hang-generic.mjs', 'setInterval(()=>{},1000);');
  await assert.rejects(
    new LocalGenericInvoker({
      binary: process.execPath,
      binaryArgs: [hang],
      timeoutMs: 150,
    }).invoke('x'),
    /timed out after 150ms/,
  );
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(
    new LocalGenericInvoker({ binary: process.execPath, binaryArgs: [hang] }).invoke(
      'x',
      controller.signal,
    ),
    /aborted/,
  );
});
