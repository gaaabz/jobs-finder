import type { CvRole, RoleCvSet } from '@jobs-finder/database';
import {
  resolveDesktopCv,
  resolveDesktopProviderDefinition,
} from '@jobs-finder/database/desktop-ai';
import { readDesktopSettings } from '../scoring/desktop-settings';
import type { LocalCliInvoker, LocalTask } from '../scoring/local-invoker';
import { createLocalInvokerFromDefinition } from '../scoring/local-provider';
import { buildCoveredSkillsPrompt, COVERED_SKILLS_TASK, readCoveredSkills } from './covered-skills';
import {
  buildExtractionPrompt,
  EXTRACTION_PROMPT_VERSION,
  EXTRACTION_SCHEMA,
  EXTRACTION_SYSTEM_PROMPT,
  type ProfileExtractor,
} from './extraction';
import { buildRoleCvPrompt, buildRoleCvSet, ROLE_CV_TASK } from './role-cv';

export class LocalProfileExtractor implements ProfileExtractor {
  model = 'cli-default';
  readonly promptVersion = EXTRACTION_PROMPT_VERSION;

  async extract(cvText: string, signal?: AbortSignal): Promise<unknown> {
    const invoker = await this.invoker({
      schema: EXTRACTION_SCHEMA,
      systemPrompt: EXTRACTION_SYSTEM_PROMPT,
    });
    this.model = invoker.model;
    return invoker.invoke(buildExtractionPrompt(cvText), signal);
  }

  async buildRoleCvs(
    cvText: string,
    roles: readonly CvRole[],
    signal?: AbortSignal,
  ): Promise<RoleCvSet> {
    const invoker = await this.invoker(ROLE_CV_TASK);
    const output = await invoker.invoke(buildRoleCvPrompt(cvText, roles), signal);
    return buildRoleCvSet(cvText, output, roles);
  }

  async coveredSkills(
    cvText: string,
    names: readonly string[],
    signal?: AbortSignal,
  ): Promise<boolean[]> {
    const invoker = await this.invoker(COVERED_SKILLS_TASK);
    const output = await invoker.invoke(buildCoveredSkillsPrompt(cvText, names), signal);
    return readCoveredSkills(output, names);
  }

  private async invoker(task: LocalTask): Promise<LocalCliInvoker> {
    const settings = await readDesktopSettings();
    if (!settings.ok) throw new Error(settings.reason);
    const { provider, ...options } = resolveDesktopCv(settings);
    const definition = resolveDesktopProviderDefinition(provider, settings.providers ?? []);
    if (!definition) throw new Error(`unknown desktop provider: ${provider}`);
    return createLocalInvokerFromDefinition(definition, options, task);
  }
}
