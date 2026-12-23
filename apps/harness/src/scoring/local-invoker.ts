import type { DesktopEffort } from '@jobs-finder/database/desktop-ai';

export interface LocalCliInvoker {
  readonly model: string;
  invoke(prompt: string, signal?: AbortSignal): Promise<unknown>;
}

export interface LocalTask {
  schema: object;
  systemPrompt: string;
}

export interface LocalCliCommonOptions {
  binary?: string;
  binaryArgs?: readonly string[];
  model?: string;
  effort?: DesktopEffort;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  extraEnv?: Record<string, string>;
  tempRoot?: string;
}
