import { FactoryPanel } from '@/components/factory/factory-panel';
import { RunsLive } from '@/components/runs/runs-live';
import { readRunsOverview } from '@/lib/runs/queries';

export const metadata = { title: 'Search history · Jobs Finder' };

export default async function RunsPage() {
  return (
    <FactoryPanel
      title="Search history"
      description="What each search found and how it ended."
      width="wide"
    >
      <RunsLive initial={await readRunsOverview()} />
    </FactoryPanel>
  );
}
