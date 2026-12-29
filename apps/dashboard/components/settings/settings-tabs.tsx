'use client';

import { Bot, Database, Gauge, type LucideIcon, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { Tabs } from 'radix-ui';
import type { ReactNode } from 'react';
import { FactoryControls } from '@/components/factory/factory-controls';
import { SearchLinks } from '@/components/search/search-links';
import type { DesktopScoringSettings } from '@/lib/settings/queries';
import { AppUpdates } from './app-updates';
import { DeleteData } from './delete-data';
import { DesktopProviderForm } from './desktop-provider-form';

interface Section {
  id: string;
  label: string;
  icon: LucideIcon;
  detail: string;
  content: ReactNode;
}

export function SettingsTabs({ settings }: { settings: DesktopScoringSettings | null }) {
  const sections: Section[] = [
    ...(settings
      ? [
          {
            id: 'model',
            label: 'AI model',
            icon: Bot,
            detail: 'The model that reads your CV and scores each job.',
            content: <DesktopProviderForm settings={settings} />,
          },
        ]
      : []),
    {
      id: 'scoring',
      label: 'Scoring',
      icon: Gauge,
      detail: 'What counts as a good job and how many are scored at once.',
      content: <FactoryControls />,
    },
    {
      id: 'searches',
      label: 'Searches',
      icon: SlidersHorizontal,
      detail: 'What each source looks for, company boards and automatic searches.',
      content: <SearchLinks />,
    },
    {
      id: 'updates',
      label: 'App updates',
      icon: RefreshCw,
      detail: 'The installed app also looks for a new version every hour.',
      content: <AppUpdates />,
    },
    {
      id: 'data',
      label: 'Your data',
      icon: Database,
      detail: 'Choose what to delete from this computer. The rest stays as it is.',
      content: <DeleteData />,
    },
  ];

  return (
    <Tabs.Root className="fc-settings" orientation="vertical" defaultValue={sections[0]?.id}>
      <Tabs.List className="fc-settings__rail" aria-label="Settings">
        {sections.map(({ id, label, icon: Icon }) => (
          <Tabs.Trigger key={id} value={id} className="fc-settings__tab">
            <Icon aria-hidden strokeWidth={1.75} />
            {label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      {sections.map(({ id, label, detail, content }) => (
        <Tabs.Content key={id} value={id} forceMount className="fc-settings__pane">
          <div>
            <h3 className="fc-section">{label}</h3>
            <p className="mt-1 text-sm text-muted-foreground">{detail}</p>
          </div>
          {content}
        </Tabs.Content>
      ))}
    </Tabs.Root>
  );
}
