import { loadWorkspaceEnv, type SearchQuery } from '@jobs-finder/database';
import { GetOnBoardSource } from './index';

loadWorkspaceEnv();

/**
 * Manual live smoke; no database access.
 * Run with: pnpm --filter harness exec tsx src/sources/getonboard/smoke.ts [keywords] [geoId] [days]
 */
async function main(): Promise<void> {
  const [keywords = 'developer', geoId = 'remote', days = '7'] = process.argv.slice(2);
  const query = {
    name: 'smoke',
    source: 'GETONBOARD',
    keywords,
    geoId,
    postedWithinSeconds: Number(days) * 86_400,
  } as SearchQuery;

  const startedAt = Date.now();
  const outcome = await new GetOnBoardSource().search(query);
  console.log(`Jobs: ${outcome.jobs.length} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
  console.log(`Warnings: ${outcome.warnings.join('; ') || 'none'}`);
  for (const job of outcome.jobs.slice(0, 2)) {
    console.log(
      JSON.stringify(
        {
          title: job.title,
          company: job.company,
          workMode: job.workMode,
          location: job.location,
          salary: [job.salaryMin, job.salaryMax, job.salaryCurrency],
          seniority: job.seniority,
          employmentType: job.employmentType,
          publishedAt: job.publishedAt,
          url: job.sourceUrl,
          description: job.description?.slice(0, 120),
        },
        null,
        1,
      ),
    );
  }
}

main().catch((error: unknown) => {
  console.error('Smoke failed:', error);
  process.exitCode = 1;
});
