import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CLI_DEFAULT,
  DESKTOP_PROVIDER_STATUS,
  type DesktopCustomProvider,
  type DesktopProviderCatalogEntry,
  type DesktopProviderDefinition,
  type DesktopProviderDriver,
  type DesktopProviderModel,
  type DesktopProviderStatus,
  isSafeDesktopEffort,
  isSafeDesktopModel,
} from '@jobs-finder/database/desktop-ai';
import { buildIsolatedGrokEnv } from '@jobs-finder/database/grok-env';
import { buildLocalLaunch, killLocalProcess } from '@jobs-finder/database/local-launcher';
import { buildProbeEnv, type DesktopEnv, PROBE_TIMEOUT_MS } from './desktop-settings';

export const DISCOVERY_TIMEOUT_MS = 20_000;
export const DISCOVERY_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
export const CLAUDE_MODEL_REQUEST_ID = 'models-1';
const GROK_MODEL_REQUEST_ID = 1;
export const CLAUDE_CONTROL_ARGS = [
  '--print',
  '--output-format',
  'stream-json',
  '--input-format',
  'stream-json',
  '--verbose',
  '--no-session-persistence',
  '--setting-sources',
  '',
] as const;

export interface CliRunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export interface CliRunOptions {
  input?: string;
  holdInputUntil?: RegExp;
  timeoutMs?: number;
  maxBytes?: number;
  cwd?: string;
}

export type CliRunner = (
  binary: string,
  args: readonly string[],
  env: DesktopEnv,
  options?: CliRunOptions,
) => Promise<CliRunResult | null>;

export interface ClaudeModelsParseResult {
  version: string | null;
  models: DesktopProviderModel[];
}

export interface OpencodeModelMetadata {
  efforts: string[];
  label: string | null;
  defaultEffort: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanVersionLine(stdout: string): string | null {
  const line = stdout.trim().split(/\r?\n/)[0] ?? '';
  const clean = line.replace(/[^\x20-\x7e]/g, '').slice(0, 80);
  return clean.length > 0 ? clean : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function summarizeDetail(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > 256 ? `${clean.slice(0, 253)}...` : clean;
}

function failureDetail(outcome: CliRunResult): string {
  if (outcome.error) return outcome.error;
  const detail = summarizeDetail(outcome.stderr) || summarizeDetail(outcome.stdout);
  const prefix = `exit code ${String(outcome.code)}`;
  return detail.length > 0 ? `${prefix}: ${detail}` : prefix;
}

export const runCli: CliRunner = (binary, args, env, options = {}) =>
  new Promise((resolve) => {
    let launch: ReturnType<typeof buildLocalLaunch>;
    try {
      launch = buildLocalLaunch(binary, args, { env: env as NodeJS.ProcessEnv });
    } catch (error) {
      resolve({ code: null, stdout: '', stderr: '', error: errorMessage(error) });
      return;
    }
    let settled = false;
    const finish = (value: CliRunResult | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(launch.command, launch.args, {
        cwd: options.cwd ?? process.cwd(),
        env: env as NodeJS.ProcessEnv,
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments: launch.windowsVerbatimArguments,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch {
      resolve(null);
      return;
    }
    const timeoutMs = options.timeoutMs ?? DISCOVERY_TIMEOUT_MS;
    const maxBytes = options.maxBytes ?? DISCOVERY_MAX_OUTPUT_BYTES;
    const stdout: string[] = [];
    const stderr: string[] = [];
    let bytes = 0;
    const timer = setTimeout(() => {
      killLocalProcess(child);
      finish({
        code: null,
        stdout: stdout.join(''),
        stderr: stderr.join(''),
        error: `timed out after ${timeoutMs}ms`,
      });
    }, timeoutMs);
    const collect = (sink: string[]) => (chunk: string) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > maxBytes) {
        killLocalProcess(child);
        finish({
          code: null,
          stdout: stdout.join(''),
          stderr: stderr.join(''),
          error: `produced more than ${maxBytes} bytes of output`,
        });
        return;
      }
      sink.push(chunk);
    };
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', collect(stdout));
    if (options.holdInputUntil) {
      child.stdout?.on('data', () => {
        if (options.holdInputUntil?.test(stdout.join(''))) child.stdin?.end();
      });
    }
    child.stderr?.on('data', collect(stderr));
    child.on('error', (error) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') finish(null);
      else finish({ code: null, stdout: '', stderr: '', error: error.message });
    });
    child.on('close', (code) => finish({ code, stdout: stdout.join(''), stderr: stderr.join('') }));
    child.stdin?.on('error', () => undefined);
    if (options.input !== undefined && options.holdInputUntil) child.stdin?.write(options.input);
    else if (options.input !== undefined) child.stdin?.end(options.input);
    else child.stdin?.end();
  });

function uniqueSafe(values: unknown, sanitize: (value: unknown) => value is string): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (!sanitize(value) || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

function normalizeModel(
  id: string,
  label: string,
  efforts: string[],
  defaultEffort: string | null,
  supportsThinkingOff: boolean,
  resolvedModel?: string,
): DesktopProviderModel {
  return {
    id,
    label: label.trim().length > 0 ? label : id,
    efforts,
    defaultEffort: defaultEffort && efforts.includes(defaultEffort) ? defaultEffort : null,
    supportsThinkingOff,
    ...(resolvedModel ? { resolvedModel } : {}),
  };
}

function parseClaudeModel(value: unknown): DesktopProviderModel | null {
  if (!isRecord(value) || typeof value.value !== 'string') return null;
  const id = value.value;
  if (!isSafeDesktopModel(id)) return null;
  const rawLabel = typeof value.displayName === 'string' ? value.displayName : id;
  const label = rawLabel.trim().length > 0 ? rawLabel.trim() : id;
  const efforts =
    value.supportsEffort === false
      ? []
      : uniqueSafe(value.supportedEffortLevels, isSafeDesktopEffort);
  const rawDefault = typeof value.defaultEffortLevel === 'string' ? value.defaultEffortLevel : null;
  const defaultEffort = rawDefault && efforts.includes(rawDefault) ? rawDefault : null;
  const resolvedModel =
    typeof value.resolvedModel === 'string' && isSafeDesktopModel(value.resolvedModel)
      ? value.resolvedModel
      : undefined;
  return normalizeModel(
    id,
    label,
    efforts,
    defaultEffort,
    value.supportsThinkingOff === true,
    resolvedModel,
  );
}

export function parseClaudeModels(
  raw: string,
  requestId = CLAUDE_MODEL_REQUEST_ID,
): ClaudeModelsParseResult {
  let matched: Record<string, unknown> | null = null;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let message: unknown;
    try {
      message = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isRecord(message) || message.type !== 'control_response' || !isRecord(message.response)) {
      continue;
    }
    const response = message.response;
    if (response.request_id !== requestId) continue;
    if (response.subtype !== 'success') {
      const error = isRecord(response.error) ? response.error.message : null;
      throw new Error(
        `Claude CLI rejected the model request${typeof error === 'string' ? `: ${summarizeDetail(error)}` : '.'}`,
      );
    }
    matched = response;
    break;
  }
  if (!matched) throw new Error('Claude CLI did not return a model list.');
  const payload = matched.response;
  if (!isRecord(payload) || !Array.isArray(payload.models)) {
    throw new Error('Claude CLI returned an unexpected model list.');
  }
  const models: DesktopProviderModel[] = [];
  const seen = new Set<string>();
  for (const entry of payload.models) {
    const model = parseClaudeModel(entry);
    if (!model || seen.has(model.id)) continue;
    seen.add(model.id);
    models.push(model);
  }
  const version =
    typeof payload.claude_code_version === 'string' && payload.claude_code_version.trim().length > 0
      ? payload.claude_code_version.trim()
      : null;
  return { version, models };
}

function parseCodexModel(value: unknown): DesktopProviderModel | null {
  if (!isRecord(value) || typeof value.slug !== 'string') return null;
  const id = value.slug;
  if (!isSafeDesktopModel(id)) return null;
  const visibility = typeof value.visibility === 'string' ? value.visibility.toLowerCase() : '';
  if (
    visibility === 'hide' ||
    visibility === 'hidden' ||
    visibility === 'unavailable' ||
    visibility === 'disabled' ||
    value.available === false ||
    value.disabled === true
  ) {
    return null;
  }
  const rawLabel =
    typeof value.display_name === 'string'
      ? value.display_name
      : typeof value.displayName === 'string'
        ? value.displayName
        : id;
  const label = rawLabel.trim().length > 0 ? rawLabel.trim() : id;
  const levels = Array.isArray(value.supported_reasoning_levels)
    ? value.supported_reasoning_levels.map((entry) =>
        isRecord(entry) ? entry.effort : typeof entry === 'string' ? entry : null,
      )
    : [];
  const efforts = uniqueSafe(levels, isSafeDesktopEffort);
  const rawDefault =
    typeof value.default_reasoning_level === 'string' ? value.default_reasoning_level : null;
  const defaultEffort = rawDefault && efforts.includes(rawDefault) ? rawDefault : null;
  return normalizeModel(id, label, efforts, defaultEffort, false);
}

export function parseCodexModels(raw: string): DesktopProviderModel[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim());
  } catch (error) {
    throw new Error(`Codex CLI returned non-JSON model list (${errorMessage(error)}).`);
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.models)) {
    throw new Error('Codex CLI returned an unexpected model list.');
  }
  const models: DesktopProviderModel[] = [];
  const seen = new Set<string>();
  for (const entry of parsed.models) {
    const model = parseCodexModel(entry);
    if (!model || seen.has(model.id)) continue;
    seen.add(model.id);
    models.push(model);
  }
  return models;
}

function stripAnsi(value: string): string {
  let result = '';
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 27 && value[index + 1] === '[') {
      let end = index + 2;
      while (end < value.length) {
        const current = value.charCodeAt(end);
        if (current === 109) {
          index = end;
          break;
        }
        if ((current >= 48 && current <= 57) || current === 59) {
          end += 1;
          continue;
        }
        end = -1;
        break;
      }
      if (end >= 0) continue;
    }
    result += value[index];
  }
  return result;
}

export function parseGrokModels(raw: string): DesktopProviderModel[] {
  for (const line of raw.split(/\r?\n/)) {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(message) || message.id !== GROK_MODEL_REQUEST_ID) continue;
    if (isRecord(message.error)) {
      throw new Error(`Grok model discovery failed: ${String(message.error.message)}`);
    }
    const result = isRecord(message.result) ? message.result : {};
    const meta = isRecord(result._meta) ? result._meta : {};
    const state = isRecord(meta.modelState) ? meta.modelState : {};
    if (!Array.isArray(state.availableModels)) break;
    return state.availableModels.flatMap((entry): DesktopProviderModel[] => {
      if (!isRecord(entry) || !isSafeDesktopModel(entry.modelId)) return [];
      const details = isRecord(entry._meta) ? entry._meta : {};
      const levels =
        details.supportsReasoningEffort === true && Array.isArray(details.reasoningEfforts)
          ? details.reasoningEfforts.filter(isRecord)
          : [];
      const preferred = levels.find((level) => level.default === true)?.value;
      return [
        normalizeModel(
          entry.modelId,
          typeof entry.name === 'string' ? entry.name : entry.modelId,
          uniqueSafe(
            levels.map((level) => level.value),
            isSafeDesktopEffort,
          ),
          typeof preferred === 'string' ? preferred : null,
          false,
        ),
      ];
    });
  }
  throw new Error('Grok did not return a model list.');
}

export function parseOpencodeModelList(raw: string): string[] {
  const clean = stripAnsi(raw);
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const line of clean.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const id = trimmed.split(/\s+/)[0] ?? '';
    if (!isSafeDesktopModel(id) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function mergeOpencodeMetadata(
  target: Record<string, OpencodeModelMetadata>,
  providers: unknown,
): void {
  if (!isRecord(providers)) return;
  for (const [providerId, provider] of Object.entries(providers)) {
    if (!isRecord(provider) || !isRecord(provider.models)) continue;
    for (const [modelId, rawModel] of Object.entries(provider.models)) {
      if (!isRecord(rawModel)) continue;
      const fullId = `${providerId}/${modelId}`;
      if (!isSafeDesktopModel(fullId)) continue;
      const capabilities = isRecord(rawModel.capabilities) ? rawModel.capabilities : {};
      const reasoning = isRecord(capabilities.reasoning) ? capabilities.reasoning : {};
      const efforts = uniqueSafe(reasoning.effort, isSafeDesktopEffort);
      const variants = isRecord(rawModel.variants) ? Object.keys(rawModel.variants) : [];
      const combined = [...efforts];
      for (const variant of variants) {
        if (isSafeDesktopEffort(variant) && !combined.includes(variant)) combined.push(variant);
      }
      const rawDefault =
        typeof rawModel.default_effort === 'string'
          ? rawModel.default_effort
          : typeof rawModel.defaultEffort === 'string'
            ? rawModel.defaultEffort
            : null;
      const label =
        typeof rawModel.name === 'string' && rawModel.name.trim().length > 0
          ? rawModel.name.trim()
          : null;
      target[fullId] = {
        efforts: combined,
        label,
        defaultEffort: rawDefault && combined.includes(rawDefault) ? rawDefault : null,
      };
    }
  }
}

export function parseOpencodeMetadata(raw: string): Record<string, OpencodeModelMetadata> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim());
  } catch (error) {
    throw new Error(`OpenCode config returned non-JSON output (${errorMessage(error)}).`);
  }
  const documents = Array.isArray(parsed) ? parsed : [parsed];
  const result: Record<string, OpencodeModelMetadata> = {};
  for (const document of documents) {
    if (!isRecord(document)) continue;
    const info = isRecord(document.info) ? document.info : document;
    mergeOpencodeMetadata(result, info.providers);
  }
  return result;
}

export function parseGenericModels(raw: string): DesktopProviderModel[] {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return [];
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      parsed = null;
    }
    if (parsed !== null) return parseGenericJsonModels(parsed);
  }
  const models: DesktopProviderModel[] = [];
  const seen = new Set<string>();
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = stripAnsi(line).trim();
    if (clean.length === 0 || clean.startsWith('#')) continue;
    const [rawId, ...rest] = clean.split(/\s+/);
    if (!rawId || !isSafeDesktopModel(rawId) || seen.has(rawId)) continue;
    seen.add(rawId);
    models.push(normalizeModel(rawId, rest.join(' ') || rawId, [], null, false));
  }
  return models;
}

function parseGenericJsonModels(value: unknown): DesktopProviderModel[] {
  if (Array.isArray(value)) {
    const models: DesktopProviderModel[] = [];
    const seen = new Set<string>();
    for (const entry of value) {
      if (typeof entry === 'string') {
        if (!isSafeDesktopModel(entry) || seen.has(entry)) continue;
        seen.add(entry);
        models.push(normalizeModel(entry, entry, [], null, false));
        continue;
      }
      const model = parseGenericJsonModel(entry);
      if (!model || seen.has(model.id)) continue;
      seen.add(model.id);
      models.push(model);
    }
    return models;
  }
  if (isRecord(value)) {
    if (Array.isArray(value.models)) return parseGenericJsonModels(value.models);
    if (isRecord(value.models)) {
      return parseGenericJsonModels(
        Object.entries(value.models).map(([id, entry]) =>
          isRecord(entry) ? { id, ...entry } : id,
        ),
      );
    }
  }
  return [];
}

function parseGenericJsonModel(value: unknown): DesktopProviderModel | null {
  if (typeof value === 'string') {
    return isSafeDesktopModel(value) ? normalizeModel(value, value, [], null, false) : null;
  }
  if (!isRecord(value)) return null;
  const rawId = value.id ?? value.model ?? value.slug ?? value.value;
  if (typeof rawId !== 'string' || !isSafeDesktopModel(rawId)) return null;
  const rawLabel = value.label ?? value.displayName ?? value.name;
  const label =
    typeof rawLabel === 'string' && rawLabel.trim().length > 0 ? rawLabel.trim() : rawId;
  const rawEfforts =
    value.efforts ??
    value.supportedEffortLevels ??
    value.supported_reasoning_levels ??
    value.reasoning_levels;
  const levels = Array.isArray(rawEfforts)
    ? rawEfforts.map((entry) =>
        isRecord(entry)
          ? (entry.effort ?? entry.level ?? entry.id ?? null)
          : typeof entry === 'string'
            ? entry
            : null,
      )
    : [];
  const efforts = uniqueSafe(levels, isSafeDesktopEffort);
  const rawDefault = value.defaultEffort ?? value.default_effort ?? value.default_reasoning_level;
  const defaultEffort =
    typeof rawDefault === 'string' && efforts.includes(rawDefault) ? rawDefault : null;
  return normalizeModel(rawId, label, efforts, defaultEffort, value.supportsThinkingOff === true);
}

const DEFAULT_MODEL_ONLY = [normalizeModel(CLI_DEFAULT, 'CLI default', [], null, false)];

function claudeControlRequest(): string {
  return `${JSON.stringify({
    type: 'control_request',
    request_id: CLAUDE_MODEL_REQUEST_ID,
    request: { subtype: 'initialize', hooks: {}, sdkMcpServers: [] },
  })}\n`;
}

async function runModelsArgs(
  definition: DesktopProviderDefinition,
  env: DesktopEnv,
  run: CliRunner,
  cwd: string,
): Promise<DesktopProviderModel[]> {
  const outcome = await run(definition.command, definition.modelsArgs ?? [], env, {
    timeoutMs: DISCOVERY_TIMEOUT_MS,
    maxBytes: DISCOVERY_MAX_OUTPUT_BYTES,
    cwd,
  });
  if (outcome === null) throw new Error(`${definition.label} CLI was not found.`);
  if (outcome.error) throw new Error(outcome.error);
  if (outcome.code !== 0) throw new Error(`Model discovery failed (${failureDetail(outcome)}).`);
  return parseGenericModels(outcome.stdout);
}

async function discoverClaudeModels(
  definition: DesktopProviderDefinition,
  env: DesktopEnv,
  run: CliRunner,
  cwd: string,
): Promise<DesktopProviderModel[]> {
  if (definition.modelsArgs && definition.modelsArgs.length > 0) {
    return runModelsArgs(definition, env, run, cwd);
  }
  const outcome = await run(definition.command, CLAUDE_CONTROL_ARGS, env, {
    input: claudeControlRequest(),
    timeoutMs: DISCOVERY_TIMEOUT_MS,
    maxBytes: DISCOVERY_MAX_OUTPUT_BYTES,
    cwd,
  });
  if (outcome === null) throw new Error(`${definition.label} CLI was not found.`);
  if (outcome.error) throw new Error(outcome.error);
  if (outcome.code !== 0) throw new Error(`Model discovery failed (${failureDetail(outcome)}).`);
  return parseClaudeModels(outcome.stdout).models;
}

async function discoverCodexModels(
  definition: DesktopProviderDefinition,
  env: DesktopEnv,
  run: CliRunner,
  cwd: string,
): Promise<DesktopProviderModel[]> {
  if (definition.modelsArgs && definition.modelsArgs.length > 0) {
    return runModelsArgs(definition, env, run, cwd);
  }
  const outcome = await run(definition.command, ['debug', 'models'], env, {
    timeoutMs: DISCOVERY_TIMEOUT_MS,
    maxBytes: DISCOVERY_MAX_OUTPUT_BYTES,
    cwd,
  });
  if (outcome === null) throw new Error(`${definition.label} CLI was not found.`);
  if (outcome.error) throw new Error(outcome.error);
  if (outcome.code !== 0) throw new Error(`Model discovery failed (${failureDetail(outcome)}).`);
  return parseCodexModels(outcome.stdout);
}

async function discoverOpencodeModels(
  definition: DesktopProviderDefinition,
  env: DesktopEnv,
  run: CliRunner,
  cwd: string,
): Promise<DesktopProviderModel[]> {
  if (definition.modelsArgs && definition.modelsArgs.length > 0) {
    return runModelsArgs(definition, env, run, cwd);
  }
  const options = { timeoutMs: DISCOVERY_TIMEOUT_MS, maxBytes: DISCOVERY_MAX_OUTPUT_BYTES, cwd };
  const [listOutcome, configOutcome] = await Promise.all([
    run(definition.command, ['models'], env, options),
    run(definition.command, ['debug', 'config'], env, options),
  ]);
  if (listOutcome === null) throw new Error(`${definition.label} CLI was not found.`);
  if (listOutcome.error) throw new Error(listOutcome.error);
  if (listOutcome.code !== 0) {
    throw new Error(`Model discovery failed (${failureDetail(listOutcome)}).`);
  }
  let metadata: Record<string, OpencodeModelMetadata> = {};
  if (
    configOutcome !== null &&
    !configOutcome.error &&
    configOutcome.code === 0 &&
    configOutcome.stdout.trim().length > 0
  ) {
    try {
      metadata = parseOpencodeMetadata(configOutcome.stdout);
    } catch {
      metadata = {};
    }
  }
  const ids = parseOpencodeModelList(listOutcome.stdout);
  const models: DesktopProviderModel[] = [];
  for (const id of ids) {
    const info = metadata[id];
    models.push(
      normalizeModel(
        id,
        info?.label ?? id,
        info?.efforts ?? [],
        info?.defaultEffort ?? null,
        false,
      ),
    );
  }
  return models;
}

async function discoverGrokModels(
  definition: DesktopProviderDefinition,
  env: DesktopEnv,
  run: CliRunner,
  cwd: string,
): Promise<DesktopProviderModel[]> {
  if (definition.modelsArgs && definition.modelsArgs.length > 0) {
    return runModelsArgs(definition, env, run, cwd);
  }
  const outcome = await run(
    definition.command,
    ['agent', 'stdio'],
    buildIsolatedGrokEnv(env as NodeJS.ProcessEnv, cwd),
    {
      input: `${JSON.stringify({
        jsonrpc: '2.0',
        id: GROK_MODEL_REQUEST_ID,
        method: 'initialize',
        params: { protocolVersion: 1, clientCapabilities: {} },
      })}\n`,
      holdInputUntil: /"id":1[,}].*\n/,
      timeoutMs: DISCOVERY_TIMEOUT_MS,
      maxBytes: DISCOVERY_MAX_OUTPUT_BYTES,
      cwd,
    },
  );
  if (outcome === null) throw new Error(`${definition.label} CLI was not found.`);
  if (outcome.error) throw new Error(outcome.error);
  if (outcome.code !== 0) throw new Error(`Model discovery failed (${failureDetail(outcome)}).`);
  return parseGrokModels(outcome.stdout);
}

async function discoverGenericModels(
  definition: DesktopProviderDefinition,
  env: DesktopEnv,
  run: CliRunner,
  cwd: string,
): Promise<DesktopProviderModel[]> {
  if (!definition.modelsArgs || definition.modelsArgs.length === 0) return [];
  return runModelsArgs(definition, env, run, cwd);
}

async function discoverModels(
  definition: DesktopProviderDefinition,
  env: DesktopEnv,
  run: CliRunner,
  cwd: string,
): Promise<DesktopProviderModel[]> {
  switch (definition.driver) {
    case 'claude':
      return discoverClaudeModels(definition, env, run, cwd);
    case 'codex':
      return discoverCodexModels(definition, env, run, cwd);
    case 'opencode':
      return discoverOpencodeModels(definition, env, run, cwd);
    case 'grok':
      return discoverGrokModels(definition, env, run, cwd);
    case 'generic':
      return discoverGenericModels(definition, env, run, cwd);
  }
}

function cloneModels(models: readonly DesktopProviderModel[]): DesktopProviderModel[] {
  return models.map((model) => ({
    ...model,
    efforts: [...model.efforts],
  }));
}

function cacheKey(definition: DesktopProviderDefinition, version: string | null): string {
  return JSON.stringify({
    id: definition.id,
    driver: definition.driver,
    command: definition.command,
    args: definition.args,
    modelsArgs: definition.modelsArgs ?? [],
    version: version ?? '',
  });
}

export const MODEL_LIST_TTL_MS = 10 * 60_000;

function providerSignature(definition: DesktopProviderDefinition): string {
  return JSON.stringify([
    definition.id,
    definition.driver,
    definition.command,
    definition.args,
    definition.modelsArgs ?? [],
  ]);
}

export class ProviderDiscoveryCache {
  private readonly entries = new Map<string, { at: number; models: DesktopProviderModel[] }>();
  private readonly inFlight = new Map<string, Promise<DesktopProviderCatalogEntry>>();
  private generation = 0;

  get size(): number {
    return this.entries.size;
  }

  get(
    definition: DesktopProviderDefinition,
    version: string | null,
  ): DesktopProviderModel[] | null {
    const entry = this.entries.get(cacheKey(definition, version));
    return entry && Date.now() - entry.at < MODEL_LIST_TTL_MS ? cloneModels(entry.models) : null;
  }

  set(
    definition: DesktopProviderDefinition,
    version: string | null,
    models: DesktopProviderModel[],
    generation = this.generation,
  ): void {
    if (generation !== this.generation) return;
    this.entries.set(cacheKey(definition, version), {
      at: Date.now(),
      models: cloneModels(models),
    });
  }

  currentGeneration(): number {
    return this.generation;
  }

  runCatalogEntry(
    signature: string,
    task: () => Promise<DesktopProviderCatalogEntry>,
  ): Promise<DesktopProviderCatalogEntry> {
    const existing = this.inFlight.get(signature);
    if (existing) return existing;
    let promise: Promise<DesktopProviderCatalogEntry>;
    promise = task().finally(() => {
      if (this.inFlight.get(signature) === promise) this.inFlight.delete(signature);
    });
    this.inFlight.set(signature, promise);
    return promise;
  }

  clear(): void {
    this.entries.clear();
    this.inFlight.clear();
    this.generation += 1;
  }
}

export const providerDiscoveryCache = new ProviderDiscoveryCache();

interface VersionProbe {
  status: DesktopProviderStatus;
  installed: boolean;
  version: string | null;
  message: string | null;
}

async function probeVersion(
  definition: DesktopProviderDefinition,
  env: DesktopEnv,
  run: CliRunner,
  cwd: string,
): Promise<VersionProbe> {
  try {
    const outcome = await run(definition.command, ['--version'], env, {
      timeoutMs: PROBE_TIMEOUT_MS,
      maxBytes: 64 * 1024,
      cwd,
    });
    if (outcome === null) {
      return {
        status: DESKTOP_PROVIDER_STATUS.MISSING,
        installed: false,
        version: null,
        message: 'Not found on this device.',
      };
    }
    if (outcome.error) {
      return {
        status: DESKTOP_PROVIDER_STATUS.ERROR,
        installed: false,
        version: null,
        message: summarizeDetail(outcome.error),
      };
    }
    if (outcome.code !== 0) {
      return {
        status: DESKTOP_PROVIDER_STATUS.ERROR,
        installed: false,
        version: null,
        message: `Version check failed (${failureDetail(outcome)}).`,
      };
    }
    return {
      status: DESKTOP_PROVIDER_STATUS.INSTALLED,
      installed: true,
      version: cleanVersionLine(outcome.stdout),
      message: null,
    };
  } catch (error) {
    return {
      status: DESKTOP_PROVIDER_STATUS.ERROR,
      installed: false,
      version: null,
      message: summarizeDetail(errorMessage(error)),
    };
  }
}

function baseEntry(
  definition: DesktopProviderDefinition,
  probe: VersionProbe,
  models: DesktopProviderModel[],
  overrides: Partial<Pick<DesktopProviderCatalogEntry, 'status' | 'message'>> = {},
): DesktopProviderCatalogEntry {
  return {
    id: definition.id,
    label: definition.label,
    driver: definition.driver,
    command: definition.command,
    args: [...definition.args],
    ...(definition.modelsArgs ? { modelsArgs: [...definition.modelsArgs] } : {}),
    builtin: definition.builtin,
    custom: !definition.builtin,
    status: overrides.status ?? probe.status,
    installed: probe.installed,
    version: probe.version,
    message: overrides.message ?? probe.message,
    models,
    defaultModel: CLI_DEFAULT,
  };
}

export interface DiscoverCatalogOptions {
  env?: DesktopEnv;
  run?: CliRunner;
  cache?: ProviderDiscoveryCache;
  refresh?: boolean;
}

async function discoverDefinition(
  definition: DesktopProviderDefinition,
  env: DesktopEnv,
  run: CliRunner,
  cache: ProviderDiscoveryCache,
  generation: number,
): Promise<DesktopProviderCatalogEntry> {
  const cwd = mkdtempSync(join(tmpdir(), 'jobs-finder-provider-discovery-'));
  try {
    const probe = await probeVersion(definition, env, run, cwd);
    const cached = probe.installed ? cache.get(definition, probe.version) : null;
    if (cached) return baseEntry(definition, probe, cached);
    if (!probe.installed) {
      return baseEntry(definition, probe, DEFAULT_MODEL_ONLY);
    }
    try {
      const discovered = await discoverModels(definition, env, run, cwd);
      if (discovered.length === 0) throw new Error('No models were returned.');
      cache.set(definition, probe.version, discovered, generation);
      return baseEntry(definition, probe, discovered);
    } catch (error) {
      return baseEntry(definition, probe, DEFAULT_MODEL_ONLY, {
        status: DESKTOP_PROVIDER_STATUS.ERROR,
        message: summarizeDetail(errorMessage(error)),
      });
    }
  } finally {
    try {
      rmSync(cwd, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch (error) {
      console.warn(`Could not remove a temporary folder: ${errorMessage(error)}`);
    }
  }
}

export async function discoverDesktopProviderCatalog(
  providers: readonly DesktopProviderDefinition[],
  options: DiscoverCatalogOptions = {},
): Promise<DesktopProviderCatalogEntry[]> {
  const env = options.env ?? process.env;
  const run = options.run ?? runCli;
  const cache = options.cache ?? providerDiscoveryCache;
  if (options.refresh) cache.clear();
  const childEnv = buildProbeEnv(env);
  return Promise.all(
    providers.map((definition) => {
      const generation = cache.currentGeneration();
      return cache.runCatalogEntry(providerSignature(definition), () =>
        discoverDefinition(definition, childEnv, run, cache, generation),
      );
    }),
  );
}

export function customProviderDefinitions(
  custom: readonly DesktopCustomProvider[],
): DesktopProviderDefinition[] {
  return custom.map((provider) => ({
    id: provider.id,
    label: provider.label,
    driver: provider.driver,
    command: provider.command,
    args: [...provider.args],
    ...(provider.modelsArgs ? { modelsArgs: [...provider.modelsArgs] } : {}),
    builtin: false,
  }));
}

export type { DesktopProviderDriver };
