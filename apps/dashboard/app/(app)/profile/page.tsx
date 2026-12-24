import { MAX_HIGHLIGHTS } from '@jobs-finder/database';
import { Disclosure } from '@/components/factory/disclosure';
import { FactoryPanel } from '@/components/factory/factory-panel';
import { CvLibrary } from '@/components/profile/cv-library';
import { ImportStatus } from '@/components/profile/import-status';
import { ProfileEditor } from '@/components/profile/profile-editor';
import { ProfileReview } from '@/components/profile/profile-review';
import { RoleCvs } from '@/components/profile/role-cvs';
import { SavedSkills } from '@/components/profile/saved-skills';
import { listVersions } from '@/lib/cv/library';
import { readRoleCvOverview } from '@/lib/cv/role-cvs';
import { getActiveProfile, getLatestImport } from '@/lib/profile/queries';
import { isImportInFlight } from '@/lib/profile/types';
import { readSkillsData } from '@/lib/skills/queries';

export const metadata = { title: 'Your profile · Jobs Finder' };

export default async function ProfilePage() {
  const [latest, active, overview, versions, skills] = await Promise.all([
    getLatestImport(),
    getActiveProfile(),
    readRoleCvOverview(),
    listVersions().catch(() => null),
    readSkillsData(),
  ]);
  const busy = latest !== null && isImportInFlight(latest.status);

  return (
    <FactoryPanel
      title="Your CV and profile"
      description="Every job is scored against this."
      width="wide"
    >
      <div className="flex flex-col gap-8">
        <RoleCvs key={`${latest?.id}-${latest?.status}-${overview.selected}`} overview={overview} />
        <SavedSkills data={skills} />
        <section aria-labelledby="cv-source-title" className="flex flex-col gap-3">
          <h3 id="cv-source-title" className="fc-section">
            {overview.cvs.length > 0 ? 'Update your CV' : 'Your CV'}
          </h3>
          <CvLibrary
            key={overview.targets.join()}
            versions={versions}
            targets={overview.targets}
            busy={busy}
          />
          {latest !== null && latest.status !== 'ACCEPTED' && <ImportStatus initial={latest} />}
          {latest?.proposalError != null && (
            <p className="text-sm text-destructive">
              The proposal could not be read ({latest.proposalError}). Upload the CV again.
            </p>
          )}
        </section>
        {latest?.proposal != null && (
          <ProfileReview
            key={latest.id}
            importId={latest.id}
            proposal={latest.proposal}
            current={active?.profile ?? null}
            maxHighlights={MAX_HIGHLIGHTS}
          />
        )}
        <Disclosure
          summary={
            active === null ? 'Fill in your profile by hand' : 'Edit your profile and exclusions'
          }
        >
          <ProfileEditor
            key={active?.updatedAt ?? 'new'}
            profileId={active?.id ?? null}
            initial={active?.profile ?? null}
            maxHighlights={MAX_HIGHLIGHTS}
          />
        </Disclosure>
      </div>
    </FactoryPanel>
  );
}
