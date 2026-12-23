import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PrismaClient } from '../generated/client';

export interface MigrationReport {
  applied: string[];
  alreadyApplied: string[];
}

interface AppliedRow {
  migration_name: string;
  checksum: string;
  finished_at: Date | null;
  rolled_back_at: Date | null;
}

const CREATE_HISTORY_TABLE = `CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
  "id" VARCHAR(36) PRIMARY KEY NOT NULL,
  "checksum" VARCHAR(64) NOT NULL,
  "finished_at" TIMESTAMPTZ,
  "migration_name" VARCHAR(255) NOT NULL,
  "logs" TEXT,
  "rolled_back_at" TIMESTAMPTZ,
  "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "applied_steps_count" INTEGER NOT NULL DEFAULT 0
)`;

async function listMigrations(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export async function applyMigrations(
  client: PrismaClient,
  directory: string,
): Promise<MigrationReport> {
  await client.$executeRawUnsafe(CREATE_HISTORY_TABLE);

  const rows = await client.$queryRawUnsafe<AppliedRow[]>(
    'SELECT "migration_name", "checksum", "finished_at", "rolled_back_at" FROM "_prisma_migrations"',
  );
  const history = new Map<string, AppliedRow>();
  for (const row of rows) {
    if (row.rolled_back_at === null) history.set(row.migration_name, row);
  }

  const report: MigrationReport = { applied: [], alreadyApplied: [] };

  for (const name of await listMigrations(directory)) {
    const sql = await readFile(join(directory, name, 'migration.sql'), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    const previous = history.get(name);

    if (previous) {
      if (previous.finished_at === null) {
        throw new Error(`Migration ${name} was left unfinished in the local database.`);
      }
      if (previous.checksum !== checksum) {
        throw new Error(`Migration ${name} changed after it was applied to the local database.`);
      }
      report.alreadyApplied.push(name);
      continue;
    }

    await client.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(sql);
      await tx.$executeRawUnsafe(
        `INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "applied_steps_count")
         VALUES ($1, $2, now(), $3, 1)`,
        randomUUID(),
        checksum,
        name,
      );
    });
    report.applied.push(name);
  }

  return report;
}
