import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { build as bundle } from 'esbuild';
import { buildToolEnv, DESKTOP_ENV } from '../src/launch-env';
import { collectRuntimePackages, installPackages } from './lib/closure';
import { preserveBytes } from './lib/guard';
import {
  DASHBOARD_DIR,
  DATABASE_DIR,
  DESKTOP_DIR,
  HARNESS_DIR,
  PRODUCT_NAME,
  STAGE_APP_DIR,
  STAGE_DIR,
  WINDOWS_ICON,
} from './lib/paths';
import { placeStore, readStore } from './lib/pnpm-store';
import { runNode } from './lib/run';
import { auditTree, copyTree } from './lib/stage-fs';

const NEXT_ENV_FILE = join(DASHBOARD_DIR, 'next-env.d.ts');
const STANDALONE_DIR = join(DASHBOARD_DIR, '.next', 'standalone');
const STANDALONE_APP = join('apps', 'dashboard');
const BANNER = [
  "import { createRequire as __jfCreateRequire } from 'node:module';",
  'const require = __jfCreateRequire(import.meta.url);',
].join('\n');
const RUNTIME_EXTERNALS = ['embedded-postgres'];

function flag(name: string): boolean {
  return process.argv.includes(name);
}

async function buildDashboard(): Promise<void> {
  const nextBin = createRequire(join(DASHBOARD_DIR, 'package.json')).resolve('next/dist/bin/next');
  const env = buildToolEnv(process.env, {
    [DESKTOP_ENV.FLAG]: '1',
    [DESKTOP_ENV.BUILD]: '1',
  });
  await preserveBytes(NEXT_ENV_FILE, () => runNode([nextBin, 'build'], DASHBOARD_DIR, env));
}

async function bundleSources(): Promise<void> {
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
    bundle: true,
    platform: 'node',
    format: 'cjs',
    entryPoints: ['cv-preload', 'apply-preload'].map((name) =>
      join(DESKTOP_DIR, 'src', `${name}.ts`),
    ),
    outdir: join(STAGE_APP_DIR, 'dist'),
    outExtension: { '.js': '.cjs' },
    external: ['electron'],
  });

  await bundle({
    ...common,
    entryPoints: [join(DESKTOP_DIR, 'src', 'main.ts')],
    outfile: join(STAGE_APP_DIR, 'dist', 'main.mjs'),
    tsconfig: join(DESKTOP_DIR, 'tsconfig.json'),
    external: ['electron', 'pg-native', ...RUNTIME_EXTERNALS],
  });

  await bundle({
    ...common,
    entryPoints: {
      index: join(HARNESS_DIR, 'src', 'index.ts'),
    },
    outdir: join(STAGE_APP_DIR, 'harness'),
    outExtension: { '.js': '.mjs' },
    tsconfig: join(HARNESS_DIR, 'tsconfig.json'),
    external: ['pg-native'],
  });

  await bundle({
    ...common,
    entryPoints: { launcher: join(DESKTOP_DIR, 'src', 'harness-launcher.ts') },
    outdir: join(STAGE_APP_DIR, 'harness'),
    outExtension: { '.js': '.mjs' },
    tsconfig: join(DESKTOP_DIR, 'tsconfig.json'),
  });
}

interface AliasEntry {
  alias: string;
  path: string;
}

function listAliases(directory: string): AliasEntry[] {
  const aliases: AliasEntry[] = [];
  if (!existsSync(directory)) return aliases;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.name.startsWith('@') && !entry.isSymbolicLink()) {
      for (const scoped of readdirSync(path)) {
        aliases.push({ alias: `${entry.name}/${scoped}`, path: join(path, scoped) });
      }
    } else {
      aliases.push({ alias: entry.name, path });
    }
  }
  return aliases;
}

function storeSource(storeDir: string, linked: string): string {
  const match = /\.pnpm[\\/](.+?)[\\/]node_modules[\\/](.+)$/.exec(realpathSync(linked));
  if (!match) throw new Error(`${linked} does not point into the pnpm store.`);
  return join(storeDir, match[1] as string, 'node_modules', ...(match[2] as string).split(/[\\/]/));
}

async function stageServer(): Promise<void> {
  const target = join(STAGE_APP_DIR, 'server');
  if (!existsSync(join(STANDALONE_DIR, STANDALONE_APP, 'server.js'))) {
    throw new Error(`The standalone server was not produced at ${STANDALONE_DIR}.`);
  }
  const storeDir = join(STANDALONE_DIR, 'node_modules', '.pnpm');
  const dashboardNext = join(STANDALONE_APP, '.next').replaceAll('\\', '/');
  const skipped = new Set([
    'node_modules',
    `${STANDALONE_APP.replaceAll('\\', '/')}/node_modules`,
    `${dashboardNext}/node_modules`,
    `${dashboardNext}/cache`,
    `${dashboardNext}/standalone`,
  ]);
  await copyTree(STANDALONE_DIR, target, {
    skip: (relative, isDirectory) =>
      (isDirectory && skipped.has(relative)) ||
      relative.endsWith('.tsbuildinfo') ||
      relative.endsWith('.map'),
  });

  const appTarget = join(target, STANDALONE_APP);
  const aliasRoot = join(STANDALONE_DIR, STANDALONE_APP, '.next', 'node_modules');
  const extras = listAliases(aliasRoot).map((entry) => ({
    destination: join(appTarget, '.next', 'node_modules', ...entry.alias.split('/')),
    source: storeSource(storeDir, entry.path),
  }));
  await placeStore(readStore(storeDir), join(target, 'node_modules'), extras);

  await copyTree(join(DASHBOARD_DIR, '.next', 'static'), join(appTarget, '.next', 'static'), {});
  await copyTree(join(DASHBOARD_DIR, 'public'), join(appTarget, 'public'), {});
}

async function stageMigrations(): Promise<void> {
  const source = join(DATABASE_DIR, 'prisma', 'migrations');
  await copyTree(source, join(STAGE_APP_DIR, 'migrations'), {
    skip: (relative, isDirectory) =>
      !isDirectory && !relative.endsWith('/migration.sql') && relative !== 'migration_lock.toml',
  });
}

async function stageRuntimeModules(): Promise<string[]> {
  const packages = collectRuntimePackages(RUNTIME_EXTERNALS, DATABASE_DIR);
  await installPackages(packages, join(STAGE_APP_DIR, 'node_modules'));
  return packages.map((pkg) => `${pkg.name}@${pkg.version}`);
}

async function writeManifest(): Promise<void> {
  const desktopManifest = (await import('../package.json', { with: { type: 'json' } })).default;
  const electronManifest = createRequire(join(DESKTOP_DIR, 'package.json'))(
    'electron/package.json',
  ) as {
    version: string;
  };
  const manifest = {
    name: 'jobs-finder',
    productName: PRODUCT_NAME,
    version: desktopManifest.version,
    description: desktopManifest.description,
    type: 'module',
    main: 'dist/main.mjs',
    electronVersion: electronManifest.version,
  };
  await writeFile(join(STAGE_APP_DIR, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

async function main(): Promise<void> {
  if (!flag('--skip-next')) await buildDashboard();
  await rm(STAGE_DIR, { recursive: true, force: true });
  await mkdir(STAGE_APP_DIR, { recursive: true });
  await bundleSources();
  await copyFile(WINDOWS_ICON, join(STAGE_APP_DIR, 'dist', 'icon.ico'));
  await stageServer();
  await stageMigrations();
  const runtime = await stageRuntimeModules();
  await writeManifest();

  const findings = await auditTree(STAGE_APP_DIR);
  if (findings.length > 0) {
    throw new Error(
      `The staged app is not clean:\n${findings.map((f) => `  ${f.reason}: ${f.path}`).join('\n')}`,
    );
  }
  const top = (await readdir(STAGE_APP_DIR)).sort().join(', ');
  console.log(`staged ${STAGE_APP_DIR} [${top}] runtime: ${runtime.join(', ')}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
