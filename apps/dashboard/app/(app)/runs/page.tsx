import Link from 'next/link';
import { FactoryPanel } from '@/components/factory/factory-panel';
import { RunsAutoRefresh } from '@/components/runs/runs-auto-refresh';
import { RunsSection } from '@/components/runs/runs-section';
import { readRunsOverview } from '@/lib/runs/queries';
import { searchSettingsHref } from '@/lib/search/links';

export const metadata = { title: 'Search history · Jobs Finder' };

export default async function RunsPage() {
  const { inFlight, recent } = await readRunsOverview();
  const running = inFlight.filter((run) => run.status === 'RUNNING');
  const pending = inFlight.filter((run) => run.status === 'QUEUED');

  return (
    <FactoryPanel
      title="Search history"
      description="What each search found and how it ended."
      width="wide"
    >
      <div className="flex flex-col gap-6">
        <RunsAutoRefresh active={inFlight.length > 0} />
        <p className="text-sm text-muted-foreground">
          What each search looks for is in{' '}
          <Link href={searchSettingsHref()} className="fc-notice__link">
            Search settings
          </Link>
          .
        </p>
        {running.length > 0 && <RunsSection title="Running" rows={running} />}
        {pending.length > 0 && <RunsSection title="Waiting to start" rows={pending} />}
        <RunsSection
          title="Recent"
          rows={recent}
          empty={{
            headline: 'No finished searches yet',
            hint: 'Finished searches show up here.',
          }}
        />
      </div>
    </FactoryPanel>
  );
}
