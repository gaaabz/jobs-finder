import {
  DEFAULT_DESKTOP_PROVIDER as DEFAULT_DESKTOP_SCORING_PROVIDER,
  DESKTOP_PROVIDER as DESKTOP_SCORING_PROVIDER,
  type DesktopProviderDefinition,
  isBuiltinDesktopProvider,
  isCustomDesktopProviderId,
  resolveDesktopProviderDefinition,
} from '@jobs-finder/database/desktop-ai';
import { CV_ROUTER_TASK } from './cv-router';
import type { LocalCliCommonOptions } from './local-invoker';
import { createLocalInvokerFromDefinition, localScorerProviderName } from './local-provider';
import { LocalCliScorer } from './local-scorer';
import type { JobScorer } from './types';

export {
  DEFAULT_DESKTOP_SCORING_PROVIDER,
  DESKTOP_SCORING_PROVIDER,
  isBuiltinDesktopProvider,
  isCustomDesktopProviderId,
};

export type DesktopScoringProvider = string;

export function isDesktopScoringProvider(value: unknown): value is DesktopScoringProvider {
  return isBuiltinDesktopProvider(value) || isCustomDesktopProviderId(value);
}

export interface DesktopScorerOptions extends LocalCliCommonOptions {
  concurrency?: number;
}

export function createDesktopScorer(
  provider: DesktopScoringProvider,
  options: DesktopScorerOptions = {},
  providerConfig?: DesktopProviderDefinition,
): JobScorer {
  const definition = providerConfig ?? resolveDesktopProviderDefinition(provider, []);
  if (!definition || definition.id !== provider) {
    throw new Error(`unknown desktop scoring provider: ${provider}`);
  }
  const invoker = createLocalInvokerFromDefinition(definition, options);
  return new LocalCliScorer({
    provider: localScorerProviderName(definition),
    invoker,
    router: createLocalInvokerFromDefinition(definition, options, CV_ROUTER_TASK),
    concurrency: options.concurrency,
  });
}
