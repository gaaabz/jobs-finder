import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { isDesktopMode } from '@/lib/desktop-session-core';
import { requireUser } from '@/lib/session';
import { DESKTOP_SETTINGS_ENV } from '@/lib/settings/desktop-settings';
import { extract, plainText } from './extract';
import { CvError, FORMATS, KINDS, MAX_CV_BYTES, type Version, type VersionInfo } from './types';

const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const PRIVATE_FILE = { mode: 0o600, flag: 'wx' };

async function privateDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await lstat(path)).isDirectory()) throw new CvError('Unsafe CV library directory.');
}

async function ownerDirectory() {
  const user = await requireUser();
  const settings = process.env[DESKTOP_SETTINGS_ENV];
  if (!isDesktopMode(process.env) || !settings || !isAbsolute(settings)) {
    throw new CvError('The desktop CV library is not configured.');
  }
  const root = join(dirname(settings), 'cv-library');
  const owner = join(root, createHash('sha256').update(user.id).digest('hex'));
  await privateDirectory(root);
  await privateDirectory(owner);
  return owner;
}

export async function saveVersion(data: FormData) {
  const owner = await ownerDirectory();
  const files = data instanceof FormData ? data.getAll('cv') : [];
  const file = files[0];
  if (files.length !== 1 || !(file instanceof File) || Array.from(data.keys()).length !== 1) {
    throw new CvError('Upload one CV per request.');
  }
  if (!file.size || file.size > MAX_CV_BYTES) throw new CvError('Choose a file up to 5 MiB.');
  const bytes = Buffer.from(await file.arrayBuffer());
  const document = await extract(file, bytes);
  const id = randomUUID();
  const version: Version = { id, createdAt: new Date().toISOString(), ...document };
  const temp = join(owner, `.${id}`);
  await mkdir(temp, { mode: 0o700 });
  try {
    await writeFile(join(temp, 'original'), bytes, PRIVATE_FILE);
    await writeFile(join(temp, 'version.json'), JSON.stringify(version), PRIVATE_FILE);
    await rename(temp, join(owner, id));
    return id;
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
}

async function readEntry(owner: string, id: string, file: string, max: number) {
  if (typeof id !== 'string' || !ID.test(id)) return null;
  const folder = join(owner, id);
  const path = join(folder, file);
  try {
    if (!(await lstat(folder)).isDirectory()) return null;
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size > max) return null;
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function load(owner: string, id: string): Promise<Version | null> {
  const bytes = await readEntry(owner, id, 'version.json', 2 * 1024 * 1024);
  if (!bytes) return null;
  try {
    const version: Version = JSON.parse(bytes.toString('utf8'));
    if (
      version.id === id &&
      typeof version.name === 'string' &&
      typeof version.createdAt === 'string' &&
      FORMATS.includes(version.format) &&
      Array.isArray(version.blocks) &&
      version.blocks.every(
        (block) =>
          KINDS.includes(block.kind) &&
          Array.isArray(block.runs) &&
          block.runs.every((run) => typeof run.text === 'string'),
      ) &&
      version.text === plainText(version.blocks)
    )
      return version;
  } catch {
    return null;
  }
  return null;
}

export async function readVersion(id: string) {
  return load(await ownerDirectory(), id);
}

export async function readOriginal(id: string) {
  return readEntry(await ownerDirectory(), id, 'original', MAX_CV_BYTES);
}

export async function listVersions(): Promise<VersionInfo[]> {
  const owner = await ownerDirectory();
  const entries: VersionInfo[] = [];
  for (const id of await readdir(owner)) {
    const version = await load(owner, id);
    if (!version) continue;
    const { name, createdAt, format } = version;
    entries.push({ id, name, createdAt, format });
  }
  return entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
