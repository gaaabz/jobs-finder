import { existsSync, realpathSync } from 'node:fs';
import { copyFile, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { build as bundle } from 'esbuild';
import { DEV_FLAG } from '../src/dev';
import { preserveBytes } from './lib/guard';
import { DASHBOARD_DIR, DATABASE_DIR, DESKTOP_DIR, HARNESS_DIR, WINDOWS_ICON } from './lib/paths';

export const DEV_OUT_DIR = join(DESKTOP_DIR, 'dist', 'dev');
export const DEV_USER_DATA_DIR = join(DESKTOP_DIR, 'dist', 'dev-user-data');
export const NEXT_ENV_FILE = join(DASHBOARD_DIR, 'next-env.d.ts');
export const DASHBOARD_AGENTS_FILE = join(DASHBOARD_DIR, 'AGENTS.md');

const RUNTIME_EXTERNALS = ['embedded-postgres'];
const BANNER = [
  "import { createRequire as __jfCreateRequire } from 'node:module';",
  'const require = __jfCreateRequire(import.meta.url);',
].join('\n');

async function linkEmbeddedPostgres(outDir: string): Promise<void> {
  const linked = join(DATABASE_DIR, 'node_modules', 'embedded-postgres');
  if (!existsSync(join(linked, 'package.json'))) {
    throw new Error(`embedded-postgres is not installed at ${linked}.`);
  }
  const nodeModules = join(outDir, 'node_modules');
  await mkdir(nodeModules, { recursive: true });
  await symlink(
    realpathSync(linked),
    join(nodeModules, 'embedded-postgres'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
}

export async function buildDevBundles(outDir: string = DEV_OUT_DIR): Promise<void> {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(join(outDir, 'harness'), { recursive: true });

  await bundle({
    bundle: true,
    platform: 'node',
    format: 'cjs',
    entryPoints: ['cv-preload', 'apply-preload'].map((name) =>
      join(DESKTOP_DIR, 'src', `${name}.ts`),
    ),
    outdir: outDir,
    outExtension: { '.js': '.cjs' },
    external: ['electron'],
  });

  const common = {
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: false,
    legalComments: 'none',
    logLevel: 'warning',
    banner: { js: BANNER },
  } as const;

  await bundle({
    ...common,
    entryPoints: [join(DESKTOP_DIR, 'src', 'main.ts')],
    outfile: join(outDir, 'main.mjs'),
    tsconfig: join(DESKTOP_DIR, 'tsconfig.json'),
    external: ['electron', 'pg-native', ...RUNTIME_EXTERNALS],
  });

  await bundle({
    ...common,
    entryPoints: {
      index: join(HARNESS_DIR, 'src', 'index.ts'),
    },
    outdir: join(outDir, 'harness'),
    outExtension: { '.js': '.mjs' },
    tsconfig: join(HARNESS_DIR, 'tsconfig.json'),
    external: ['pg-native'],
  });

  await bundle({
    ...common,
    entryPoints: { launcher: join(DESKTOP_DIR, 'src', 'harness-launcher.ts') },
    outdir: join(outDir, 'harness'),
    outExtension: { '.js': '.mjs' },
    tsconfig: join(DESKTOP_DIR, 'tsconfig.json'),
  });

  await copyFile(WINDOWS_ICON, join(outDir, 'icon.ico'));
  await linkEmbeddedPostgres(outDir);
  await writeFile(
    join(outDir, 'package.json'),
    `${JSON.stringify(
      {
        name: 'jobs-finder-dev',
        productName: 'Jobs Finder Dev',
        version: '0.0.0',
        private: true,
        type: 'module',
        main: 'main.mjs',
      },
      null,
      2,
    )}\n`,
  );
}

export function electronBinary(): string {
  return createRequire(join(DESKTOP_DIR, 'package.json'))('electron') as string;
}

export function devElectronArgs(userDataDir: string, extraArgs: readonly string[] = []): string[] {
  const args = [DEV_OUT_DIR, DEV_FLAG];
  const forwarded = extraArgs.filter((arg) => arg !== '--');
  const hasUserData = forwarded.some((arg) => arg.startsWith('--user-data-dir='));
  if (!hasUserData) args.push(`--user-data-dir=${userDataDir}`);
  return [...args, ...forwarded];
}

export function runWithPreservedDashboardFiles<T>(action: () => Promise<T>): Promise<T> {
  return preserveBytes(NEXT_ENV_FILE, () => preserveBytes(DASHBOARD_AGENTS_FILE, action));
}
