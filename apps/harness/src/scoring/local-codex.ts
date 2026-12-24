import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { prepareIsolatedCodexEnv } from './codex-home';
import type { LocalCliCommonOptions, LocalCliInvoker, LocalTask } from './local-invoker';
import { RESPONSE_SCHEMA, SCORING_SYSTEM_PROMPT } from './prompt';

const LABEL = 'codex CLI';
const RENEW_TIMEOUT_MS = 30_000;

export const DEFAULT_CODEX_MODEL = 'codex-default';

export const CODEX_DISABLED_FEATURES = [
  'shell_tool',
  'unified_exec',
  'view_image',
  'hooks',
  'plugins',
  'apps',
  'browser_use',
  'computer_use',
  'image_generation',
  'goals',
  'multi_agent',
  'code_mode_host',
] as const;

export interface LocalCodexOptions extends LocalCliCommonOptions {
  extraArgs?: readonly string[];
}

export interface CodexRunPaths {
  workDir: string;
  schemaPath: string;
  outputPath: string;
}

export function buildLocalCodexArgs(
  paths: CodexRunPaths,
  model?: string,
  extraArgs: readonly string[] = [],
): string[] {
  const args = [
    'exec',
    '--ephemeral',
    '--ignore-user-config',
    '--ignore-rules',
    '--skip-git-repo-check',
    '--sandbox',
    'read-only',
    '--color',
    'never',
    '--cd',
    paths.workDir,
    '--output-schema',
    paths.schemaPath,
    '--output-last-message',
    paths.outputPath,
    '--config',
    'approval_policy="never"',
    '--config',
    'analytics.enabled=false',
    '--config',
    'skills.include_instructions=false',
  ];
  for (const feature of CODEX_DISABLED_FEATURES) args.push('--disable', feature);
  if (model !== undefined) args.push('--model', model);
  args.push(...extraArgs, '-');
  return args;
}

export function buildLocalCodexEnv(
  baseEnv: NodeJS.ProcessEnv,
  extraEnv: Record<string, string> = {},
): NodeJS.ProcessEnv {
  return buildNativeSessionEnv(baseEnv, extraEnv);
}

export function composeCodexPrompt(prompt: string, systemPrompt = SCORING_SYSTEM_PROMPT): string {
  return `${systemPrompt}\n\n${prompt}`;
}

export function parseCodexLastMessage(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(
      `${LABEL} returned a last message that is not JSON (${String(error)}): ${text.slice(0, 500)}`,
    );
  }
}

export class LocalCodexInvoker implements LocalCliInvoker {
  readonly model: string;
  private readonly explicitModel: string | undefined;
  private readonly binary: string;
  private readonly binaryArgs: readonly string[];
  private readonly timeoutMs: number;
  private readonly env: NodeJS.ProcessEnv;
  private readonly tempRoot: string;
  private readonly extraArgs: readonly string[];

  private readonly task?: LocalTask;

  constructor(options: LocalCodexOptions = {}, task?: LocalTask) {
    this.task = task;
    if (options.model !== undefined && !isSafeDesktopModel(options.model)) {
      throw new Error('Unsupported Codex model.');
    }
    this.explicitModel = options.model === CLI_DEFAULT ? undefined : options.model;
    this.model = this.explicitModel ?? DEFAULT_CODEX_MODEL;
    this.binary = options.binary ?? 'codex';
    this.binaryArgs = options.binaryArgs ?? [];
    this.timeoutMs = options.timeoutMs ?? DEFAULT_LOCAL_CLI_TIMEOUT_MS;
    this.env = buildLocalCodexEnv(options.env ?? process.env, options.extraEnv);
    this.tempRoot = options.tempRoot ?? tmpdir();
    this.extraArgs = options.extraArgs ?? [];
    if (options.effort !== undefined) {
      if (!isSafeDesktopEffort(options.effort)) throw new Error('Unsupported Codex effort.');
      this.extraArgs = [...this.extraArgs, '-c', `model_reasoning_effort="${options.effort}"`];
    }
  }

  async invoke(prompt: string, signal?: AbortSignal): Promise<unknown> {
    const root = mkdtempSync(join(this.tempRoot, 'jobs-finder-local-codex-'));
    const workDir = join(root, 'work');
    mkdirSync(workDir);
    const paths: CodexRunPaths = {
      workDir,
      schemaPath: join(root, 'schema.json'),
      outputPath: join(root, 'last-message.json'),
    };
    try {
      writeFileSync(paths.schemaPath, JSON.stringify(this.task?.schema ?? RESPONSE_SCHEMA), 'utf8');
      let result: Awaited<ReturnType<typeof runLocalProcess>>;
      try {
        const env = await prepareIsolatedCodexEnv(this.env, root, () =>
          runLocalProcess({
            binary: this.binary,
            args: [...this.binaryArgs, 'debug', 'models'],
            input: '',
            cwd: workDir,
            env: this.env,
            timeoutMs: RENEW_TIMEOUT_MS,
            label: LABEL,
          }),
        );
        result = await runLocalProcess({
          binary: this.binary,
          args: [
            ...this.binaryArgs,
            ...buildLocalCodexArgs(paths, this.explicitModel, this.extraArgs),
          ],
          input: composeCodexPrompt(prompt, this.task?.systemPrompt),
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
      let text: string;
      try {
        text = readFileSync(paths.outputPath, 'utf8');
      } catch (error) {
        throw new Error(`${LABEL} did not write a last message: ${String(error)}`);
      }
      return parseCodexLastMessage(text);
    } finally {
      try {
        rmSync(join(root, 'codex-home', 'auth.json'), { force: true });
        rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch (error) {
        console.warn(`${LABEL} left a temporary folder behind: ${String(error)}`);
      }
    }
  }
}
