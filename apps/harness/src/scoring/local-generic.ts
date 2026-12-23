import { mkdtempSync, rmSync } from 'node:fs';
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
  runLocalProcess,
} from '../lib/local-cli';
import { composeStructuredPrompt, extractJsonValue } from '../lib/local-json';
import type { LocalCliCommonOptions, LocalCliInvoker, LocalTask } from './local-invoker';

const LABEL = 'custom CLI';

export function expandGenericArgs(
  template: readonly string[],
  model: string | undefined,
  effort: string | undefined,
): string[] {
  const result: string[] = [];
  for (let index = 0; index < template.length; index++) {
    const raw = template[index] ?? '';
    const hasModel = raw.includes('{model}');
    const hasEffort = raw.includes('{effort}');
    const missing = (hasModel && !model) || (hasEffort && !effort);
    if (missing) {
      const exactPlaceholder = raw === '{model}' || raw === '{effort}';
      if (exactPlaceholder && result.length > 0 && index > 0) {
        const previous = template[index - 1] ?? '';
        if (/^--?[A-Za-z0-9]/.test(previous) && result.at(-1) === previous) result.pop();
      }
      continue;
    }
    let next = raw;
    if (model) next = next.replaceAll('{model}', model);
    if (effort) next = next.replaceAll('{effort}', effort);
    result.push(next);
  }
  return result;
}

export class LocalGenericInvoker implements LocalCliInvoker {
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
      throw new Error('Unsupported custom provider model.');
    }
    if (options.effort !== undefined && !isSafeDesktopEffort(options.effort)) {
      throw new Error('Unsupported custom provider effort.');
    }
    this.model = explicitModel ?? CLI_DEFAULT;
    this.binary = options.binary ?? 'custom';
    this.timeoutMs = options.timeoutMs ?? DEFAULT_LOCAL_CLI_TIMEOUT_MS;
    this.args = expandGenericArgs(options.binaryArgs ?? [], explicitModel, options.effort);
    this.env = buildNativeSessionEnv(options.env ?? process.env, options.extraEnv);
    this.tempRoot = options.tempRoot ?? tmpdir();
  }

  async invoke(prompt: string, signal?: AbortSignal): Promise<unknown> {
    const workDir = mkdtempSync(join(this.tempRoot, 'jobs-finder-local-generic-'));
    try {
      let result: Awaited<ReturnType<typeof runLocalProcess>>;
      try {
        result = await runLocalProcess({
          binary: this.binary,
          args: this.args,
          input: composeStructuredPrompt(prompt, this.task),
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
      return extractJsonValue(result.stdout, LABEL);
    } finally {
      rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}
