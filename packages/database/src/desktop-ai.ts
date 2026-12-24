export const DESKTOP_PROVIDER = {
  CLAUDE_LOCAL: 'CLAUDE_LOCAL',
  CODEX_LOCAL: 'CODEX_LOCAL',
  OPENCODE_LOCAL: 'opencode-local',
  GROK_LOCAL: 'GROK_LOCAL',
} as const;

export type DesktopProvider = (typeof DESKTOP_PROVIDER)[keyof typeof DESKTOP_PROVIDER];
export const DEFAULT_DESKTOP_PROVIDER = DESKTOP_PROVIDER.CLAUDE_LOCAL;
export const DESKTOP_PROVIDERS: readonly DesktopProvider[] = Object.values(DESKTOP_PROVIDER);
export const CLI_DEFAULT = 'cli-default';

export const DESKTOP_PROVIDER_DRIVERS = ['claude', 'codex', 'opencode', 'grok', 'generic'] as const;
export type DesktopProviderDriver = (typeof DESKTOP_PROVIDER_DRIVERS)[number];
export type DesktopProviderKind = DesktopProviderDriver;

export const DESKTOP_PROVIDER_STATUS = {
  INSTALLED: 'installed',
  MISSING: 'missing',
  ERROR: 'error',
} as const;
export type DesktopProviderStatus =
  (typeof DESKTOP_PROVIDER_STATUS)[keyof typeof DESKTOP_PROVIDER_STATUS];

export type DesktopModel = string;
export type DesktopEffort = string;

export interface DesktopAiChoice {
  provider: string;
  model?: DesktopModel;
  effort?: DesktopEffort;
}

export interface DesktopAiSettings extends DesktopAiChoice {
  cv?: DesktopAiChoice;
}

export interface DesktopCustomProvider {
  id: string;
  label: string;
  driver: DesktopProviderDriver;
  command: string;
  args: string[];
  modelsArgs?: string[];
}

export type CustomProvider = DesktopCustomProvider;
export type CustomProviderDraft = Omit<DesktopCustomProvider, 'id'>;

export interface DesktopProviderDefinition {
  id: string;
  label: string;
  driver: DesktopProviderDriver;
  command: string;
  args: string[];
  modelsArgs?: string[];
  builtin: boolean;
}

export interface DesktopProviderModel {
  id: string;
  label: string;
  efforts: string[];
  defaultEffort: string | null;
  supportsThinkingOff: boolean;
  resolvedModel?: string;
}

export interface DesktopProviderCatalogEntry {
  id: string;
  label: string;
  driver: DesktopProviderDriver;
  command: string;
  args: string[];
  modelsArgs?: string[];
  builtin: boolean;
  custom: boolean;
  status: DesktopProviderStatus;
  installed: boolean;
  version: string | null;
  message: string | null;
  models: DesktopProviderModel[];
  defaultModel: string;
}

export interface DesktopSettingsDocument {
  settings: DesktopAiSettings;
  providers: DesktopCustomProvider[];
}

export interface ParseDesktopSettingsOptions {
  providers?: readonly DesktopCustomProvider[];
}

const BUILTIN_DEFINITIONS: readonly DesktopProviderDefinition[] = [
  {
    id: DESKTOP_PROVIDER.CLAUDE_LOCAL,
    label: 'Claude Code',
    driver: 'claude',
    command: 'claude',
    args: [],
    builtin: true,
  },
  {
    id: DESKTOP_PROVIDER.CODEX_LOCAL,
    label: 'Codex',
    driver: 'codex',
    command: 'codex',
    args: [],
    builtin: true,
  },
  {
    id: DESKTOP_PROVIDER.OPENCODE_LOCAL,
    label: 'OpenCode',
    driver: 'opencode',
    command: 'opencode',
    args: [],
    builtin: true,
  },
  {
    id: DESKTOP_PROVIDER.GROK_LOCAL,
    label: 'Grok',
    driver: 'grok',
    command: 'grok',
    args: [],
    builtin: true,
  },
];

const MAX_FIELD_LENGTH = 200;
const MAX_ARGLIST_LENGTH = 64;
export const MAX_CUSTOM_PROVIDERS = 32;
const CUSTOM_ID_PATTERN = /^[a-z0-9](?:[a-z0-9_-]{0,126}[a-z0-9])?$/;
function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
const choiceKeys = ['provider', 'model', 'effort'];
const customDraftKeys = [
  'label',
  'name',
  'driver',
  'kind',
  'type',
  'command',
  'executable',
  'args',
  'invocationArgs',
  'modelsArgs',
  'modelListArgs',
];
const customProviderKeys = ['id', ...customDraftKeys];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isSafeDesktopModel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_FIELD_LENGTH &&
    value.trim() === value &&
    !hasControlChars(value) &&
    !value.startsWith('-')
  );
}

export function isSafeDesktopEffort(value: unknown): value is string {
  return isSafeDesktopModel(value);
}

function isSafeLabel(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_FIELD_LENGTH && !hasControlChars(trimmed);
}

function isSafeCommand(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= MAX_FIELD_LENGTH &&
    !hasControlChars(trimmed) &&
    !trimmed.startsWith('-')
  );
}

function parseArgList(value: unknown, maxLength = MAX_FIELD_LENGTH): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_ARGLIST_LENGTH) return null;
  const args: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.length > maxLength) return null;
    if (hasControlChars(entry)) return null;
    args.push(entry);
  }
  return args;
}

function parseDriver(value: Record<string, unknown>): DesktopProviderDriver | null {
  const raw = value.driver ?? value.kind ?? value.type;
  if (typeof raw !== 'string') return null;
  const present = [value.driver, value.kind, value.type].filter(
    (entry): entry is string => entry !== undefined,
  );
  if (present.some((entry) => entry !== raw)) return null;
  return DESKTOP_PROVIDER_DRIVERS.some((entry) => entry === raw)
    ? (raw as DesktopProviderDriver)
    : null;
}

export function isDesktopProvider(value: unknown): value is DesktopProvider {
  return DESKTOP_PROVIDERS.some((provider) => provider === value);
}

export function isBuiltinDesktopProvider(value: unknown): value is DesktopProvider {
  return isDesktopProvider(value);
}

export function isDesktopProviderDriver(value: unknown): value is DesktopProviderDriver {
  return typeof value === 'string' && DESKTOP_PROVIDER_DRIVERS.some((driver) => driver === value);
}

export function isCustomDesktopProviderId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    CUSTOM_ID_PATTERN.test(value) &&
    !isBuiltinDesktopProvider(value) &&
    !isBuiltinDesktopProvider(value.toUpperCase())
  );
}

export function isCustomProviderId(value: unknown): value is string {
  return isCustomDesktopProviderId(value);
}

export function isDesktopProviderId(value: unknown): value is string {
  return isBuiltinDesktopProvider(value) || isCustomDesktopProviderId(value);
}

export function getBuiltinDesktopProviderDefinitions(): DesktopProviderDefinition[] {
  return BUILTIN_DEFINITIONS.map((definition) => ({
    ...definition,
    args: [...definition.args],
  }));
}

function customProviderDefinition(provider: DesktopCustomProvider): DesktopProviderDefinition {
  return {
    id: provider.id,
    label: provider.label,
    driver: provider.driver,
    command: provider.command,
    args: [...(provider.args ?? [])],
    ...(provider.modelsArgs ? { modelsArgs: [...provider.modelsArgs] } : {}),
    builtin: false,
  };
}

export function getDesktopProviderDefinitions(
  customProviders: readonly DesktopCustomProvider[] = [],
): DesktopProviderDefinition[] {
  return [
    ...getBuiltinDesktopProviderDefinitions(),
    ...customProviders.map(customProviderDefinition),
  ];
}

export function listDesktopProviders(
  customProviders: readonly DesktopCustomProvider[] = [],
): DesktopProviderDefinition[] {
  return getDesktopProviderDefinitions(customProviders);
}

export function resolveDesktopProviderDefinition(
  providerId: string,
  customProviders: readonly DesktopCustomProvider[] = [],
): DesktopProviderDefinition | null {
  const builtin = BUILTIN_DEFINITIONS.find((entry) => entry.id === providerId);
  if (builtin) return { ...builtin, args: [...builtin.args] };
  const custom = customProviders.find((entry) => entry.id === providerId);
  if (!custom) return null;
  return customProviderDefinition(custom);
}

export function resolveDesktopProvider(
  providerId: string,
  customProviders: readonly DesktopCustomProvider[] = [],
): DesktopProviderDefinition | null {
  return resolveDesktopProviderDefinition(providerId, customProviders);
}

export function parseDesktopCustomProvider(value: unknown): DesktopCustomProvider | null {
  if (!isRecord(value)) return null;
  if (Object.keys(value).some((key) => !customProviderKeys.includes(key))) return null;
  if (!isCustomDesktopProviderId(value.id)) return null;
  const rest: Record<string, unknown> = {};
  for (const key of customDraftKeys) {
    if (key in value) rest[key] = value[key];
  }
  const draft = parseDesktopProviderDraft(rest);
  if (!draft) return null;
  return { id: value.id, ...draft };
}

export function parseDesktopProviderDraft(
  value: unknown,
): Omit<DesktopCustomProvider, 'id'> | null {
  if (!isRecord(value)) return null;
  if (Object.keys(value).some((key) => !customDraftKeys.includes(key))) return null;
  const rawLabel = value.label ?? value.name;
  const rawCommand = value.command ?? value.executable;
  const driver = parseDriver(value);
  if (!isSafeLabel(rawLabel) || !driver || !isSafeCommand(rawCommand)) return null;
  const rawArgs = value.args ?? value.invocationArgs;
  const args = rawArgs === undefined ? [] : parseArgList(rawArgs, 4096);
  if (args === null) return null;
  const rawModelsArgs = value.modelsArgs ?? value.modelListArgs;
  let modelsArgs: string[] | undefined;
  if (rawModelsArgs !== undefined) {
    const parsed = parseArgList(rawModelsArgs, 4096);
    if (parsed === null) return null;
    modelsArgs = parsed.length > 0 ? parsed : undefined;
  }
  return {
    label: rawLabel.trim(),
    driver,
    command: rawCommand.trim(),
    args,
    ...(modelsArgs !== undefined ? { modelsArgs } : {}),
  };
}

export function parseCustomProvider(value: unknown): DesktopCustomProvider | null {
  return parseDesktopCustomProvider(value);
}

export function parseCustomProviderDraft(value: unknown): Omit<DesktopCustomProvider, 'id'> | null {
  return parseDesktopProviderDraft(value);
}

export function parseCustomProviders(value: unknown): DesktopCustomProvider[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_CUSTOM_PROVIDERS) return null;
  const providers: DesktopCustomProvider[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const provider = parseDesktopCustomProvider(entry);
    if (!provider || seen.has(provider.id)) return null;
    seen.add(provider.id);
    providers.push(provider);
  }
  return providers;
}

function parseChoiceRecord(
  value: Record<string, unknown>,
  allowedProviders: ReadonlySet<string>,
): DesktopAiChoice | null {
  if (Object.keys(value).some((key) => !choiceKeys.includes(key))) return null;
  const { provider, model, effort } = value;
  if (typeof provider !== 'string' || !allowedProviders.has(provider)) return null;
  if (!isDesktopProviderId(provider)) return null;
  if (model === undefined) return effort === undefined ? { provider } : null;
  if (!isSafeDesktopModel(model)) return null;
  if (effort === undefined) return { provider, model };
  if (!isSafeDesktopEffort(effort)) return null;
  return { provider, model, effort };
}

function parseChoiceFields(
  value: Record<string, unknown>,
  allowedProviders: ReadonlySet<string>,
): DesktopAiSettings | null {
  const shared = parseChoiceRecord(
    { provider: value.provider, model: value.model, effort: value.effort },
    allowedProviders,
  );
  if (!shared) return null;
  const settings: DesktopAiSettings = { ...shared };
  if (value.cv !== undefined) {
    if (!isRecord(value.cv)) return null;
    const cv = parseChoiceRecord(value.cv, allowedProviders);
    if (!cv) return null;
    settings.cv = cv;
  }
  return settings;
}

export function parseDesktopAiChoice(
  value: unknown,
  customProviders: readonly DesktopCustomProvider[] | ParseDesktopSettingsOptions = [],
): DesktopAiChoice | null {
  if (!isRecord(value)) return null;
  const rawProviders = Array.isArray(customProviders)
    ? customProviders
    : ((customProviders as ParseDesktopSettingsOptions).providers ?? []);
  const providers = parseCustomProviders(rawProviders);
  if (!providers) return null;
  const allowed = new Set<string>([
    ...DESKTOP_PROVIDERS,
    ...providers.map((provider) => provider.id),
  ]);
  return parseChoiceRecord(value, allowed);
}

export function parseDesktopSettingsDocument(
  value: unknown,
  fromFile = false,
): DesktopSettingsDocument | null {
  if (!isRecord(value)) return null;
  if (
    !fromFile &&
    Object.keys(value).some(
      (key) => !choiceKeys.includes(key) && key !== 'cv' && key !== 'providers',
    )
  ) {
    return null;
  }
  let providers: DesktopCustomProvider[] = [];
  if (value.providers !== undefined) {
    const parsed = parseCustomProviders(value.providers);
    if (!parsed) return null;
    providers = parsed;
  }
  const allowed = new Set<string>([
    ...DESKTOP_PROVIDERS,
    ...providers.map((provider) => provider.id),
  ]);
  const settings = parseChoiceFields(value, allowed);
  if (!settings) return null;
  return { settings, providers };
}

function normalizeBaseProviders(
  options: ParseDesktopSettingsOptions | readonly DesktopCustomProvider[] | undefined,
): DesktopCustomProvider[] | null {
  if (options === undefined) return [];
  const raw = Array.isArray(options)
    ? options
    : ((options as ParseDesktopSettingsOptions).providers ?? []);
  if (!Array.isArray(raw)) return null;
  if (raw.length === 0) return [];
  return parseCustomProviders(raw);
}

export function parseDesktopAiSettings(
  value: unknown,
  fromFile = false,
  options?: ParseDesktopSettingsOptions | readonly DesktopCustomProvider[],
): DesktopAiSettings | null {
  if (!isRecord(value)) return null;
  const baseProviders = normalizeBaseProviders(options);
  if (!baseProviders) return null;
  if (value.providers !== undefined) {
    const document = parseDesktopSettingsDocument(value, fromFile);
    return document?.settings ?? null;
  }
  if (baseProviders.length === 0) {
    const document = parseDesktopSettingsDocument(value, fromFile);
    return document?.settings ?? null;
  }
  const document = parseDesktopSettingsDocument({ ...value, providers: baseProviders }, fromFile);
  return document?.settings ?? null;
}

export function pickDesktopAiChoice({ provider, model, effort }: DesktopAiChoice): DesktopAiChoice {
  const choice: DesktopAiChoice = { provider };
  if (model !== undefined) choice.model = model;
  if (effort !== undefined) choice.effort = effort;
  return choice;
}

export function resolveDesktopCv(settings: DesktopAiSettings): DesktopAiChoice {
  return pickDesktopAiChoice(settings.cv ?? settings);
}

export function applyProviderArgs(
  args: readonly string[] | undefined,
  values: { model?: string; effort?: string },
): string[] {
  if (!args) return [];
  const expanded: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? '';
    let missing = false;
    const next = arg.replace(/\{(model|effort)\}/g, (_match, key: string) => {
      const value = key === 'model' ? values.model : values.effort;
      if (value === undefined || value === '' || value === CLI_DEFAULT) {
        missing = true;
        return '';
      }
      return value;
    });
    if (missing) {
      if ((arg === '{model}' || arg === '{effort}') && expanded.length > 0 && index > 0) {
        const previous = args[index - 1] ?? '';
        if (/^--?[A-Za-z0-9]/.test(previous) && expanded.at(-1) === previous) expanded.pop();
      }
      continue;
    }
    expanded.push(next);
  }
  return expanded;
}
