import { FactoryControls } from '@/components/factory/factory-controls';
import { FactoryPanel } from '@/components/factory/factory-panel';
import { SearchLinks } from '@/components/search/search-links';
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
        <section aria-labelledby="settings-searches">
          <h3 id="settings-searches" className="fc-section mb-1">
            Searches
          </h3>
          <p className="mb-4 text-sm text-muted-foreground">
            What each source looks for, company boards and automatic searches.
          </p>
          <SearchLinks />
        </section>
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
