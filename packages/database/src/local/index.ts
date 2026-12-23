import { fileURLToPath } from 'node:url';
import type { User } from '../generated/client';
import { createLocalClient } from './client';
import { type ClusterOptions, clusterPaths, startCluster } from './cluster';
import { ensureLocalUser, LOCAL_USER } from './local-user';
import { applyMigrations } from './migrations';

export { createLocalClient } from './client';
export { LOCAL_USER } from './local-user';
export type { MigrationReport } from './migrations';
export {
  ApplicationSending,
  assertNothingSending,
  deleteLocalData,
  resetLocalData,
} from './reset';

export interface LocalDatabaseOptions extends ClusterOptions {
  userDataDir: string;
  migrationsDir?: string;
}

export interface LocalDatabase {
  host: string;
  port: number;
  databaseUrl: string;
  clusterDir: string;
  freshInstall: boolean;
  appliedMigrations: string[];
  user: User;
  logTail(): string[];
  stop(): Promise<void>;
}

const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL('../../prisma/migrations', import.meta.url));

export async function startLocalDatabase(options: LocalDatabaseOptions): Promise<LocalDatabase> {
  const cluster = await startCluster(options.userDataDir, { onLog: options.onLog });

  try {
    const client = createLocalClient(cluster.databaseUrl);
    try {
      const report = await applyMigrations(client, options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR);
      const user = await ensureLocalUser(client);
      return {
        host: cluster.host,
        port: cluster.port,
        databaseUrl: cluster.databaseUrl,
        clusterDir: clusterPaths(options.userDataDir).cluster,
        freshInstall: cluster.freshInstall,
        appliedMigrations: report.applied,
        user,
        logTail: cluster.logTail,
        stop: cluster.stop,
      };
    } finally {
      await client.$disconnect();
    }
  } catch (error) {
    await cluster.stop();
    throw error;
  }
}

export const LOCAL_USER_ID = LOCAL_USER.id;
