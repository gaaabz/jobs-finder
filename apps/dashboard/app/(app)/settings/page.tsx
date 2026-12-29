import { FactoryPanel } from '@/components/factory/factory-panel';
import { SettingsTabs } from '@/components/settings/settings-tabs';
import { getDesktopScoringSettings } from '@/lib/settings/queries';

export const metadata = { title: 'Settings · Jobs Finder' };

export default async function SettingsPage() {
  const settings = await getDesktopScoringSettings();

  return (
    <FactoryPanel
      title="Settings"
      description="AI model, scoring, searches, updates and what is stored on this computer."
      width="wide"
    >
      <SettingsTabs settings={settings} />
    </FactoryPanel>
  );
}
