import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CLI_DEFAULT,
  isSafeDesktopEffort,
  isSafeDesktopModel,
} from '@jobs-finder/database/desktop-ai';
import {
  buildNativeSessionEnv,
  classifyLocalFailure,
  DEFAULT_LOCAL_CLI_TIMEOUT_MS,
  isUsageLimitText,
  runLocalProcess,
} from '../lib/local-cli';
import { composeStructuredPrompt, extractJsonValue } from '../lib/local-json';
import type { LocalCliCommonOptions, LocalCliInvoker, LocalTask } from './local-invoker';
import { OPENCODE_AGENT, prepareIsolatedOpencodeEnv } from './opencode-config';
import { QuotaExhaustedError } from './types';

const LABEL = 'opencode CLI';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function buildLocalOpencodeModelSpec(
  model: string | undefined,
  effort: string | undefined,
): string | null {
  const explicit = model === undefined || model === CLI_DEFAULT ? undefined : model;
  if (explicit !== undefined && !isSafeDesktopModel(explicit)) {
    throw new Error('Unsupported OpenCode model.');
  }
  if (effort !== undefined && !isSafeDesktopEffort(effort)) {
    throw new Error('Unsupported OpenCode effort.');
  }
  if (explicit === undefined) {
    if (effort !== undefined) throw new Error('OpenCode effort requires an explicit model.');
    return null;
  }
  if (effort === undefined) return explicit;
  const base = explicit.split('#')[0] ?? explicit;
  return effort === 'default' ? base : `${base}#${effort}`;
}

export function buildLocalOpencodeArgs(
  model: string | undefined,
  effort: string | undefined,
  binaryArgs: readonly string[] = [],
): string[] {
  const modelSpec = buildLocalOpencodeModelSpec(model, effort);
  return [
    ...binaryArgs,
    'run',
    '--format',
    'json',
    '--archived',
    '--standalone',
    '--agent',
    OPENCODE_AGENT,
    '--title',
    'Jobs Finder',
    ...(modelSpec ? ['--model', modelSpec] : []),
  ];
}

function opencodeErrorEvent(record: Record<string, unknown>): string | null {
  if (record.type !== 'error' && record.is_error !== true) return null;
  const error = record.error;
  if (isRecord(error) && typeof error.message === 'string') return error.message;
  if (typeof error === 'string') return error;
  if (typeof record.message === 'string') return record.message;
  return 'unknown error';
}

function parseOpencodeTextEntries(raw: string): {
  parsedLines: number;
  texts: Array<{ id: string | null; text: string }>;
  resultValue: { value: unknown } | null;
  error: string | null;
} {
  const texts: Array<{ id: string | null; text: string }> = [];
  let resultValue: { value: unknown } | null = null;
  let error: string | null = null;
  let parsedLines = 0;
  const addText = (id: string | null, text: string): void => {
    if (id !== null) {
      const existing = texts.find((entry) => entry.id === id);
      if (existing) {
        existing.text = text;
        return;
      }
    }
    texts.push({ id, text });
  };
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    parsedLines += 1;
    const events = Array.isArray(parsed) ? parsed : [parsed];
    for (const event of events) {
      if (!isRecord(event)) continue;
      const eventError = opencodeErrorEvent(event);
      if (eventError !== null) {
        error = eventError;
        continue;
      }
      if (event.type === 'result' || event.type === 'final') {
        if (event.result !== undefined) resultValue = { value: event.result };
        continue;
      }
      const part = isRecord(event.part)
        ? event.part
        : isRecord(event.properties) && isRecord(event.properties.part)
          ? event.properties.part
          : isRecord(event.data) && isRecord(event.data.part)
            ? event.data.part
            : null;
      if (part && part.type === 'text' && typeof part.text === 'string') {
        addText(typeof part.id === 'string' ? part.id : null, part.text);
        continue;
      }
      if (event.type === 'text' && typeof event.text === 'string') {
        addText(typeof event.id === 'string' ? event.id : null, event.text);
        continue;
      }
      if (event.type === 'assistant' && typeof event.text === 'string') {
        addText(typeof event.id === 'string' ? event.id : null, event.text);
      }
    }
  }
  return { parsedLines, texts, resultValue, error };
}

export function parseLocalOpencodeOutput(raw: string): unknown {
  const state = parseOpencodeTextEntries(raw);
  if (state.error !== null) {
    if (isUsageLimitText(state.error)) {
      throw new QuotaExhaustedError(`${LABEL} reported usage limit: ${state.error}`);
    }
    throw new Error(`${LABEL} reported an error: ${state.error}`);
  }
  if (state.resultValue !== null) {
    const value = state.resultValue.value;
    if (typeof value === 'string') return extractJsonValue(value, LABEL);
    return value;
  }
  if (state.texts.length > 0) {
    return extractJsonValue(state.texts.map((entry) => entry.text).join('\n'), LABEL);
  }
  if (state.parsedLines > 0) throw new Error(`${LABEL} returned no assistant text.`);
  return extractJsonValue(raw, LABEL);
}

export class LocalOpencodeInvoker implements LocalCliInvoker {
  readonly model: string;
  private readonly binary: string;
  private readonly timeoutMs: number;
  private readonly args: string[];
  private readonly env: NodeJS.ProcessEnv;
  private readonly tempRoot: string;
  private readonly task?: LocalTask;

  constructor(options: LocalCliCommonOptions = {}, task?: LocalTask) {
    this.task = task;
    const explicitModel =
      options.model === undefined || options.model === CLI_DEFAULT ? undefined : options.model;
    if (explicitModel !== undefined && !isSafeDesktopModel(explicitModel)) {
      throw new Error('Unsupported OpenCode model.');
    }
    if (options.effort !== undefined && !isSafeDesktopEffort(options.effort)) {
      throw new Error('Unsupported OpenCode effort.');
    }
    if (explicitModel === undefined && options.effort !== undefined) {
      throw new Error('OpenCode effort requires an explicit model.');
    }
    this.model = explicitModel ?? 'opencode-default';
    this.binary = options.binary ?? 'opencode';
    this.timeoutMs = options.timeoutMs ?? DEFAULT_LOCAL_CLI_TIMEOUT_MS;
    this.args = buildLocalOpencodeArgs(explicitModel, options.effort, options.binaryArgs ?? []);
    this.env = buildNativeSessionEnv(options.env ?? process.env, options.extraEnv);
    this.tempRoot = options.tempRoot ?? tmpdir();
  }

  async invoke(prompt: string, signal?: AbortSignal): Promise<unknown> {
    const root = mkdtempSync(join(this.tempRoot, 'jobs-finder-local-opencode-'));
    try {
      const workDir = join(root, 'work');
      mkdirSync(workDir);
      const env = prepareIsolatedOpencodeEnv(this.env, root);
      let result: Awaited<ReturnType<typeof runLocalProcess>>;
      try {
        result = await runLocalProcess({
          binary: this.binary,
          args: this.args,
          input: composeStructuredPrompt(prompt, this.task),
          cwd: workDir,
          env,
          timeoutMs: this.timeoutMs,
          label: LABEL,
          signal,
        });
      } catch (error) {
        if (signal?.aborted) throw new Error('aborted');
        throw classifyLocalFailure(
          LABEL,
          error instanceof Error ? error.message : String(error),
          error,
        );
      }
      if (result.code !== 0) {
        throw classifyLocalFailure(
          LABEL,
          `exit code ${String(result.code)} ${result.stderr} ${result.stdout}`.trim(),
        );
      }
      return parseLocalOpencodeOutput(result.stdout);
    } finally {
      try {
        rmSync(join(root, 'config'), { recursive: true, force: true });
        rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch (error) {
        console.warn(`${LABEL} left a temporary folder behind: ${String(error)}`);
      }
    }
  }
}
