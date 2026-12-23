import { Disclosure } from '@/components/factory/disclosure';
import { FactoryControls } from '@/components/factory/factory-controls';
import { FactoryPanel } from '@/components/factory/factory-panel';
import { AtsCatalogEditor } from '@/components/settings/ats-catalog-editor';
import { DeleteData } from '@/components/settings/delete-data';
import { DesktopProviderForm } from '@/components/settings/desktop-provider-form';
import { getDesktopScoringSettings } from '@/lib/settings/queries';

export const metadata = { title: 'Settings · Jobs Finder' };

export default async function SettingsPage() {
  const settings = await getDesktopScoringSettings();

  return (
    <FactoryPanel title="Settings" description="Changes apply to new searches and scores.">
      <div className="flex flex-col gap-8">
        {settings && (
          <section aria-labelledby="settings-model">
            <h3 id="settings-model" className="fc-section mb-4">
              AI model
            </h3>
            <DesktopProviderForm settings={settings} />
          </section>
        )}
        <section aria-labelledby="settings-scoring">
          <h3 id="settings-scoring" className="fc-section mb-4">
            Scoring
          </h3>
          <FactoryControls />
        </section>
        <Disclosure summary={<>Company job boards</>}>
          <p className="mb-4 text-sm text-muted-foreground">
            The Greenhouse, Lever and Ashby boards that ATS searches can read.
          </p>
          <AtsCatalogEditor />
        </Disclosure>
        <section aria-labelledby="settings-data">
          <h3 id="settings-data" className="fc-section mb-4">
            Your data
          </h3>
          <DeleteData />
        </section>
      </div>
    </FactoryPanel>
  );
}
