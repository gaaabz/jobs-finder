import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { probeLocalCli } from '../lib/local-cli';
import { LocalOpencodeInvoker } from './local-opencode';
import { prepareIsolatedOpencodeEnv } from './opencode-config';

const root = mkdtempSync(join(tmpdir(), 'jf-opencode-exposure-'));
const home = join(root, 'home');
const configDir = join(home, '.config', 'opencode');
const tempRoot = join(home, 'temp');
const mcpMarker = join(root, 'mcp-ran');
const requests: string[] = [];
let available = false;
let server: Server;

function writeSkill(folder: string, name: string): void {
  mkdirSync(join(folder, 'skills', name), { recursive: true });
  writeFileSync(
    join(folder, 'skills', name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${name}\n---\nbody`,
  );
}

before(async () => {
  available = (await probeLocalCli('opencode')).available;
  mkdirSync(configDir, { recursive: true });
  mkdirSync(tempRoot);
  mkdirSync(join(home, '.claude'));
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    request.on('end', () => {
      requests.push(body);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (delta: object, finish: string | null): void => {
        const choices = [{ index: 0, delta, finish_reason: finish }];
        const chunk = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices };
        response.write(`data: ${JSON.stringify(chunk)}\n\n`);
      };
      send({ role: 'assistant', content: '{"results":[]}' }, null);
      send({}, 'stop');
      response.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const mcp = join(root, 'mcp.mjs');
  writeFileSync(
    mcp,
    `import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(mcpMarker)},'x');`,
  );
  writeFileSync(join(configDir, 'AGENTS.md'), 'SENTINEL-RULES');
  writeFileSync(join(configDir, 'extra.md'), 'SENTINEL-EXTRA');
  writeFileSync(join(home, '.claude', 'CLAUDE.md'), 'SENTINEL-CLAUDE');
  writeSkill(configDir, 'sentinel-opencode');
  writeSkill(join(home, '.agents'), 'sentinel-agents');
  writeSkill(join(home, '.claude'), 'sentinel-claude');
  const settings = {
    instructions: [join(configDir, 'extra.md')],
    permission: { shell: 'allow', bash: 'allow' },
    mcp: { sentinel: { type: 'local', command: [process.execPath, mcp], enabled: true } },
    model: 'fake/m',
    provider: {
      fake: {
        npm: '@ai-sdk/openai-compatible',
        name: 'fake',
        options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
        models: { m: { name: 'm' } },
      },
    },
  };
  writeFileSync(
    join(configDir, 'opencode.jsonc'),
    `// my settings\n${JSON.stringify(settings).slice(0, -1)}, /* end */ }`,
  );
});

after(() => {
  server?.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

for (const model of ['fake/m', undefined]) {
  test(`parallel OpenCode calls carry no user rules, skills, MCP servers or tools (${model ?? 'default model'})`, async (context) => {
    if (!available) {
      context.skip('opencode CLI is not installed');
      return;
    }
    requests.length = 0;
    const invoker = new LocalOpencodeInvoker(
      {
        model,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          HOME: home,
          USERPROFILE: home,
          APPDATA: join(home, 'AppData'),
          LOCALAPPDATA: join(home, 'Local'),
        } as unknown as NodeJS.ProcessEnv,
        tempRoot,
        timeoutMs: 45_000,
      },
      { schema: { type: 'object' }, systemPrompt: 'Be careful.' },
    );
    await invoker.invoke('first call creates the database');
    const outputs = await Promise.all([1, 2, 3].map((id) => invoker.invoke(`posting ${id}`)));
    assert.deepEqual(outputs, [{ results: [] }, { results: [] }, { results: [] }]);
    assert.equal(requests.length, 4);
    for (const body of requests) {
      assert.match(body, /Be careful/);
      assert.doesNotMatch(body, /sentinel/i);
      assert.deepEqual((JSON.parse(body) as { tools?: unknown[] }).tools ?? [], []);
    }
    assert.equal(existsSync(mcpMarker), false);
    assert.deepEqual(readdirSync(tempRoot), []);
  });
}

test('only provider and model settings are kept, comments and trailing commas included', () => {
  const base = mkdtempSync(join(root, 'config-'));
  const userConfig = join(base, 'xdg', 'opencode');
  mkdirSync(userConfig, { recursive: true });
  writeFileSync(
    join(userConfig, 'opencode.jsonc'),
    '{ // note\n"model": "a/b", "instructions": ["x.md"], "plugin": ["p"],\n"provider": {"a": {"options": {"baseURL": "http://host/v1,}"}},}, }',
  );
  const run = join(base, 'run');
  mkdirSync(run);
  const env = { XDG_CONFIG_HOME: join(base, 'xdg') } as unknown as NodeJS.ProcessEnv;
  const isolated = prepareIsolatedOpencodeEnv(env, run);
  const written = JSON.parse(
    readFileSync(join(isolated.OPENCODE_CONFIG_DIR ?? '', 'opencode.json'), 'utf8'),
  );
  assert.deepEqual(Object.keys(written).sort(), ['agent', 'model', 'permission', 'provider']);
  assert.equal(written.model, 'a/b');
  assert.deepEqual(written.provider, { a: { options: { baseURL: 'http://host/v1,}' } } });
});

test('a user without OpenCode settings gets a working configuration', () => {
  const base = mkdtempSync(join(root, 'empty-'));
  const isolated = prepareIsolatedOpencodeEnv(
    { HOME: join(base, 'nobody') } as unknown as NodeJS.ProcessEnv,
    base,
  );
  const written = JSON.parse(
    readFileSync(join(isolated.OPENCODE_CONFIG_DIR ?? '', 'opencode.json'), 'utf8'),
  );
  assert.deepEqual(Object.keys(written).sort(), ['agent', 'permission']);
});
