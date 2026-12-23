import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface AppLayout {
  root: string;
  main: string;
  serverRoot: string;
  serverEntry: string;
  harnessLauncher: string;
  migrationsDir: string;
}

export interface DevLayout {
  repoRoot: string;
  main: string;
  dashboardDir: string;
  nextBin: string;
  harnessLauncher: string;
  migrationsDir: string;
}

export const SERVER_ENTRY_SEGMENTS = ['apps', 'dashboard', 'server.js'] as const;

export function resolveLayout(mainUrl: string): AppLayout {
  const main = fileURLToPath(mainUrl);
  const root = dirname(dirname(main));
  const serverRoot = join(root, 'server');
  return {
    root,
    main,
    serverRoot,
    serverEntry: join(serverRoot, ...SERVER_ENTRY_SEGMENTS),
    harnessLauncher: join(root, 'harness', 'launcher.mjs'),
    migrationsDir: join(root, 'migrations'),
  };
}

export function resolveDevLayout(mainUrl: string): DevLayout {
  const main = fileURLToPath(mainUrl);
  const outDir = dirname(main);
  const repoRoot = dirname(dirname(dirname(dirname(outDir))));
  const dashboardDir = join(repoRoot, 'apps', 'dashboard');
  return {
    repoRoot,
    main,
    dashboardDir,
    nextBin: join(dashboardDir, 'node_modules', 'next', 'dist', 'bin', 'next'),
    harnessLauncher: join(outDir, 'harness', 'launcher.mjs'),
    migrationsDir: join(repoRoot, 'packages', 'database', 'prisma', 'migrations'),
  };
}
