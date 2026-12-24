import {
  type DesktopCustomProvider,
  type DesktopProviderDefinition,
  resolveDesktopProviderDefinition,
} from '@jobs-finder/database/desktop-ai';
import { LocalClaudeInvoker } from './local-claude';
import { LocalCodexInvoker } from './local-codex';
import { LocalGenericInvoker } from './local-generic';
import { LocalGrokInvoker } from './local-grok';
import type { LocalCliCommonOptions, LocalCliInvoker, LocalTask } from './local-invoker';
import { LocalOpencodeInvoker } from './local-opencode';

export function localScorerProviderName(definition: DesktopProviderDefinition): string {
  switch (definition.id) {
    case 'CLAUDE_LOCAL':
      return 'claude-local';
    case 'CODEX_LOCAL':
      return 'codex-local';
    case 'opencode-local':
      return 'opencode-local';
    case 'GROK_LOCAL':
      return 'grok-local';
    default:
      return definition.id;
  }
}

export function createLocalInvokerFromDefinition(
  definition: DesktopProviderDefinition,
  options: LocalCliCommonOptions = {},
  task?: LocalTask,
): LocalCliInvoker {
  const resolved: LocalCliCommonOptions = {
    ...options,
    binary: options.binary ?? definition.command,
    binaryArgs: options.binaryArgs ?? definition.args,
  };
  switch (definition.driver) {
    case 'claude':
      return new LocalClaudeInvoker(resolved, task);
    case 'codex':
      return new LocalCodexInvoker(resolved, task);
    case 'opencode':
      return new LocalOpencodeInvoker(resolved, task);
    case 'grok':
      return new LocalGrokInvoker(resolved, task);
    case 'generic':
      return new LocalGenericInvoker(resolved, task);
  }
}

export function createLocalInvoker(
  providerId: string,
  options: LocalCliCommonOptions = {},
  task?: LocalTask,
  customProviders: readonly DesktopCustomProvider[] = [],
): LocalCliInvoker {
  const definition = resolveDesktopProviderDefinition(providerId, customProviders);
  if (!definition) throw new Error(`unknown local provider: ${providerId}`);
  return createLocalInvokerFromDefinition(definition, options, task);
}
