import { loadWorkspaceEnv, prisma } from '@jobs-finder/database';
import { SomewhereSource } from './index';

// Explicit, even though importing ./index also triggers it through config.ts. Relying on
// that would make this file depend on the order of its own imports.
loadWorkspaceEnv();

/**
 * Manual smoke test against the live Somewhere endpoint, driven by a real SearchQuery row.
 *
 * Not an automated test: it hits the network. It exists to answer one question the unit
 * level cannot — does this source, reading a real row, come back with postings that are
 * good enough to persist?
 *
 * Run with: pnpm --filter harness exec tsx src/sources/somewhere/smoke.ts
 */
async function main(): Promise<void> {
  const query = await prisma.searchQuery.findFirst({ where: { source: 'SOMEWHERE' } });
  if (!query) throw new Error('No Somewhere SearchQuery found. Save one in the app first.');

  console.log(`Query: "${query.name}"`);
  console.log(
    `  keywords=${query.keywords} geoId=${query.geoId} postedWithin=${query.postedWithinSeconds}s`,
  );

  const source = new SomewhereSource();
  const startedAt = Date.now();
  const outcome = await source.search(query);
  const elapsedSeconds = ((Date.now() - startedAt) / 1000).toFixed(1);

  console.log(`\nStrategy: ${outcome.strategy}`);
  console.log(`Jobs: ${outcome.jobs.length} in ${elapsedSeconds}s`);
  console.log(`Warnings: ${outcome.warnings.length || 'none'}`);
  for (const warning of outcome.warnings.slice(0, 5)) console.log(`  - ${warning}`);

  const filled = (predicate: (job: (typeof outcome.jobs)[number]) => boolean): string => {
    const count = outcome.jobs.filter(predicate).length;
    const percent = outcome.jobs.length ? Math.round((count / outcome.jobs.length) * 100) : 0;
    return `${count}/${outcome.jobs.length} (${percent}%)`;
  };

  console.log('\nField coverage:');
  console.log(`  description     ${filled((job) => Boolean(job.description))}`);
  console.log(`  publishedAt     ${filled((job) => Boolean(job.publishedAt))}`);
  console.log(`  location        ${filled((job) => Boolean(job.location))}`);
  console.log(`  applicationUrl  ${filled((job) => Boolean(job.applicationUrl))}`);

  const unique = new Set(outcome.jobs.map((job) => job.externalJobId)).size;
  console.log(`\nUnique external ids: ${unique}/${outcome.jobs.length}`);

  // Coverage alone hides the worst failure mode: a field populated everywhere with the
  // SAME value. See linkedin/smoke.ts for the incident this guards against.
  console.log('\nDistinct values (a field with 1 distinct value across many rows is suspect):');
  const distinctness = (label: string, pick: (job: (typeof outcome.jobs)[number]) => unknown) => {
    const values = outcome.jobs.map(pick).filter((value) => value !== undefined && value !== null);
    const distinct = new Set(values.map((value) => String(value))).size;
    const flag = values.length > 2 && distinct === 1 ? '   <-- ALL IDENTICAL' : '';
    console.log(`  ${label.padEnd(15)} ${distinct} distinct / ${values.length} present${flag}`);
  };
  distinctness('applicationUrl', (job) => job.applicationUrl);
  distinctness('location', (job) => job.location);
  distinctness('description', (job) => job.description?.slice(0, 120));

  const sample = outcome.jobs[0];
  if (sample) {
    console.log('\nSample:');
    console.log(`  ${sample.title} — ${sample.company} — ${sample.location ?? 'no location'}`);
    console.log(`  id=${sample.externalJobId} applicationUrl=${sample.applicationUrl ?? '-'}`);
    console.log(`  description: ${sample.description?.slice(0, 100) ?? '(none)'}...`);
  }
}

main()
  .catch((error: unknown) => {
    console.error('Smoke test failed:', error);
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
