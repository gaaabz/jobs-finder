import type { DistilledProfile } from '@jobs-finder/database';
import { CANDIDATE_LEVEL_LABELS } from './types';

/** Mirrors distilledLines in apps/harness/src/scoring/prompt.ts; keep the two in step. */
export function distilledPromptLines(distilled: DistilledProfile): string[] {
  const skills = distilled.skills.map((skill) =>
    [skill.name, skill.years !== null ? `${skill.years}y` : null, skill.level]
      .filter((part) => part !== null)
      .join(' '),
  );
  const list = (label: string, values: string[]) =>
    values.length > 0 ? `${label}: ${values.join(', ')}` : null;

  return [
    list('Skills', skills),
    distilled.seniority ? `Level: ${CANDIDATE_LEVEL_LABELS[distilled.seniority]}` : null,
    distilled.leadership ? `Leadership: ${distilled.leadership}` : null,
    list('Domains', distilled.domains),
    list('Fundamentals', distilled.fundamentals),
    ...(distilled.highlights.length > 0
      ? ['Highlights:', ...distilled.highlights.map((highlight) => `- ${highlight}`)]
      : []),
  ].filter((line): line is string => line !== null);
}
