'use client';

import { type DesktopAiChoice, pickDesktopAiChoice } from '@jobs-finder/database/desktop-ai';
import { RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Disclosure } from '@/components/factory/disclosure';
import { Button } from '@/components/ui/button';
import { FieldDescription } from '@/components/ui/field';
import { removeDesktopProvider } from '@/lib/settings/actions';
import { suggestedChoice } from '@/lib/settings/model-choice';
import type { DesktopScoringSettings } from '@/lib/settings/queries';
import { AddProviderForm } from './add-provider-form';
import { ModelPicker } from './model-picker';
import { useAiSettings } from './use-ai-settings';
import { useModelCatalog } from './use-model-catalog';

export function DesktopProviderForm({
  settings,
  onboarding = false,
  onSaved,
}: {
  settings: DesktopScoringSettings;
  onboarding?: boolean;
  onSaved?(): void;
}) {
  const router = useRouter();
  const catalog = useModelCatalog();
  const { entries, loading, failed, reload } = catalog;
  const { ai, favorites, error, saved, saving, save, toggleFavorite } = useAiSettings(settings);
  const [draft, setDraft] = useState<DesktopAiChoice | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [removing, startRemoving] = useTransition();

  const stored = ai && pickDesktopAiChoice(ai);
  const choice = onboarding ? (draft ?? suggestedChoice(stored, entries)) : stored;
  const cv = ai?.cv;
  const ready = entries?.find((entry) => entry.id === choice?.provider)?.installed ?? false;
  const noneInstalled = entries !== null && !entries.some((entry) => entry.installed);
  const picker = { settings, catalog, favorites, onToggleFavorite: toggleFavorite };
  const alerts = [
    failed && 'Could not read the models from your CLIs. Check again.',
    noneInstalled &&
      'No supported CLI was found. Install Claude Code, Codex, OpenCode or Grok with your own account and check again.',
    settings.error && `${settings.error} Choose a model to replace it.`,
    !settings.writable && 'The settings file location is not configured. Changes cannot be saved.',
    error,
    removeError,
  ].filter((alert): alert is string => Boolean(alert));

  function remove(id: string) {
    setRemoveError(null);
    startRemoving(async () => {
      const result = await removeDesktopProvider(id).catch(() => null);
      if (!result?.ok) {
        setRemoveError(result?.message ?? 'Could not remove the provider. Try again.');
        return;
      }
      router.refresh();
      await reload();
    });
  }

  return (
    <div className="mt-3 flex flex-col gap-5">
      <div className="flex flex-col gap-4">
        <ModelPicker
          {...picker}
          label="AI model"
          choice={choice}
          className="fc-ai--field"
          onChoose={(next) => (onboarding ? setDraft(next) : save(cv ? { ...next, cv } : next))}
        />
        {!onboarding && stored && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              name="split"
              className="size-4 shrink-0 accent-primary"
              checked={Boolean(cv)}
              disabled={!settings.writable}
              onChange={({ target }) => save(target.checked ? { ...stored, cv: stored } : stored)}
            />
            Read my CV with a different model
          </label>
        )}
        {!onboarding && stored && cv && (
          <ModelPicker
            {...picker}
            label="Model for my CV"
            choice={cv}
            className="fc-ai--field"
            onChoose={(next) => save({ ...stored, cv: next })}
          />
        )}
        {alerts.map((alert) => (
          <p key={alert} role="alert" className="text-sm text-destructive">
            {alert}
          </p>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          {onboarding && (
            <Button
              type="button"
              disabled={saving || !settings.writable || !ready}
              onClick={() => choice && save(cv ? { ...choice, cv } : choice, onSaved)}
            >
              {saving ? 'Saving…' : 'Continue'}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={loading}
            onClick={() => void reload(true)}
          >
            <RefreshCw aria-hidden strokeWidth={1.75} />
            {loading ? 'Checking…' : 'Check again'}
          </Button>
          <span role="status" className="text-sm text-muted-foreground">
            {saved && !onboarding && 'Saved. New calls use this model.'}
          </span>
        </div>
        <FieldDescription>
          The list comes from the CLIs installed on this computer and uses your own accounts. Your
          CV and each posting are sent to the provider you choose, and to nobody else.
        </FieldDescription>
      </div>
      {!onboarding && (
        <Disclosure summary={<>Other providers</>}>
          {settings.customProviders.length > 0 && (
            <ul className="mb-4 flex flex-col gap-2">
              {settings.customProviders.map((provider) => (
                <li key={provider.id} className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate">{provider.label}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={removing}
                    onClick={() => remove(provider.id)}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <AddProviderForm
            disabled={!settings.writable}
            onAdded={() => {
              router.refresh();
              void reload();
            }}
          />
        </Disclosure>
      )}
    </div>
  );
}
