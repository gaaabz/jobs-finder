import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TOKEN_HEADER } from './launch-env';
import {
  desktopRequestFilterUrls,
  isDesktopOrigin,
  NAVIGATION,
  navigationDecision,
  openHandlerDecision,
  shouldAttachToken,
  WINDOW_WEB_PREFERENCES,
  withDesktopToken,
} from './security';

const ORIGIN = 'http://127.0.0.1:4321';
const TOKEN = 'c'.repeat(64);

test('the token is attached only to the exact local origin', () => {
  assert.equal(shouldAttachToken('http://127.0.0.1:4321/', ORIGIN), true);
  assert.equal(shouldAttachToken('http://127.0.0.1:4321/_next/static/a.js?x=1', ORIGIN), true);
  for (const url of [
    'http://localhost:4321/',
    'http://127.0.0.1:4322/',
    'https://127.0.0.1:4321/',
    'http://127.0.0.1:4321@evil.example/',
    'http://user:pw@127.0.0.1:4321/',
    'http://127.0.0.1:4321.evil.example/',
    'http://evil.example/',
    'file:///etc/passwd',
    'not a url',
    '',
  ]) {
    assert.equal(shouldAttachToken(url, ORIGIN), false, url);
  }
});

test('the exact origin also covers its ws scheme for the dev HMR socket', () => {
  const socket = 'ws://127.0.0.1:4321';
  assert.equal(isDesktopOrigin(`${socket}/_next/hmr`, ORIGIN), true);
  assert.equal(shouldAttachToken(`${socket}/_next/hmr`, ORIGIN), true);
  for (const url of [
    'ws://localhost:4321/_next/hmr',
    'ws://127.0.0.1:4322/_next/hmr',
    'wss://127.0.0.1:4321/_next/hmr',
    'ws://user:pw@127.0.0.1:4321/_next/hmr',
    'ws://127.0.0.1:4321.evil.example/_next/hmr',
    'ws://evil.example/_next/hmr',
    'ws://127.0.0.1:4321@evil.example/_next/hmr',
  ]) {
    assert.equal(shouldAttachToken(url, ORIGIN), false, url);
  }
  const local = withDesktopToken(`${socket}/_next/hmr`, { Upgrade: 'websocket' }, ORIGIN, TOKEN);
  assert.equal(local[TOKEN_HEADER], TOKEN);
  assert.equal(local.Upgrade, 'websocket');
  const foreign = withDesktopToken(
    'ws://localhost:4321/_next/hmr',
    { Upgrade: 'websocket', 'X-Jobs-Finder-Desktop': 'spoofed' },
    ORIGIN,
    TOKEN,
  );
  assert.equal(TOKEN_HEADER in foreign, false);
  assert.equal('X-Jobs-Finder-Desktop' in foreign, false);
  assert.equal(navigationDecision(`${socket}/_next/hmr`, ORIGIN), NAVIGATION.DENY);
  assert.deepEqual(desktopRequestFilterUrls(ORIGIN), [
    'http://127.0.0.1:4321/*',
    'ws://127.0.0.1:4321/*',
  ]);
  assert.throws(() => desktopRequestFilterUrls('https://127.0.0.1:4321'));
  assert.throws(() => desktopRequestFilterUrls('http://127.0.0.1:4321/path'));
});

test('withDesktopToken sets the header for the origin and strips spoofed copies everywhere', () => {
  const local = withDesktopToken(
    `${ORIGIN}/api/x`,
    { Accept: 'text/html', 'X-Jobs-Finder-Desktop': 'spoofed' },
    ORIGIN,
    TOKEN,
  );
  assert.equal(local[TOKEN_HEADER], TOKEN);
  assert.equal(local.Accept, 'text/html');
  assert.equal(Object.keys(local).filter((name) => name.toLowerCase() === TOKEN_HEADER).length, 1);

  const foreign = withDesktopToken('https://example.com/', { Accept: '*/*' }, ORIGIN, TOKEN);
  assert.equal(TOKEN_HEADER in foreign, false);
  assert.equal(foreign.Accept, '*/*');
});

test('navigation stays on the origin; everything else is denied', () => {
  assert.equal(navigationDecision(`${ORIGIN}/jobs`, ORIGIN), NAVIGATION.ALLOW);
  assert.equal(navigationDecision('https://example.com/', ORIGIN), NAVIGATION.DENY);
  assert.equal(navigationDecision('http://localhost:4321/', ORIGIN), NAVIGATION.DENY);
  assert.equal(navigationDecision('file:///C:/secret.txt', ORIGIN), NAVIGATION.DENY);
  assert.equal(navigationDecision('javascript:alert(1)', ORIGIN), NAVIGATION.DENY);
});

test('new windows never open in the app; only plain https goes to the system browser', () => {
  assert.equal(openHandlerDecision(`${ORIGIN}/jobs`, ORIGIN), NAVIGATION.DENY);
  assert.equal(openHandlerDecision('https://example.com/apply', ORIGIN), NAVIGATION.EXTERNAL);
  assert.equal(openHandlerDecision('http://example.com/', ORIGIN), NAVIGATION.DENY);
  assert.equal(openHandlerDecision('https://user:pw@example.com/', ORIGIN), NAVIGATION.DENY);
  assert.equal(openHandlerDecision('file:///C:/x', ORIGIN), NAVIGATION.DENY);
  assert.equal(openHandlerDecision('ms-msdt:/id', ORIGIN), NAVIGATION.DENY);
});

test('window preferences keep the renderer sandboxed and without Node', () => {
  assert.equal(WINDOW_WEB_PREFERENCES.sandbox, true);
  assert.equal(WINDOW_WEB_PREFERENCES.contextIsolation, true);
  assert.equal(WINDOW_WEB_PREFERENCES.nodeIntegration, false);
  assert.equal(WINDOW_WEB_PREFERENCES.webviewTag, false);
  assert.equal(WINDOW_WEB_PREFERENCES.webSecurity, true);
  assert.equal(WINDOW_WEB_PREFERENCES.allowRunningInsecureContent, false);
  assert.equal('preload' in WINDOW_WEB_PREFERENCES, false);
});
