import { readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { copyTree } from './stage-fs';

export interface StoredPackage {
  name: string;
  dir: string;
  deps: string[];
}

export interface ExtraPlacement {
  destination: string;
  source: string;
}

function packageNames(nodeModules: string): { name: string; path: string; link: boolean }[] {
  const found: { name: string; path: string; link: boolean }[] = [];
  for (const entry of readdirSync(nodeModules, { withFileTypes: true })) {
    const path = join(nodeModules, entry.name);
    if (entry.name.startsWith('@')) {
      for (const scoped of readdirSync(path, { withFileTypes: true })) {
        found.push({
          name: `${entry.name}/${scoped.name}`,
          path: join(path, scoped.name),
          link: scoped.isSymbolicLink(),
        });
      }
    } else {
      found.push({ name: entry.name, path, link: entry.isSymbolicLink() });
    }
  }
  return found;
}

function safeRealpath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

export function readStore(storeDir: string): Map<string, StoredPackage> {
  const packages = new Map<string, StoredPackage>();
  const pending: { owner: string; links: string[] }[] = [];

  for (const id of readdirSync(storeDir).sort()) {
    if (id === 'node_modules') continue;
    const nodeModules = join(storeDir, id, 'node_modules');
    const entries = packageNames(nodeModules);
    const real = entries.filter((entry) => !entry.link);
    const links = entries
      .filter((entry) => entry.link)
      .map((entry) => safeRealpath(entry.path))
      .filter((path): path is string => path !== null);
    for (const entry of real) {
      const dir = realpathSync(entry.path);
      packages.set(dir, { name: entry.name, dir, deps: [] });
      pending.push({ owner: dir, links });
    }
  }
  for (const { owner, links } of pending) {
    const pkg = packages.get(owner) as StoredPackage;
    pkg.deps = links.filter((link) => link !== owner && packages.has(link));
  }
  return packages;
}

export async function placeStore(
  store: ReadonlyMap<string, StoredPackage>,
  targetNodeModules: string,
  extras: readonly ExtraPlacement[],
): Promise<void> {
  const top = new Map<string, string>();
  for (const pkg of [...store.values()].sort((a, b) => a.dir.localeCompare(b.dir))) {
    if (!top.has(pkg.name)) top.set(pkg.name, pkg.dir);
  }

  async function emit(
    pkg: StoredPackage,
    destination: string,
    chain: ReadonlySet<string>,
  ): Promise<void> {
    await copyTree(pkg.dir, destination, {
      skip: (relative, isDirectory) => isDirectory && relative === 'node_modules',
    });
    const nextChain = new Set(chain).add(pkg.dir);
    for (const depDir of pkg.deps) {
      const dep = store.get(depDir);
      if (dep === undefined || top.get(dep.name) === dep.dir || nextChain.has(dep.dir)) continue;
      await emit(dep, join(destination, 'node_modules', ...dep.name.split('/')), nextChain);
    }
  }

  for (const [name, dir] of top) {
    await emit(
      store.get(dir) as StoredPackage,
      join(targetNodeModules, ...name.split('/')),
      new Set(),
    );
  }
  for (const extra of extras) {
    const pkg = store.get(realpathSync(extra.source));
    if (pkg === undefined)
      throw new Error(`${extra.source} is not part of the traced package store.`);
    await emit(pkg, extra.destination, new Set());
  }
}
