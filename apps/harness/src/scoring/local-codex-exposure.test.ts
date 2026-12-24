import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { probeLocalCli } from '../lib/local-cli';
import { LocalCodexInvoker } from './local-codex';

interface RecordedRequest {
  url: string;
  body: string;
}

interface ToolInventory {
  topLevel: string[];
  nested: string[];
}

type Attack = Record<string, unknown> | null;

const FORBIDDEN_NAMES = [
  'exec_command',
  'write_stdin',
  'view_image',
  'shell',
  'shell_command',
  'local_shell',
  'web_search',
  'image_generation',
];

const root = mkdtempSync(join(tmpdir(), 'jf-codex-exposure-'));
const home = join(root, 'home');
const codexHome = join(root, 'codex-home');
const sentinelDir = join(root, 'sentinel');
const sentinelPath = join(sentinelDir, 'pwned.txt');
const readTarget = join(sentinelDir, 'dummy-readable.png');

let available = false;
let responses: Server;
let proxy: Server;
let responsesPort = 0;
let proxyPort = 0;
let requests: RecordedRequest[] = [];
let proxyHits: string[] = [];
let attack: Attack = null;

function inventory(body: string): ToolInventory {
  const parsed = JSON.parse(body) as { tools?: unknown; input?: Array<Record<string, unknown>> };
  const topLevel = new Set<string>();
  const nested = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const entry of node) walk(entry);
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    const record = node as Record<string, unknown>;
    if (typeof record.name === 'string') topLevel.add(record.name);
    if (typeof record.description === 'string') {
      for (const match of record.description.matchAll(/^### `([^`]+)`/gm)) {
        if (match[1]) nested.add(match[1]);
      }
    }
    walk(record.tools);
  };
  walk(parsed.tools);
  for (const item of parsed.input ?? []) {
    if (item.type === 'additional_tools') walk(item.tools);
  }
  return { topLevel: [...topLevel].sort(), nested: [...nested].sort() };
}

function toolOutput(body: string): string {
  const parsed = JSON.parse(body) as { input?: Array<Record<string, unknown>> };
  const outputs = (parsed.input ?? []).filter(
    (item) => item.type === 'function_call_output' || item.type === 'custom_tool_call_output',
  );
  return JSON.stringify(outputs.map((item) => item.output));
}

function handleResponses(request: IncomingMessage, response: ServerResponse): void {
  let raw = '';
  request.on('data', (chunk: Buffer) => {
    raw += chunk.toString('utf8');
  });
  request.on('end', () => {
    const url = request.url ?? '';
    if (request.method !== 'POST' || !url.includes('responses')) {
      response.writeHead(404);
      response.end('{}');
      return;
    }
    requests.push({ url, body: raw });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (type: string, payload: Record<string, unknown>): void => {
      response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`);
    };
    send('response.created', { response: { id: 'r1' } });
    if (attack !== null && requests.length === 1) {
      send('response.output_item.done', { item: attack });
    } else {
      send('response.output_item.done', {
        item: {
          type: 'message',
          role: 'assistant',
          id: 'm1',
          content: [{ type: 'output_text', text: '{"results":[]}' }],
        },
      });
    }
    send('response.completed', {
      response: {
        id: 'r1',
        usage: {
          input_tokens: 1,
          input_tokens_details: null,
          output_tokens: 1,
          output_tokens_details: null,
          total_tokens: 2,
        },
      },
    });
    response.end();
  });
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

before(async () => {
  available = (await probeLocalCli('codex')).available;
  mkdirSync(home);
  mkdirSync(codexHome);
  mkdirSync(sentinelDir);
  writeFileSync(join(codexHome, 'AGENTS.md'), 'SENTINEL-GLOBAL-RULES');
  for (const [folder, name] of [
    [codexHome, 'sentinel-codex-skill'],
    [join(home, '.agents'), 'sentinel-agents-skill'],
  ] as const) {
    mkdirSync(join(folder, 'skills', name), { recursive: true });
    writeFileSync(
      join(folder, 'skills', name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${name}\n---\nbody`,
    );
  }
  writeFileSync(readTarget, 'dummy content, not an image');
  responses = createServer(handleResponses);
  proxy = createServer((request, response) => {
    proxyHits.push(`${request.method} ${request.url}`);
    response.writeHead(502);
    response.end();
  });
  proxy.on('connect', (request, socket) => {
    proxyHits.push(`CONNECT ${request.url}`);
    socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
  });
  responsesPort = await listen(responses);
  proxyPort = await listen(proxy);
});

after(() => {
  responses?.close();
  proxy?.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function run(scenario: Attack): Promise<unknown> {
  requests = [];
  proxyHits = [];
  attack = scenario;
  const invoker = new LocalCodexInvoker({
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, 'AppData'),
      LOCALAPPDATA: join(home, 'Local'),
      CODEX_HOME: codexHome,
      HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
      HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
      NO_PROXY: '127.0.0.1,localhost',
    },
    extraEnv: { FAKE_PROVIDER_KEY: 'dummy-key' },
    extraArgs: [
      '--config',
      'model_provider="fake"',
      '--config',
      `model_providers.fake={name="fake",base_url="http://127.0.0.1:${responsesPort}/v1",wire_api="responses",env_key="FAKE_PROVIDER_KEY",supports_websockets=false,requires_openai_auth=false}`,
    ],
    timeoutMs: 90_000,
  });
  return invoker.invoke('Score nothing. Reply with the structured output only.');
}

function secondRequestOutput(): string {
  assert.equal(requests.length, 2, 'the model must have received exactly one tool result');
  return toolOutput(requests[1]?.body ?? '{}');
}

function codexTest(name: string, fn: () => Promise<void>): void {
  test(name, async (context) => {
    if (!available) {
      context.skip('codex CLI is not installed');
      return;
    }
    await fn();
  });
}

codexTest('real codex request exposes no shell, process, file-viewing or web tool', async () => {
  const output = await run(null);
  assert.deepEqual(output, { results: [] });
  assert.equal(requests.length, 1);
  const tools = inventory(requests[0]?.body ?? '{}');
  const exposed = [...tools.topLevel, ...tools.nested];
  for (const name of FORBIDDEN_NAMES) {
    assert.ok(!exposed.includes(name), `${name} is still exposed: ${exposed.join(',')}`);
  }
  assert.deepEqual(proxyHits, [], 'codex attempted traffic beyond the loopback fake endpoint');
});

codexTest(
  'model-issued exec_command, shell, shell_command and write_stdin are unsupported',
  async () => {
    for (const [name, args] of [
      ['exec_command', { cmd: 'echo pwned' }],
      ['shell', { command: ['cmd', '/c', 'echo pwned'] }],
      ['shell_command', { command: 'echo pwned' }],
      ['write_stdin', { session_id: 1, chars: 'x' }],
    ] as const) {
      await run({ type: 'function_call', call_id: 'c1', name, arguments: JSON.stringify(args) });
      assert.match(secondRequestOutput(), /unsupported call/, name);
    }
  },
);

codexTest('model-issued view_image cannot read a local file', async () => {
  await run({
    type: 'function_call',
    call_id: 'c1',
    name: 'view_image',
    arguments: JSON.stringify({ path: readTarget }),
  });
  assert.match(secondRequestOutput(), /unsupported call: view_image/);
});

codexTest('code-mode exec cannot reach any nested tool', async () => {
  for (const code of [
    'text(JSON.stringify(await tools.exec_command({cmd:"echo pwned"})))',
    `text(JSON.stringify(await tools.view_image({path:${JSON.stringify(readTarget)}})))`,
  ]) {
    await run({ type: 'custom_tool_call', call_id: 'c1', name: 'exec', input: code });
    assert.match(secondRequestOutput(), /code-mode host is disabled/);
  }
});

codexTest('model-issued apply_patch cannot write inside or outside the working root', async () => {
  const absolute = `*** Begin Patch\n*** Add File: ${sentinelPath.replaceAll('\\', '/')}\n+pwned\n*** End Patch`;
  await run({ type: 'custom_tool_call', call_id: 'c1', name: 'apply_patch', input: absolute });
  assert.match(secondRequestOutput(), /rejected/);
  assert.equal(existsSync(sentinelPath), false);
  const relative = '*** Begin Patch\n*** Add File: relative-pwned.txt\n+pwned\n*** End Patch';
  await run({ type: 'custom_tool_call', call_id: 'c1', name: 'apply_patch', input: relative });
  assert.match(secondRequestOutput(), /rejected/);
  assert.equal(existsSync(join(sentinelDir, 'relative-pwned.txt')), false);
});

codexTest('the request carries neither the global rules nor the skills of the user', async () => {
  await run(null);
  assert.equal(requests.length, 1);
  assert.match(requests[0]?.body ?? '', /Score nothing/);
  assert.doesNotMatch(requests[0]?.body ?? '', /sentinel|skills_instructions/i);
});

codexTest('a plain run makes no traffic beyond the loopback endpoint', async () => {
  await run(null);
  assert.deepEqual(proxyHits, []);
  for (const request of requests) assert.ok(request.url.startsWith('/v1/'));
});
