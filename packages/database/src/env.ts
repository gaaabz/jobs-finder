import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';

/**
 * Loads the workspace-root .env by walking up from this file.
 *
 * Every package would otherwise need its own copy of DATABASE_URL, which means the
 * database password living in three files and drifting the first time it rotates.
 * One file, resolved from wherever the process happens to be started.
 *
 * Only for command line tools: the desktop app sets its own DATABASE_URL.
 */
export function loadWorkspaceEnv(): string | null {
  if (process.env.JOBS_FINDER_DESKTOP === '1') return null;
  let directory = dirname(fileURLToPath(import.meta.url));

  for (let depth = 0; depth < 10; depth++) {
    const envPath = join(directory, '.env');
    // pnpm-workspace.yaml marks the root, so the search stops there instead of
    // wandering into the user's home directory.
    if (existsSync(envPath)) {
      loadDotenv({ path: envPath, quiet: true });
      return envPath;
    }
    if (existsSync(join(directory, 'pnpm-workspace.yaml'))) break;

    const parent = resolve(directory, '..');
    if (parent === directory) break;
    directory = parent;
  }

  return null;
}
