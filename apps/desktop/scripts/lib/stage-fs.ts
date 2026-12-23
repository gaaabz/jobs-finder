import { copyFile, mkdir, readdir, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';

const FORBIDDEN_EXACT = new Set([
  '.git',
  '.gitmodules',
  '.codegraph',
  '.claude',
  '.agents',
  '.atl',
  '.impeccable',
  '.npmrc',
  '.netrc',
  '.pgpass',
  'credentials.json',
  'secrets.json',
]);

const FORBIDDEN_PATTERNS: readonly RegExp[] = [
  /^\.env($|\.)/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
];

export function isForbiddenName(name: string): boolean {
  if (FORBIDDEN_EXACT.has(name)) return true;
  return FORBIDDEN_PATTERNS.some((pattern) => pattern.test(name));
}

export interface CopyOptions {
  skip?: (relativePath: string, isDirectory: boolean) => boolean;
}

export interface CopyStats {
  files: number;
  bytes: number;
}

async function walk(
  source: string,
  destination: string,
  relative: string,
  options: CopyOptions,
  chain: ReadonlySet<string>,
  stats: CopyStats,
): Promise<void> {
  const real = await realpath(source);
  if (chain.has(real)) return;
  const nextChain = new Set(chain).add(real);
  await mkdir(destination, { recursive: true });

  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (isForbiddenName(entry.name)) continue;
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    const rel = relative === '' ? entry.name : `${relative}/${entry.name}`;
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(from);
    } catch {
      continue;
    }
    const isDirectory = info.isDirectory();
    if (options.skip?.(rel, isDirectory)) continue;
    if (isDirectory) {
      await walk(from, to, rel, options, nextChain, stats);
    } else if (info.isFile()) {
      await copyFile(from, to);
      stats.files += 1;
      stats.bytes += info.size;
    }
  }
}

export async function copyTree(
  source: string,
  destination: string,
  options: CopyOptions,
): Promise<CopyStats> {
  const stats: CopyStats = { files: 0, bytes: 0 };
  await walk(source, destination, '', options, new Set(), stats);
  return stats;
}

export const FINDING = {
  SYMLINK: 'symlink',
  FORBIDDEN_NAME: 'forbidden-name',
} as const;

export type FindingReason = (typeof FINDING)[keyof typeof FINDING];

export interface AuditFinding {
  path: string;
  reason: FindingReason;
}

export async function auditTree(root: string): Promise<AuditFinding[]> {
  const findings: AuditFinding[] = [];
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop() as string;
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isSymbolicLink()) findings.push({ path, reason: FINDING.SYMLINK });
      else if (isForbiddenName(entry.name)) findings.push({ path, reason: FINDING.FORBIDDEN_NAME });
      else if (entry.isDirectory()) pending.push(path);
    }
  }
  return findings;
}
