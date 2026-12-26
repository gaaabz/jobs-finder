import {
  CLI_DEFAULT,
  DEFAULT_DESKTOP_PROVIDER,
  type DesktopAiChoice,
  type DesktopCustomProvider,
  type DesktopProviderCatalogEntry,
  type DesktopProviderDriver,
  type DesktopProviderModel,
  getDesktopProviderDefinitions,
} from '@jobs-finder/database/desktop-ai';

const FAST_CLAUDE_MODEL = 'haiku';

const DEFAULT_MODEL: DesktopProviderModel = {
  id: CLI_DEFAULT,
  label: 'CLI default',
  efforts: [],
  defaultEffort: null,
  supportsThinkingOff: false,
};

export interface ModelRow {
  key: string;
  provider: string;
  providerLabel: string;
  driver: DesktopProviderDriver;
  custom: boolean;
  name: string;
  group: string | null;
  model: DesktopProviderModel;
}

export function modelKey({ provider, model }: DesktopAiChoice): string {
  return `${provider}:${model ?? CLI_DEFAULT}`;
}

function splitName(label: string): { name: string; group: string | null } {
  const cut = label.includes(' ') ? -1 : label.indexOf('/');
  return cut > 0
    ? { name: label.slice(cut + 1), group: label.slice(0, cut) }
    : { name: label, group: null };
}

export function initialModel(entry: DesktopProviderCatalogEntry): string {
  return entry.models.some((model) => model.id === FAST_CLAUDE_MODEL)
    ? FAST_CLAUDE_MODEL
    : CLI_DEFAULT;
}

export function suggestedChoice(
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

export function modelsOf(
  entry: DesktopProviderCatalogEntry,
  chosen: DesktopAiChoice,
): DesktopProviderModel[] {
  const models = entry.models.some((model) => model.id === CLI_DEFAULT)
    ? entry.models
    : [DEFAULT_MODEL, ...entry.models];
  const { provider, model, effort } = chosen;
  if (provider !== entry.id || !model || models.some((candidate) => candidate.id === model))
    return models;
  return [
    { ...DEFAULT_MODEL, id: model, label: model, efforts: effort ? [effort] : [] },
    ...models,
  ];
}

export function modelRows(
  entries: DesktopProviderCatalogEntry[],
  chosen: DesktopAiChoice,
): ModelRow[] {
  return entries
    .filter((entry) => entry.installed || entry.id === chosen.provider)
    .flatMap((entry) =>
      modelsOf(entry, chosen).map((model) => ({
        key: modelKey({ provider: entry.id, model: model.id }),
        provider: entry.id,
        providerLabel: entry.label,
        driver: entry.driver,
        custom: entry.custom,
        ...splitName(model.label || model.id),
        model,
      })),
    );
}

export function searchModels(rows: ModelRow[], query: string): ModelRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter(({ name, group, providerLabel, model }) => {
    const text = `${name} ${group ?? ''} ${providerLabel} ${model.id}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export function pickModel(
  current: DesktopAiChoice,
  { provider, model }: Pick<ModelRow, 'provider' | 'model'>,
): DesktopAiChoice {
  const { effort } = current;
  return effort && model.efforts.includes(effort)
    ? { provider, model: model.id, effort }
    : { provider, model: model.id };
}

export function effortLabel(effort: string): string {
  if (effort === 'xhigh') return 'Extra high';
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

export function describeChoice(
  { provider, model, effort }: DesktopAiChoice,
  entries: DesktopProviderCatalogEntry[] | null,
  customProviders: readonly DesktopCustomProvider[],
): {
  name: string;
  driver: DesktopProviderDriver;
  providerLabel: string;
  effort: string | null;
  unlisted: boolean;
} {
  const definition = getDesktopProviderDefinitions(customProviders).find(
    (candidate) => candidate.id === provider,
  );
  const providerLabel = definition?.label ?? provider;
  const automatic = !model || model === CLI_DEFAULT;
  const entry = entries?.find((candidate) => candidate.id === provider);
  const listed = entry?.models.find((candidate) => candidate.id === model);
  return {
    name: automatic ? `${providerLabel} default` : splitName(listed?.label || model).name,
    driver: definition?.driver ?? 'generic',
    providerLabel,
    effort: effort ? effortLabel(effort) : null,
    unlisted: !automatic && entry?.status === 'installed' && !listed,
  };
}
