import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CLI_DEFAULT,
  isSafeDesktopEffort,
  isSafeDesktopModel,
} from '@jobs-finder/database/desktop-ai';
import { buildIsolatedGrokEnv } from '@jobs-finder/database/grok-env';
import {
  buildNativeSessionEnv,
  classifyLocalFailure,
  DEFAULT_LOCAL_CLI_TIMEOUT_MS,
  runLocalProcess,
} from '../lib/local-cli';
import { composeStructuredPrompt, extractJsonValue } from '../lib/local-json';
import type { LocalCliCommonOptions, LocalCliInvoker, LocalTask } from './local-invoker';
import { RESPONSE_SCHEMA, SCORING_SYSTEM_PROMPT } from './prompt';
import { QuotaExhaustedError } from './types';

const LABEL = 'grok CLI';
const DEFAULT_GROK_MODEL = 'grok-default';
const DEFAULT_TASK: LocalTask = { schema: RESPONSE_SCHEMA, systemPrompt: SCORING_SYSTEM_PROMPT };
const GROK_LIMIT_PATTERN = /out of credits|spending limit/i;

function grokFailure(detail: string, cause?: unknown): Error {
  return GROK_LIMIT_PATTERN.test(detail)
    ? new QuotaExhaustedError(`${LABEL} reported usage limit: ${detail}`, cause)
    : classifyLocalFailure(LABEL, detail, cause);
}

export function buildLocalGrokArgs(
  systemPromptPath: string,
  model: string | undefined,
  effort: string | undefined,
): string[] {
  return [
    '--system-prompt-file',
    systemPromptPath,
    '--output-format',
    'json',
    '--verbatim',
    '--permission-mode',
    'dontAsk',
    '--tools',
    'todo_write',
    '--disallowed-tools',
    'todo_write,search_tool,use_tool',
    '--disable-web-search',
    '--no-subagents',
    '--no-memory',
    '--no-plan',
    ...(model ? ['--model', model] : []),
    ...(effort ? ['--reasoning-effort', effort] : []),
    '-p',
  ];
}

export function parseLocalGrokOutput(stdout: string): unknown {
  const envelope = extractJsonValue(stdout, LABEL) as {
    is_error?: boolean;
    result?: unknown;
    error?: unknown;
  } | null;
  if (envelope?.is_error) {
    throw grokFailure(String(envelope.error ?? envelope.result ?? 'unknown error'));
  }
  if (typeof envelope?.result !== 'string') {
    throw new Error(`${LABEL} returned an unexpected output shape`);
  }
  return extractJsonValue(envelope.result, LABEL);
}

export class LocalGrokInvoker implements LocalCliInvoker {
  readonly model: string;
  private readonly explicitModel: string | undefined;
  private readonly effort: string | undefined;
  private readonly binary: string;
  private readonly binaryArgs: readonly string[];
  private readonly timeoutMs: number;
  private readonly env: NodeJS.ProcessEnv;
  private readonly tempRoot: string;
  private readonly systemPrompt: string;

  constructor(options: LocalCliCommonOptions = {}, task: LocalTask = DEFAULT_TASK) {
    if (options.model !== undefined && !isSafeDesktopModel(options.model)) {
      throw new Error('Unsupported Grok model.');
    }
    if (options.effort !== undefined && !isSafeDesktopEffort(options.effort)) {
      throw new Error('Unsupported Grok effort.');
    }
    this.explicitModel = options.model === CLI_DEFAULT ? undefined : options.model;
    this.model = this.explicitModel ?? DEFAULT_GROK_MODEL;
    this.effort = options.effort;
    this.binary = options.binary ?? 'grok';
    this.binaryArgs = options.binaryArgs ?? [];
    this.timeoutMs = options.timeoutMs ?? DEFAULT_LOCAL_CLI_TIMEOUT_MS;
    this.env = buildNativeSessionEnv(options.env ?? process.env, options.extraEnv);
    this.tempRoot = options.tempRoot ?? tmpdir();
    this.systemPrompt = composeStructuredPrompt('', task).trim();
  }

  async invoke(prompt: string, signal?: AbortSignal): Promise<unknown> {
    const root = mkdtempSync(join(this.tempRoot, 'jobs-finder-local-grok-'));
    try {
      const workDir = join(root, 'work');
      const systemPromptPath = join(root, 'system-prompt.txt');
      mkdirSync(workDir);
      writeFileSync(systemPromptPath, this.systemPrompt, 'utf8');
      let result: Awaited<ReturnType<typeof runLocalProcess>>;
      try {
        result = await runLocalProcess({
          binary: this.binary,
          args: [
            ...this.binaryArgs,
            ...buildLocalGrokArgs(systemPromptPath, this.explicitModel, this.effort),
          ],
          input: prompt,
          cwd: workDir,
          env: buildIsolatedGrokEnv(this.env, root),
          timeoutMs: this.timeoutMs,
          label: LABEL,
          signal,
        });
      } catch (error) {
        if (signal?.aborted) throw new Error('aborted');
        throw grokFailure(error instanceof Error ? error.message : String(error), error);
      }
      if (result.code !== 0) {
        throw grokFailure(
          `exit code ${String(result.code)} ${result.stderr} ${result.stdout}`.trim(),
        );
      }
      return parseLocalGrokOutput(result.stdout);
    } finally {
      try {
        rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch (error) {
        console.warn(`${LABEL} left a temporary folder behind: ${String(error)}`);
      }
    }
  }
}
