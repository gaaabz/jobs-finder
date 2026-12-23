import type { SessionUser } from './session-core';

export const DESKTOP_ENV = {
  MODE: 'JOBS_FINDER_DESKTOP',
  TOKEN: 'JOBS_FINDER_DESKTOP_TOKEN',
  ORIGIN: 'JOBS_FINDER_DESKTOP_ORIGIN',
} as const;

export const DESKTOP_TOKEN_HEADER = 'x-jobs-finder-desktop';

export const DESKTOP_LOCAL_USER_ID = 'local-user';

const TOKEN_PATTERN = /^[0-9a-f]{64}$/i;
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', '[::1]', 'localhost']);
const SAFE_METHODS = new Set(['GET', 'HEAD']);
const SERVER_RENDER_METHOD = 'GET';

type Environment = Readonly<Record<string, string | undefined>>;

export interface DesktopConfig {
  token: string;
  origin: string;
  host: string;
}

export interface DesktopRequestParts {
  method: string;
  host: string | null;
  origin: string | null;
  forwardedHost: string | null;
  token: string | null;
}

export type DesktopDecision = { ok: true } | { ok: false; status: 403 };

export function isDesktopMode(env: Environment): boolean {
  return env[DESKTOP_ENV.MODE] === '1';
}

export function readDesktopConfig(env: Environment): DesktopConfig | null {
  const token = env[DESKTOP_ENV.TOKEN];
  const rawOrigin = env[DESKTOP_ENV.ORIGIN];
  if (!token || !TOKEN_PATTERN.test(token) || !rawOrigin) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:') return null;
  if (!LOOPBACK_HOSTNAMES.has(parsed.hostname)) return null;
  if (!parsed.port || parsed.username || parsed.password) return null;
  if (parsed.origin !== rawOrigin) return null;
  return { token, origin: parsed.origin, host: parsed.host.toLowerCase() };
}

export function timingSafeEqualText(left: string, right: string): boolean {
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index++) {
    difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return difference === 0;
}

export function checkDesktopRequest(parts: DesktopRequestParts, env: Environment): DesktopDecision {
  const denied: DesktopDecision = { ok: false, status: 403 };
  const config = readDesktopConfig(env);
  if (!config) return denied;
  if (!parts.token || !timingSafeEqualText(parts.token, config.token)) return denied;
  if (!parts.host || parts.host.toLowerCase() !== config.host) return denied;
  if (parts.forwardedHost !== null && parts.forwardedHost.toLowerCase() !== config.host) {
    return denied;
  }
  if (parts.origin === null) {
    if (!SAFE_METHODS.has(parts.method.toUpperCase())) return denied;
  } else if (parts.origin !== config.origin) {
    return denied;
  }
  return { ok: true };
}

export function desktopRequestParts(request: {
  method: string;
  headers: Pick<Headers, 'get'>;
}): DesktopRequestParts {
  const { headers } = request;
  return {
    method: request.method,
    host: headers.get('host'),
    origin: headers.get('origin'),
    forwardedHost: headers.get('x-forwarded-host'),
    token: headers.get(DESKTOP_TOKEN_HEADER),
  };
}

export function guardDesktopRequest(
  request: { method: string; headers: Pick<Headers, 'get'> },
  env: Environment,
): Response | null {
  const decision = checkDesktopRequest(desktopRequestParts(request), env);
  if (decision.ok) return null;
  return new Response('Forbidden', { status: decision.status });
}

export interface DesktopUserDeps {
  env: Environment;
  headers: Pick<Headers, 'get'>;
  findUser: (id: string) => Promise<SessionUser | null>;
}

export async function resolveDesktopUser(deps: DesktopUserDeps): Promise<SessionUser | null> {
  if (guardDesktopRequest({ method: SERVER_RENDER_METHOD, headers: deps.headers }, deps.env))
    return null;
  return deps.findUser(DESKTOP_LOCAL_USER_ID);
}
