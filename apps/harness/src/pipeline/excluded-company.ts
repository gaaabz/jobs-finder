import { matchesTerm } from './score';

const HIDDEN_COMPANY =
  /^(unknown( company)?|(confidential|confidencial|anonymous|undisclosed)\b.*|(company|empresa) (confidential|confidencial))?$/i;

export function isExcludedCompany(
  job: { company?: string | null; description?: string | null },
  excluded: string[],
): boolean {
  const company = job.company?.trim() ?? '';
  const text = HIDDEN_COMPANY.test(company) ? `${company}\n${job.description ?? ''}` : company;
  return excluded.some((name) => name.trim() && matchesTerm(text.toLowerCase(), name.trim()));
}
