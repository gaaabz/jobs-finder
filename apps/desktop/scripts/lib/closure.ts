import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { copyTree } from './stage-fs';

export interface RuntimePackage {
  name: string;
  version: string;
  dir: string;
}

interface Manifest {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

function findPackageDir(name: string, from: string): string | null {
  let directory = from;
  for (;;) {
    const candidate = join(directory, 'node_modules', ...name.split('/'));
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

function readManifest(dir: string): Manifest {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Manifest;
}

export function collectRuntimePackages(
  entries: readonly string[],
  fromDir: string,
): RuntimePackage[] {
  const found = new Map<string, RuntimePackage>();
  const queue: { name: string; from: string; optional: boolean; requiredBy: string }[] =
    entries.map((name) => ({ name, from: fromDir, optional: false, requiredBy: 'the entry list' }));

  while (queue.length > 0) {
    const item = queue.shift() as (typeof queue)[number];
    const dir = findPackageDir(item.name, item.from);
    if (dir === null) {
      if (item.optional) continue;
      throw new Error(`Cannot resolve ${item.name} (required by ${item.requiredBy}).`);
    }
    const manifest = readManifest(dir);
    const key = `${item.name}@${manifest.version ?? '0.0.0'}`;
    if (found.has(key)) continue;
    found.set(key, { name: item.name, version: manifest.version ?? '0.0.0', dir });
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      queue.push({ name: dependency, from: dir, optional: false, requiredBy: item.name });
    }
    for (const dependency of Object.keys(manifest.optionalDependencies ?? {})) {
      queue.push({ name: dependency, from: dir, optional: true, requiredBy: item.name });
    }
  }
  return [...found.values()];
}

export async function installPackages(
  packages: readonly RuntimePackage[],
  nodeModulesDir: string,
): Promise<void> {
  const seen = new Map<string, string>();
  for (const pkg of packages) {
    const previous = seen.get(pkg.name);
    if (previous !== undefined && previous !== pkg.version) {
      throw new Error(`Two versions of ${pkg.name} are required (${previous} and ${pkg.version}).`);
    }
    seen.set(pkg.name, pkg.version);
  }
  for (const pkg of packages) {
    await copyTree(pkg.dir, join(nodeModulesDir, ...pkg.name.split('/')), {
      skip: (relative, isDirectory) => isDirectory && relative === 'node_modules',
    });
  }
}
