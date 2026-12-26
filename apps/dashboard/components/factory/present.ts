import type { FactoryEvent, FactoryJob } from '@/lib/factory/types';
import type { FactoryStation } from './scene';

export const MONO = 'font-(family-name:--font-geist-mono)';
export const PANEL =
  'rounded-[12px] border border-[rgba(148,163,184,.13)] bg-[rgba(13,18,32,.78)] backdrop-blur-[8px]';
export const KICKER = `${MONO} text-[10px] font-semibold tracking-[.14em] text-[#8B93A7]`;

export const COLOR = {
  text: '#E6EAF2',
  muted: '#94A3B8',
  dim: '#8B93A7',
  faint: '#5B6478',
  slate: '#64748B',
  green: '#34D399',
  sky: '#38BDF8',
  skyLight: '#7DD3FC',
  violet: '#A78BFA',
  amber: '#F5B84B',
  red: '#F87171',
} as const;

/** Where a posting is in the live pipeline, before its status settles. */
export type LiveStage = 'incoming' | 'analyzing' | 'waiting' | 'queued' | 'scoring' | 'routing';

export type StatusGroup = 'Processing' | 'Good match' | 'Rejected' | 'Applied' | 'Discarded';

export interface StatusView {
  label: string;
  color: string;
  group: StatusGroup;
}

const STAGE_LABELS: Record<LiveStage, string> = {
  incoming: 'Incoming',
  analyzing: 'Analyzing',
  waiting: 'In line',
  queued: 'Queued',
  scoring: 'AI scoring',
  routing: 'Routing',
};

export function statusOf(job: FactoryJob | null, stage: LiveStage | undefined): StatusView {
  if (stage && (!job || job.area === 'queued'))
    return {
      label: STAGE_LABELS[stage],
      color: stage === 'scoring' ? COLOR.violet : COLOR.sky,
      group: 'Processing',
    };
  if (!job) return { label: 'Incoming', color: COLOR.muted, group: 'Processing' };
  switch (job.status) {
    case 'DISCOVERED':
      return { label: 'Queued', color: COLOR.muted, group: 'Processing' };
    case 'SCORING_PENDING':
      return { label: 'Queued · scoring retry', color: COLOR.amber, group: 'Processing' };
    case 'PASSED':
      return { label: 'Good match', color: COLOR.green, group: 'Good match' };
    case 'REJECTED':
      return { label: 'Rejected', color: COLOR.red, group: 'Rejected' };
    case 'APPLIED':
      return { label: 'Applied', color: COLOR.skyLight, group: 'Applied' };
    case 'DISMISSED':
      return { label: 'Discarded', color: COLOR.slate, group: 'Discarded' };
  }
}

export function scoreColor(score: number, threshold: number): string {
  return score >= threshold ? COLOR.green : score >= threshold - 12 ? COLOR.amber : COLOR.red;
}

export const STATIONS: { key: FactoryStation; label: string; color: string }[] = [
  { key: 'incoming', label: 'Incoming', color: COLOR.muted },
  { key: 'analysis', label: 'Analysis', color: COLOR.sky },
  { key: 'scoring', label: 'AI Scoring', color: COLOR.violet },
  { key: 'router', label: 'Router', color: '#CBD5E1' },
  { key: 'good', label: 'Good Jobs', color: COLOR.green },
  { key: 'rejected', label: 'Rejected', color: COLOR.red },
  { key: 'applications', label: 'Applications', color: COLOR.skyLight },
  { key: 'incinerator', label: 'Incinerator', color: '#FB923C' },
];

export type FeedTone = 'grey' | 'violet' | 'green' | 'red' | 'cyan' | 'amber';

export const TONE_COLOR: Record<FeedTone, string> = {
  grey: COLOR.muted,
  violet: COLOR.violet,
  green: COLOR.green,
  red: COLOR.red,
  cyan: COLOR.sky,
  amber: COLOR.amber,
};

export interface FeedEntry {
  key: string;
  at: string;
  text: string;
  tone: FeedTone;
}

/** Feed lines for one event; the chatty intermediate steps stay on the floor only. */
export function feedEntries(
  event: FactoryEvent,
  describe: (event: FactoryEvent) => { title: string; company: string } | null,
): FeedEntry[] {
  const who = describe(event);
  const title = who?.title ?? 'a posting';
  const company = who?.company ?? 'the company';
  const line = (suffix: string, text: string, tone: FeedTone): FeedEntry => ({
    key: `${event.id}:${suffix}`,
    at: event.createdAt,
    text,
    tone,
  });
  switch (event.type) {
    case 'CARD_FOUND':
      return [line('found', `Job discovered — ${event.payload.title}`, 'grey')];
    case 'FILTERED_OUT':
      return [line('filtered', `Filtered out — ${title}`, 'grey')];
    case 'SCORED':
      return [
        line(
          'routed',
          event.payload.status === 'PASSED'
            ? `Routed to Good Jobs — ${title}`
            : `Moved to Rejected — ${title}`,
          event.payload.status === 'PASSED' ? 'green' : 'red',
        ),
        line('scored', `Analysis completed — ${event.payload.score}% match`, 'violet'),
      ];
    case 'PREFILTERED':
      return [line('prefiltered', `Prefiltered to Rejected — ${title}`, 'red')];
    case 'SCORING_FAILED':
      return [line('failed', `Scoring failed, back in queue — ${title}`, 'amber')];
    case 'APPLIED':
      return [line('applied', `Marked as applied — ${company}`, 'cyan')];
    case 'RESCUED':
      return [line('rescued', `Rescued and applied — ${company}`, 'cyan')];
    case 'DISMISSED':
      return [line('dismissed', `Discarded — ${title}`, 'red')];
    case 'RESTORED':
      return [line('restored', `Back in Good Jobs — ${title}`, 'green')];
    case 'BURNED':
      return [line('burned', `Burned — ${title}`, 'amber')];
    default:
      return [];
  }
}

export function clockTime(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function dayAndTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (date.toDateString() === now.toDateString()) return clockTime(iso);
  return `${date.toLocaleDateString('en-US', { weekday: 'short' })} ${clockTime(iso)}`;
}

export function ago(iso: string | null, now: number): string {
  if (iso === null) return 'Not stated';
  const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
}
