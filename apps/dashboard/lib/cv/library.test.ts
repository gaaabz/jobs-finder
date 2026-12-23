import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, it } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { signIn, world } from '../test-support';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cv-test-'));
  process.env.JOBS_FINDER_DESKTOP = '1';
  process.env.JOBS_FINDER_DESKTOP_SETTINGS = join(dir, 'settings.json');
  signIn('one');
  queued.length = 0;
  const db = {
    userSettings: { findUnique: async () => null, upsert: async () => ({}) },
    roleCv: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) },
    candidateProfile: { findFirst: async () => null },
    profileImport: {
      create: async ({ data }: { data: QueuedImport }) => ({ id: `import-${queued.push(data)}` }),
    },
  };
  world.prisma = { ...db, $transaction: async (run: (tx: typeof db) => unknown) => run(db) };
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

interface QueuedImport {
  userId: string;
  sourceFileName: string;
  text: string;
}
const queued: QueuedImport[] = [];
const roles = ['FRONTEND'];

async function latestId() {
  const { listVersions } = await import('./library');
  const [latest] = await listVersions();
  assert.ok(latest);
  return latest.id;
}

function form(file: File) {
  const data = new FormData();
  data.append('cv', file);
  return data;
}

const html = `<h1>Example</h1><script>bad()</script><style>bad</style><img src="https://bad">
<p class="subtitle">Engineer</p><p id="stack"><strong>TS</strong> &amp; SQL</p>
<p data-field="summary2"><em>Build</em> <a href="javascript:bad">apps</a></p>
<ul><li>Tests</li></ul><p>&lt;script&gt;</p>`;
const file = new File([html], '../../example.html');

it('retains immutable separate versions, structured HTML and escaped preview per owner', async () => {
  const { previewVersion, processVersion, uploadVersion } = await import('./actions');
  const { listVersions, readVersion, readOriginal } = await import('./library');
  for (const wrong of [[], ['NOPE'], undefined]) {
    assert.equal((await uploadVersion(form(file), wrong)).ok, false);
  }
  assert.deepEqual(await listVersions(), []);
  const result = await uploadVersion(form(file), roles);
  assert.deepEqual(result, { ok: true, importId: 'import-1' });
  const firstId = await latestId();
  assert.ok((await uploadVersion(form(new File(['<p>New</p>'], file.name)), roles)).ok);
  const secondId = (await listVersions()).find(({ id }) => id !== firstId)?.id;
  assert.ok(secondId);
  const versions = await listVersions();
  assert.equal(versions.length, 2);
  const cv = await readVersion(firstId);
  assert.ok(cv);
  assert.equal(cv.name, 'example.html');
  assert.equal(cv.text, 'Example\nEngineer\nTS & SQL\nBuild apps\nTests\n<script>');
  assert.deepEqual(
    cv.blocks.map((b) => b.kind),
    ['h1', 'p', 'p', 'p', 'li', 'p'],
  );
  assert.ok(cv.blocks[2]?.runs[0]?.bold);
  assert.ok(cv.blocks[3]?.runs[0]?.italic);
  assert.doesNotMatch(JSON.stringify({ ...cv, id: undefined }), /bad|javascript/);
  assert.equal((await readOriginal(firstId))?.toString(), html);
  assert.equal(await previewVersion(firstId), cv.text);
  assert.equal(await previewVersion(secondId), 'New');
  assert.deepEqual(queued[0], { userId: 'one', sourceFileName: 'example.html', text: cv.text });
  assert.equal(await readVersion('../settings.json'), null);
  signIn('two');
  assert.deepEqual(await listVersions(), []);
  assert.equal(await readVersion(firstId), null);
  assert.equal(await readOriginal(firstId), null);
  assert.equal(await previewVersion(firstId), null);
  assert.equal((await processVersion(firstId, roles)).ok, false);
  assert.equal(queued.length, 2);
  signIn('one');
  assert.deepEqual(await processVersion(firstId, roles), { ok: true, importId: 'import-3' });
});

const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const xml = `<w:document xmlns:w="${ns}"><w:body><w:p><w:r><w:t>Example &amp; Co</w:t></w:r></w:p></w:body></w:document>`;
function docx(source: string) {
  return new File(
    [
      new Uint8Array(
        zipSync({ 'word/document.xml': strToU8(source), 'word/header.xml': strToU8('Ignore') }),
      ),
    ],
    'cv.docx',
  );
}

it('extracts only the Word body', async () => {
  const { uploadVersion } = await import('./actions');
  const { readVersion } = await import('./library');
  const result = await uploadVersion(form(docx(xml)), roles);
  assert.ok(result.ok);
  assert.equal((await readVersion(await latestId()))?.text, 'Example & Co');
});

it('extracts a synthetic PDF without detaching the original', async () => {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = 'BT /F1 12 Tf 72 720 Td (Example) Tj ET';
  objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  let pdf = '%PDF-1.4\n';
  let xref = 'xref\n0 6\n0000000000 65535 f \n';
  for (const [index, object] of objects.entries()) {
    xref += `${String(pdf.length).padStart(10, '0')} 00000 n \n`;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  pdf += `${xref}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF`;
  const { uploadVersion } = await import('./actions');
  const { readVersion, readOriginal } = await import('./library');
  const result = await uploadVersion(form(new File([pdf], 'cv.pdf')), roles);
  assert.ok(result.ok);
  assert.equal((await readVersion(await latestId()))?.text, 'Example');
  assert.equal((await readOriginal(await latestId()))?.toString(), pdf);
});

it('rejects invalid files and multi-file actions without publishing partial versions', async () => {
  const { uploadVersion } = await import('./actions');
  const { listVersions } = await import('./library');
  const pair = form(file);
  pair.append('cv', file);
  const large = docx(xml.replace('Example', 'x'.repeat(3 * 1024 * 1024)));
  const forged = Buffer.from(await large.arrayBuffer());
  forged.writeUInt32LE(100, 22);
  forged.writeUInt32LE(100, forged.indexOf(Buffer.from([80, 75, 1, 2])) + 24);
  for (const data of [
    pair,
    new FormData(),
    ...[
      new File(['plain'], 'cv.txt'),
      new File(['plain'], 'cv.html'),
      new File(['<script>only</script>'], 'cv.html'),
      new File(['fake'], 'cv.pdf'),
      new File(['bad'], 'cv.docx'),
      new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'cv.pdf'),
      docx(`<!DOCTYPE w:document>${xml}`),
      docx(xml.replace('Example', '&undeclared;')),
      docx(xml.slice(0, -5)),
      large,
      new File([forged], 'forged.docx'),
    ].map(form),
  ]) {
    const result = await uploadVersion(data, roles);
    assert.ok(!result.ok && result.error.length > 0);
    assert.deepEqual(await listVersions(), []);
  }
});

it('requires desktop, absolute local storage and a session', async () => {
  const { uploadVersion } = await import('./actions');
  const { listVersions } = await import('./library');
  const path = process.env.JOBS_FINDER_DESKTOP_SETTINGS;
  process.env.JOBS_FINDER_DESKTOP = 'true';
  assert.equal((await uploadVersion(form(file), roles)).ok, false);
  await assert.rejects(listVersions());
  process.env.JOBS_FINDER_DESKTOP = '1';
  process.env.JOBS_FINDER_DESKTOP_SETTINGS = 'relative.json';
  assert.equal((await uploadVersion(form(file), roles)).ok, false);
  await assert.rejects(listVersions());
  process.env.JOBS_FINDER_DESKTOP_SETTINGS = path;
  world.user = null;
  await assert.rejects(uploadVersion(form(file), roles), /no-user/);
  await assert.rejects(listVersions(), /no-user/);
  signIn('one');
  assert.deepEqual(await listVersions(), []);
});
