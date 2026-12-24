'use client';

import {
  CLI_DEFAULT,
  DEFAULT_DESKTOP_PROVIDER,
  type DesktopAiChoice,
  type DesktopAiSettings,
  type DesktopProviderCatalogEntry,
  type DesktopProviderModel,
  getDesktopProviderDefinitions,
  parseDesktopAiSettings,
} from '@jobs-finder/database/desktop-ai';
import { RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState, useTransition } from 'react';
import { Disclosure } from '@/components/factory/disclosure';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { removeDesktopProvider, updateDesktopAiSettings } from '@/lib/settings/actions';
import type { DesktopScoringSettings } from '@/lib/settings/queries';
import { AddProviderForm } from './add-provider-form';
import { useModelCatalog } from './use-model-catalog';

const FAST_CLAUDE_MODEL = 'haiku';

const DEFAULT_MODEL: DesktopProviderModel = {
  id: CLI_DEFAULT,
  label: 'CLI default',
  efforts: [],
  defaultEffort: null,
  supportsThinkingOff: false,
};

export function choiceSummary({ provider, model, effort }: DesktopAiChoice) {
  const label =
    getDesktopProviderDefinitions().find((entry) => entry.id === provider)?.label ?? provider;
  const name = !model || model === CLI_DEFAULT ? `${label} default` : model;
  return effort ? `${name} · ${effort}` : name;
}

function initialModel(entry: DesktopProviderCatalogEntry): string {
  return entry.models.some((model) => model.id === FAST_CLAUDE_MODEL)
    ? FAST_CLAUDE_MODEL
    : CLI_DEFAULT;
}

function suggestedChoice(
  saved: DesktopAiChoice | null,
  entries: DesktopProviderCatalogEntry[] | null,
): DesktopAiChoice {
  if (saved?.model) return saved;
  const provider = saved?.provider ?? DEFAULT_DESKTOP_PROVIDER;
  const entry =
    entries?.find((candidate) => candidate.id === provider && candidate.installed) ??
    entries?.find((candidate) => candidate.installed);
  return entry
    ? { provider: entry.id, model: initialModel(entry) }
    : { provider, model: CLI_DEFAULT };
}

function modelsFor(
  entry: DesktopProviderCatalogEntry | undefined,
  { model, effort }: DesktopAiChoice,
  loaded: boolean,
): DesktopProviderModel[] {
  const listed = entry?.models ?? [];
  const models = listed.some((candidate) => candidate.id === CLI_DEFAULT)
    ? listed
    : [DEFAULT_MODEL, ...listed];
  if (!model || models.some((candidate) => candidate.id === model)) return models;
  return [
    {
      ...DEFAULT_MODEL,
      id: model,
      label: loaded ? `${model} (saved, not listed by this CLI)` : model,
      efforts: effort ? [effort] : [],
    },
    ...models,
  ];
}

function statusOf(entry: DesktopProviderCatalogEntry): string {
  if (!entry.installed) return entry.status === 'missing' ? 'Not installed' : 'Not responding';
  if (entry.status === 'error') return 'Models not available';
  const listed = entry.models.filter((model) => model.id !== CLI_DEFAULT).length;
  return `${listed} ${listed === 1 ? 'model' : 'models'}`;
}

function ChoiceFields({
  choice,
  prefix,
  entries,
  onChange,
}: {
  choice: DesktopAiChoice;
  prefix: string;
  entries: DesktopProviderCatalogEntry[] | null;
  onChange(choice: DesktopAiChoice): void;
}) {
  const id = useId();
  const { provider, model, effort } = choice;
  const entry = entries?.find((candidate) => candidate.id === provider);
  const models = modelsFor(entry, choice, entries !== null);
  const efforts = models.find((candidate) => candidate.id === model)?.efforts ?? [];
  const providers = entries ?? getDesktopProviderDefinitions();

  return (
    <FieldGroup className="gap-4">
      <fieldset className="fc-choices">
        <legend className="sr-only">Provider</legend>
        {providers.map((candidate) => {
          const known = entries?.find((item) => item.id === candidate.id);
          return (
            <label key={candidate.id} className="fc-choice">
              <input
                type="radio"
                name={`${prefix}provider`}
                value={candidate.id}
                checked={candidate.id === provider}
                disabled={!known?.installed && candidate.id !== provider}
                onChange={() =>
                  known && onChange({ provider: candidate.id, model: initialModel(known) })
                }
              />
              <span>
                <b>{candidate.label}</b>
                <small>{known ? statusOf(known) : 'Checking…'}</small>
              </span>
            </label>
          );
        })}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
        <Field className="min-w-0">
          <FieldLabel htmlFor={`${id}-model`}>Model</FieldLabel>
          <select
            id={`${id}-model`}
            name={`${prefix}model`}
            className="fc-select"
            value={model ?? CLI_DEFAULT}
            onChange={({ target }) => onChange({ provider, model: target.value })}
          >
            {models.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.label || candidate.id}
              </option>
            ))}
          </select>
        </Field>
        <Field className="min-w-0">
          <FieldLabel htmlFor={`${id}-effort`}>Effort</FieldLabel>
          <select
            id={`${id}-effort`}
            name={`${prefix}effort`}
            className="fc-select"
            value={effort ?? ''}
            disabled={efforts.length === 0}
            onChange={({ target }) =>
              onChange(
                target.value ? { provider, model, effort: target.value } : { provider, model },
              )
            }
          >
            <option value="">Automatic</option>
            {efforts.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {entry?.message && (
        <p role="status" className="text-sm text-(--fc-warn)">
          {entry.label}: {entry.message}
        </p>
      )}
    </FieldGroup>
  );
}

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
  const { entries, loading, failed, reload } = useModelCatalog();
  const [draft, setDraft] = useState<DesktopAiSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, startSaving] = useTransition();
  const { cv: savedCv, ...savedChoice } = settings.ai ?? { provider: DEFAULT_DESKTOP_PROVIDER };
  const { cv, ...shared } = draft ?? {
    ...suggestedChoice(settings.ai && savedChoice, entries),
    ...(savedCv ? { cv: savedCv } : {}),
  };
  const chosen = entries?.find((entry) => entry.id === shared.provider);
  const noneInstalled = entries !== null && !entries.some((entry) => entry.installed);

  function edit(next: DesktopAiSettings) {
    setDraft(next);
    setError(null);
    setSaved(false);
  }

  function apply() {
    const value = parseDesktopAiSettings(cv ? { ...shared, cv } : shared, false, {
      providers: settings.customProviders,
    });
    if (!value) {
      setError('Choose a model and effort that work together.');
      return;
    }
    setError(null);
    setSaved(false);
    startSaving(async () => {
      try {
        const result = await updateDesktopAiSettings(value);
        if (!result.ok) {
          setError(result.message);
          return;
        }
        setSaved(true);
        router.refresh();
        onSaved?.();
      } catch {
        setError('Could not save the model. Try again.');
      }
    });
  }

  function remove(id: string) {
    startSaving(async () => {
      const result = await removeDesktopProvider(id).catch(() => null);
      if (!result?.ok) {
        setError(result?.message ?? 'Could not remove the provider. Try again.');
        return;
      }
      router.refresh();
      await reload();
    });
  }

  return (
    <div className="flex flex-col gap-5">
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          apply();
        }}
      >
        <fieldset
          className="flex min-w-0 flex-col gap-4"
          disabled={saving || !settings.writable}
          aria-busy={loading}
        >
          <legend className="sr-only">AI model</legend>
          <ChoiceFields
            choice={shared}
            prefix=""
            entries={entries}
            onChange={(next) => edit(cv ? { ...next, cv } : next)}
          />
          {!onboarding && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="split"
                className="size-4 shrink-0 accent-primary"
                checked={Boolean(cv)}
                onChange={({ target }) => edit(target.checked ? { ...shared, cv: shared } : shared)}
              />
              Read my CV with a different model
            </label>
          )}
          {!onboarding && cv && (
            <ChoiceFields
              choice={cv}
              prefix="cv-"
              entries={entries}
              onChange={(next) => edit({ ...shared, cv: next })}
            />
          )}
        </fieldset>
        {(failed || noneInstalled) && (
          <p role="alert" className="text-sm text-destructive">
            {failed
              ? 'Could not read the models from your CLIs. Check again.'
              : 'No supported CLI was found. Install Claude Code, Codex, OpenCode or Grok with your own account and check again.'}
          </p>
        )}
        {settings.error && (
          <p role="alert" className="text-sm text-destructive">
            {settings.error} Save a model to replace it.
          </p>
        )}
        {!settings.writable && (
          <p role="alert" className="text-sm text-destructive">
            The settings file location is not configured. Changes cannot be saved.
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            disabled={saving || !settings.writable || (onboarding && !chosen?.installed)}
          >
            {saving ? 'Saving…' : onboarding ? 'Continue' : 'Save model'}
          </Button>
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
      </form>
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
                    disabled={saving}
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
