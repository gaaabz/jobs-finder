import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CLI_DEFAULT,
  isSafeDesktopEffort,
  isSafeDesktopModel,
} from '@jobs-finder/database/desktop-ai';
import { buildClaudeArgs, DEFAULT_CLAUDE_MODEL } from '../lib/claude-cli';
import {
  buildNativeSessionEnv,
  classifyLocalFailure,
  DEFAULT_LOCAL_CLI_TIMEOUT_MS,
  isUsageLimitText,
  runLocalProcess,
} from '../lib/local-cli';
import type { LocalCliCommonOptions, LocalCliInvoker, LocalTask } from './local-invoker';
import { RESPONSE_SCHEMA, SCORING_SYSTEM_PROMPT } from './prompt';
import { QuotaExhaustedError } from './types';

const LABEL = 'claude CLI';

interface ClaudeEnvelope {
  result?: string;
  is_error?: boolean;
  structured_output?: unknown;
}

export function buildLocalClaudeArgs(
  model: string,
  schema: object = RESPONSE_SCHEMA,
  systemPrompt: string = SCORING_SYSTEM_PROMPT,
): string[] {
  const args = buildClaudeArgs(model, schema, systemPrompt);
  if (model === CLI_DEFAULT) args.splice(args.lastIndexOf('--model'), 2);
  return [...args, '--no-session-persistence'];
}

export function buildLocalClaudeEnv(
  baseEnv: NodeJS.ProcessEnv,
  extraEnv: Record<string, string> = {},
): NodeJS.ProcessEnv {
  return buildNativeSessionEnv(baseEnv, { MAX_THINKING_TOKENS: '0', ...extraEnv });
}

export function parseClaudeEnvelope(stdout: string): unknown {
  let envelope: ClaudeEnvelope;
  try {
    envelope = JSON.parse(stdout) as ClaudeEnvelope;
  } catch (error) {
    throw new Error(
      `${LABEL} returned non-JSON output (${String(error)}): ${stdout.slice(0, 500)}`,
    );
  }
  if (typeof envelope !== 'object' || envelope === null) {
    throw new Error(`${LABEL} returned an unexpected output shape`);
  }
  if (typeof envelope.result === 'string' && isUsageLimitText(envelope.result)) {
    throw new QuotaExhaustedError(`${LABEL} reported usage limit: ${envelope.result}`);
  }
  if (envelope.is_error) {
    throw new Error(`${LABEL} reported an error: ${envelope.result ?? 'unknown error'}`);
  }
  return envelope.structured_output;
}

export class LocalClaudeInvoker implements LocalCliInvoker {
  readonly model: string;
  private readonly binary: string;
  private readonly binaryArgs: readonly string[];
  private readonly timeoutMs: number;
  private readonly args: string[];
  private readonly env: NodeJS.ProcessEnv;
  private readonly tempRoot: string;

  constructor(options: LocalCliCommonOptions = {}, task?: LocalTask) {
    this.model = options.model ?? DEFAULT_CLAUDE_MODEL;
    if (!isSafeDesktopModel(this.model)) throw new Error('Unsupported Claude model.');
    this.binary = options.binary ?? 'claude';
    this.binaryArgs = options.binaryArgs ?? [];
    this.timeoutMs = options.timeoutMs ?? DEFAULT_LOCAL_CLI_TIMEOUT_MS;
    this.args = [
      ...this.binaryArgs,
      ...buildLocalClaudeArgs(this.model, task?.schema, task?.systemPrompt),
    ];
    if (options.effort !== undefined) {
      if (!isSafeDesktopEffort(options.effort)) throw new Error('Unsupported Claude effort.');
      this.args.push('--effort', options.effort);
    }
    this.env = buildLocalClaudeEnv(options.env ?? process.env, options.extraEnv);
    if (this.model !== DEFAULT_CLAUDE_MODEL) delete this.env.MAX_THINKING_TOKENS;
    this.tempRoot = options.tempRoot ?? tmpdir();
  }

  async invoke(prompt: string, signal?: AbortSignal): Promise<unknown> {
    const workDir = mkdtempSync(join(this.tempRoot, 'jobs-finder-local-claude-'));
    try {
      return await this.run(prompt, workDir, signal);
    } finally {
      rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }

  private async run(prompt: string, workDir: string, signal?: AbortSignal): Promise<unknown> {
    let result: Awaited<ReturnType<typeof runLocalProcess>>;
    try {
      result = await runLocalProcess({
        binary: this.binary,
        args: this.args,
        input: prompt,
        cwd: workDir,
        env: this.env,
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
    return parseClaudeEnvelope(result.stdout);
  }
}
