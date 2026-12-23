import { request } from 'node:http';
import { createServer } from 'node:net';
import { LOOPBACK_HOST, TOKEN_HEADER } from './launch-env';

export function reserveLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, LOOPBACK_HOST, () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close((error) => {
        if (error) reject(error);
        else if (port === 0) reject(new Error('Could not reserve a loopback port.'));
        else resolve(port);
      });
    });
  });
}

export interface ProbeResult {
  status: number;
}

export function probeLoopback(
  port: number,
  path: string,
  headers: Readonly<Record<string, string>> = {},
  timeoutMs = 5_000,
): Promise<ProbeResult> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: LOOPBACK_HOST, port, path, method: 'GET', headers, timeout: timeoutMs },
      (response) => {
        response.resume();
        response.once('end', () => resolve({ status: response.statusCode ?? 0 }));
        response.once('error', reject);
      },
    );
    req.once('timeout', () => req.destroy(new Error('Loopback probe timed out.')));
    req.once('error', reject);
    req.end();
  });
}

export interface ReadyOptions {
  port: number;
  token: string;
  timeoutMs: number;
  isAlive: () => boolean;
  intervalMs?: number;
  probeTimeoutMs?: number;
}

const FORBIDDEN = 403;
const SERVER_ERROR = 500;

export async function waitForServer(options: ReadyOptions): Promise<void> {
  const deadline = Date.now() + options.timeoutMs;
  const interval = options.intervalMs ?? 250;
  let lastError = 'no response';
  while (Date.now() < deadline) {
    if (!options.isAlive()) throw new Error('The dashboard server exited before it was ready.');
    try {
      const { status } = await probeLoopback(
        options.port,
        '/',
        { [TOKEN_HEADER]: options.token },
        options.probeTimeoutMs,
      );
      if (status === FORBIDDEN) {
        throw new Error('The dashboard server rejected the desktop token.');
      }
      if (status < SERVER_ERROR) return;
      lastError = `HTTP ${status}`;
    } catch (error) {
      if (error instanceof Error && error.message.includes('desktop token')) throw error;
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error(`The dashboard server was not ready in time (${lastError}).`);
}
