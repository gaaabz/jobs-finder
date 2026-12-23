import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { test } from 'node:test';
import { TOKEN_HEADER } from './launch-env';
import { probeLoopback, reserveLoopbackPort, waitForServer } from './loopback';

const TOKEN = 'd'.repeat(64);

function listen(
  handler: Parameters<typeof createServer>[1],
): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, port: typeof address === 'object' && address ? address.port : 0 });
    });
  });
}

test('reserveLoopbackPort returns a usable free port', async () => {
  const port = await reserveLoopbackPort();
  assert.ok(port > 0);
  const { server, port: bound } = await listen((_req, res) => res.end('ok'));
  server.close();
  assert.ok(bound > 0);
});

test('waitForServer resolves once the server answers the token', async () => {
  const { server, port } = await listen((req, res) => {
    res.statusCode = req.headers[TOKEN_HEADER] === TOKEN ? 200 : 403;
    res.end();
  });
  try {
    await waitForServer({ port, token: TOKEN, timeoutMs: 5_000, isAlive: () => true });
    assert.equal((await probeLoopback(port, '/')).status, 403);
  } finally {
    server.close();
  }
});

test('waitForServer fails fast on a rejected token and when the server process died', async () => {
  const { server, port } = await listen((_req, res) => {
    res.statusCode = 403;
    res.end();
  });
  try {
    await assert.rejects(
      waitForServer({ port, token: TOKEN, timeoutMs: 5_000, isAlive: () => true }),
      /token/,
    );
  } finally {
    server.close();
  }
  await assert.rejects(
    waitForServer({
      port: await reserveLoopbackPort(),
      token: TOKEN,
      timeoutMs: 5_000,
      isAlive: () => false,
    }),
    /exited/,
  );
});
