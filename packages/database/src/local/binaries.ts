import { createRequire } from 'node:module';
import { arch, platform } from 'node:os';
import { pathToFileURL } from 'node:url';

export interface PostgresBinaries {
  pg_ctl: string;
  postgres: string;
  initdb: string;
}

const PLATFORM_PACKAGES: Record<string, string> = {
  'win32-x64': 'windows-x64',
  'darwin-arm64': 'darwin-arm64',
  'darwin-x64': 'darwin-x64',
  'linux-x64': 'linux-x64',
  'linux-arm64': 'linux-arm64',
  'linux-arm': 'linux-arm',
  'linux-ia32': 'linux-ia32',
  'linux-ppc64': 'linux-ppc64',
};

export async function loadPostgresBinaries(): Promise<PostgresBinaries> {
  const key = `${platform()}-${arch()}`;
  const suffix = PLATFORM_PACKAGES[key];
  if (!suffix) throw new Error(`No embedded PostgreSQL build for ${key}.`);

  const entry = createRequire(import.meta.url).resolve('embedded-postgres');
  const binaryEntry = createRequire(entry).resolve(`@embedded-postgres/${suffix}`);
  const loaded = (await import(pathToFileURL(binaryEntry).href)) as PostgresBinaries;
  return { pg_ctl: loaded.pg_ctl, postgres: loaded.postgres, initdb: loaded.initdb };
}
