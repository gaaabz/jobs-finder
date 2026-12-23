import { loadWorkspaceEnv, type SearchQuery } from '@jobs-finder/database';
import { AtsSource } from './index';

loadWorkspaceEnv();

/**
 * Manual live smoke; reads the enabled AtsCompany rows.
 * Run with: pnpm --filter harness exec tsx src/sources/ats/smoke.ts [keywords] [scope] [days]
 */
async function main(): Promise<void> {
  const [keywords = 'engineer, developer', geoId = 'remote-latam', days = '30'] =
    process.argv.slice(2);
  const query = {
    name: 'smoke',
    source: 'ATS',
    keywords,
    geoId,
    postedWithinSeconds: Number(days) * 86_400,
  } as SearchQuery;

  const startedAt = Date.now();
  const outcome = await new AtsSource().search(query);
  console.log(`Jobs: ${outcome.jobs.length} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
  console.log(`Warnings: ${outcome.warnings.join('; ') || 'none'}`);
  for (const job of outcome.jobs.slice(0, 3)) {
    console.log(
      JSON.stringify({
        company: job.company,
        title: job.title,
        location: job.location,
        salary: [job.salaryMin, job.salaryMax, job.salaryCurrency],
        publishedAt: job.publishedAt,
        url: job.sourceUrl,
      }),
    );
  }
}

main().catch((error: unknown) => {
  console.error('Smoke failed:', error);
  process.exitCode = 1;
});
