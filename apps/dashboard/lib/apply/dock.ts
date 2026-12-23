import type { ApplicationStatus } from '@jobs-finder/database';
import type { AttemptField, FieldQuestion } from '@jobs-finder/database/apply-browser';
import type { ApplicationView } from './types';

const DOCK_MIN = 420;
const FACTORY_MIN = 480;

export function clampDockWidth(width: number, viewport: number): number {
  return Math.round(Math.max(DOCK_MIN, Math.min(width, viewport - FACTORY_MIN)));
}

const LIVE = new Set<ApplicationStatus>(['QUEUED', 'FILLING', 'APPROVED', 'SUBMITTING']);
const WAITING = new Set<ApplicationStatus>(['NEEDS_LINK', 'NEEDS_REVIEW', 'UNCERTAIN']);

export const needsUser = (item: ApplicationView): boolean => WAITING.has(item.status);

const isActive = (item: ApplicationView): boolean => LIVE.has(item.status) || needsUser(item);

export function activeApplications(items: readonly ApplicationView[]): ApplicationView[] {
  const rank = (item: ApplicationView): number =>
    (item.browserOpen ? 0 : 2) + (needsUser(item) ? 0 : 1);
  return items.filter(isActive).toSorted((a, b) => rank(a) - rank(b));
}

export const inTabOrder = (items: readonly ApplicationView[]): ApplicationView[] =>
  items.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

export type OpenQuestion = AttemptField & { ask: FieldQuestion };

export function openQuestions(
  { status, browserOpen, fields }: ApplicationView,
  sent: ReadonlyMap<string, number>,
): OpenQuestion[] {
  if (status !== 'NEEDS_REVIEW' || !browserOpen) return [];
  const open = fields.filter(
    (field): field is OpenQuestion =>
      field.ask !== undefined && sent.get(field.ask.id) !== field.ask.refused,
  );
  return [
    ...open.filter((field) => field.source === 'missing'),
    ...open.filter((field) => field.source === 'draft'),
  ];
}

export function justFinished(
  before: readonly ApplicationView[],
  now: readonly ApplicationView[],
): ApplicationView[] {
  const active = new Set(before.filter(isActive).map((item) => item.id));
  return now.filter(
    (item) => active.has(item.id) && (item.status === 'SUBMITTED' || item.status === 'FAILED'),
  );
}
