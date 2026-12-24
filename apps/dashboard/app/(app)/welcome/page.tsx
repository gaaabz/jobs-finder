import { CV_ROLE_LABELS } from '@jobs-finder/database';
import { redirect } from 'next/navigation';
import { FactoryPanel } from '@/components/factory/factory-panel';
import { Onboarding } from '@/components/onboarding/onboarding';
import { listVersions } from '@/lib/cv/library';
import { readRoleCvOverview } from '@/lib/cv/role-cvs';
import { getActiveProfile, getLatestImport } from '@/lib/profile/queries';
import { locationsForSource } from '@/lib/search/options';
import { readSearchPrefills } from '@/lib/search/queries';
import { getDesktopScoringSettings } from '@/lib/settings/queries';
import { readSkillsData } from '@/lib/skills/queries';

export const metadata = { title: 'Set up · Jobs Finder' };

export default async function WelcomePage() {
  const settings = await getDesktopScoringSettings();
  if (settings === null) redirect('/profile');
  const [latest, active, overview, prefills, versions, skills] = await Promise.all([
    getLatestImport(),
    getActiveProfile(),
    readRoleCvOverview(),
    readSearchPrefills(['LINKEDIN']),
    listVersions().catch(() => null),
    readSkillsData(),
  ]);
  const saved = prefills.LINKEDIN;
  const firstRole = overview.cvs[0]?.role;
  const wanted = (active?.profile.preferredLocations ?? []).map((place) => place.toLowerCase());
  const location = locationsForSource('LINKEDIN').find((option) =>
    wanted.includes(option.label.toLowerCase()),
  );

  return (
    <FactoryPanel
      title="Set up your job search"
      description="Three steps. You can change everything later."
      closeHref={active ? '/' : '/?setup=later'}
    >
      <Onboarding
        settings={settings}
        versions={versions}
        latest={latest}
        profile={active}
        overview={overview}
        skills={skills}
        keywords={
          saved?.keywords ||
          (firstRole ? CV_ROLE_LABELS[firstRole] : (active?.profile.preferredRoles[0] ?? ''))
        }
        locationKey={saved?.locationKey ?? location?.key ?? 'any'}
      />
    </FactoryPanel>
  );
}
