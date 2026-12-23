import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { exportCv, PRINT_OPTIONS, trustedSender } from './cv-export';

const origin = 'http://127.0.0.1:4321';
const command = { role: 'FRONTEND', format: 'html' };
const html = '<!doctype html><p>Example</p>';
function setup() {
  return {
    fetch: mock.fn(
      async (_url: URL, _options: RequestInit) =>
        new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
    ),
    choose: mock.fn(async (_format: string, _role: string): Promise<string | null> => 'selected'),
    print: mock.fn(async (_html: string) => Buffer.from('PDF')),
    write: mock.fn(async (_path: string, _data: Buffer) => {}),
  };
}

test('only the dashboard main frame at the exact origin is trusted', () => {
  const mainFrame = { url: `${origin}/jobs` };
  const sender = { mainFrame };
  assert.ok(trustedSender(sender, sender, mainFrame, origin));
  assert.ok(!trustedSender(sender, { mainFrame }, mainFrame, origin));
  assert.ok(!trustedSender(sender, sender, { ...mainFrame }, origin));
  assert.ok(!trustedSender(sender, sender, null, origin));
  mainFrame.url = `${origin}1/jobs`;
  assert.ok(!trustedSender(sender, sender, mainFrame, origin));
});

test('invalid commands cannot fetch, prompt, print or write', async () => {
  const deps = setup();
  for (const input of [
    null,
    { ...command, format: 'exe' },
    { ...command, url: origin },
    { ...command, path: 'file' },
    { ...command, role: '../job' },
    { format: 'html' },
  ]) {
    assert.equal(await exportCv(input, origin, 'test', deps), 'error');
  }
  for (const fn of Object.values(deps)) assert.equal(fn.mock.callCount(), 0);
});

test('HTML and Letter PDF share the role CV and only write the native selection', async () => {
  for (const format of ['html', 'pdf']) {
    const deps = setup();
    assert.equal(await exportCv({ ...command, format }, origin, 'test', deps), 'saved');
    const args = deps.fetch.mock.calls[0]?.arguments;
    assert.ok(args);
    assert.equal(args[0].href, `${origin}/api/desktop/cv?role=FRONTEND`);
    assert.equal(args[1].redirect, 'error');
    assert.deepEqual(args[1].headers, {
      'x-jobs-finder-desktop': 'test',
      'Cache-Control': 'no-store',
    });
    assert.deepEqual(deps.choose.mock.calls[0]?.arguments, [format, 'FRONTEND']);
    assert.equal(deps.print.mock.callCount(), format === 'pdf' ? 1 : 0);
    if (format === 'pdf') assert.deepEqual(deps.print.mock.calls[0]?.arguments, [html]);
    assert.deepEqual(deps.write.mock.calls[0]?.arguments, [
      'selected',
      Buffer.from(format === 'pdf' ? 'PDF' : html),
    ]);
  }
  assert.deepEqual(PRINT_OPTIONS, {
    pageSize: 'Letter',
    printBackground: true,
    margins: { top: 0.5, bottom: 0.5, left: 0.75, right: 0.75 },
  });
});

test('denial, cancellation and print failure write nothing', async () => {
  const deps = setup();
  deps.fetch.mock.mockImplementationOnce(async () => new Response(null, { status: 404 }));
  assert.equal(await exportCv(command, origin, 'test', deps), 'error');
  assert.equal(deps.choose.mock.callCount(), 0);
  deps.choose.mock.mockImplementationOnce(async () => null);
  const pdf = { ...command, format: 'pdf' };
  assert.equal(await exportCv(pdf, origin, 'test', deps), 'canceled');
  assert.equal(deps.print.mock.callCount(), 0);
  deps.print.mock.mockImplementationOnce(async () => {
    throw new Error('private');
  });
  assert.equal(await exportCv(pdf, origin, 'test', deps), 'error');
  assert.equal(deps.write.mock.callCount(), 0);
});
