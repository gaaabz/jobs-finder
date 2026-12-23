import type { ReactNode } from 'react';
import { JobFactory } from '@/components/factory/job-factory';
import { SEARCH_CONFIGS } from '@/components/search/source-configs';
import { readRoleCvOverview } from '@/lib/cv/role-cvs';
import { readFactorySnapshot } from '@/lib/factory/snapshot';
import { readSearchPrefills } from '@/lib/search/queries';
import { requireUser } from '@/lib/session';
import {
  getDesktopScoringSettings,
  getEnabledSources,
  getMinimumScore,
} from '@/lib/settings/queries';

export default async function FactoryLayout({ children }: { children: ReactNode }) {
  const [, snapshot, minimumScore, prefills, enabledSources, desktop, { cvs }] = await Promise.all([
    requireUser(),
    readFactorySnapshot(),
    getMinimumScore(),
    readSearchPrefills(SEARCH_CONFIGS.map((config) => config.source)),
    getEnabledSources(),
    getDesktopScoringSettings(),
    readRoleCvOverview(),
  ]);

  return (
    <JobFactory
      ai={desktop}
      cvRoles={cvs.map((cv) => cv.role)}
      snapshot={snapshot}
      minimumScore={minimumScore}
      prefills={prefills}
      enabledSources={enabledSources}
    >
      {children}
    </JobFactory>
  );
}
