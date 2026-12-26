import type { JobStatus, SourceName } from '@jobs-finder/database';
import {
  type FactoryCounters,
  type FactoryEvent,
  type FactoryJob,
  type FactorySnapshot,
  factoryAreaOf,
} from '@/lib/factory/types';
import { type FeedEntry, feedEntries, type LiveStage } from './present';

/** What CARD_FOUND tells us about a posting before it has a Job row. */
export interface CardInfo {
  title: string;
  company: string;
  location: string | null;
  source: SourceName;
}

export interface FactoryState {
  jobs: Record<string, FactoryJob>;
  cards: Record<string, CardInfo>;
  stages: Record<string, LiveStage>;
  counters: FactoryCounters;
  feed: FeedEntry[];
  avgSum: number;
  avgN: number;
}

export type FactoryAction =
  | { type: 'load'; snapshot: FactorySnapshot }
  | { type: 'event'; event: FactoryEvent }
  | { type: 'jobs'; jobs: FactoryJob[]; keepStatusOf: ReadonlySet<string> }
  | { type: 'status'; jobId: string; status: JobStatus; at: string }
  | { type: 'burned'; jobIds: string[] }
  | { type: 'restore'; job: FactoryJob };

const FEED_SIZE = 6;

export function initialState(snapshot: FactorySnapshot): FactoryState {
  const jobs: Record<string, FactoryJob> = {};
  for (const list of [...Object.values(snapshot.jobs), snapshot.discarded])
    for (const job of list) jobs[job.id] = job;
  const cards: Record<string, CardInfo> = {};
  const stages: Record<string, LiveStage> = {};
  for (const card of snapshot.queueCards) {
    cards[card.postingKey] = {
      title: card.title,
      company: card.company,
      location: card.location,
      source: card.source,
    };
    stages[card.postingKey] = 'incoming';
  }
  const state: FactoryState = {
    jobs,
    cards,
    stages,
    counters: snapshot.counters,
    feed: [],
    avgSum: (snapshot.counters.avgScoreToday ?? 0) * snapshot.counters.analyzedToday,
    avgN: snapshot.counters.avgScoreToday === null ? 0 : snapshot.counters.analyzedToday,
  };
  const feed: FeedEntry[] = [];
  for (const event of snapshot.recentEvents) {
    feed.push(...feedEntries(event, (e) => describeEvent(state, e)));
    if (feed.length >= FEED_SIZE) break;
  }
  state.feed = feed.slice(0, FEED_SIZE);
  return state;
}

export function describeEvent(
  state: FactoryState,
  e: FactoryEvent,
): { title: string; company: string } | null {
  const job = e.jobId ? state.jobs[e.jobId] : undefined;
  if (job) return job;
  return state.cards[e.postingKey] ?? null;
}

function withStatus(job: FactoryJob, status: JobStatus, at: string): FactoryJob {
  return {
    ...job,
    status,
    area: factoryAreaOf(status),
    appliedAt: status === 'APPLIED' ? at : job.appliedAt,
  };
}

const isToday = (iso: string) => new Date(iso).toDateString() === new Date().toDateString();

/** Counter deltas for one status change, applied both ways so a revert undoes it exactly. */
function shift(
  c: FactoryCounters,
  from: JobStatus | null,
  to: JobStatus,
  at: string,
): FactoryCounters {
  const next = { ...c };
  const bump = (status: JobStatus | null, by: number) => {
    if (status === 'PASSED') next.good = Math.max(0, next.good + by);
    if (status === 'REJECTED') next.rejected = Math.max(0, next.rejected + by);
    if (status === 'APPLIED') {
      next.applied = Math.max(0, next.applied + by);
      if (isToday(at)) next.applicationsToday = Math.max(0, next.applicationsToday + by);
    }
    if (status === 'DISCOVERED' || status === 'SCORING_PENDING')
      next.backlog = Math.max(0, next.backlog + by);
  };
  bump(from, -1);
  bump(to, 1);
  return next;
}

function omit<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const { [key]: _, ...rest } = record;
  return rest;
}

function moveJob(
  state: FactoryState,
  jobId: string | null,
  to: JobStatus,
  at: string,
  fallbackFrom: JobStatus | null,
): FactoryState {
  const job = jobId ? state.jobs[jobId] : undefined;
  const from = job?.status ?? fallbackFrom;
  if (from === to) return state;
  return {
    ...state,
    counters: shift(state.counters, from, to, at),
    jobs: job && jobId ? { ...state.jobs, [jobId]: withStatus(job, to, at) } : state.jobs,
  };
}

/** Drops soft-deleted jobs from the floor; ones already gone (burned locally first) are ignored. */
function burn(state: FactoryState, jobIds: readonly string[]): FactoryState {
  let counters = state.counters;
  const jobs = { ...state.jobs };
  let changed = false;
  for (const id of jobIds) {
    const job = jobs[id];
    if (!job) continue;
    changed = true;
    if (job.status === 'REJECTED')
      counters = { ...counters, rejected: Math.max(0, counters.rejected - 1) };
    delete jobs[id];
  }
  return changed ? { ...state, jobs, counters } : state;
}

function onEvent(state: FactoryState, e: FactoryEvent): FactoryState {
  const key = e.postingKey;
  let s = state;
  switch (e.type) {
    case 'CARD_FOUND':
      s = {
        ...s,
        counters:
          key in s.cards
            ? s.counters
            : { ...s.counters, cardsPending: s.counters.cardsPending + 1 },
        cards: {
          ...s.cards,
          [key]: {
            title: e.payload.title,
            company: e.payload.company,
            location: e.payload.location,
            source: e.payload.source,
          },
        },
        stages: { ...s.stages, [key]: 'incoming' },
      };
      break;
    case 'DETAIL_FETCHING':
      s = { ...s, stages: { ...s.stages, [key]: 'analyzing' } };
      break;
    case 'DETAIL_FETCHED':
      s = { ...s, stages: { ...s.stages, [key]: 'waiting' } };
      break;
    case 'FILTERED_OUT':
      if (e.jobId) {
        s = burn({ ...s, stages: omit(s.stages, key) }, [e.jobId]);
        s = { ...s, counters: { ...s.counters, backlog: Math.max(0, s.counters.backlog - 1) } };
        break;
      }
      s = {
        ...s,
        stages: omit(s.stages, key),
        counters: {
          ...s.counters,
          cardsPending: Math.max(0, s.counters.cardsPending - 1),
          cardsFailed: s.counters.cardsFailed + (e.payload.reason === 'failed' ? 1 : 0),
        },
      };
      break;
    case 'PERSISTED':
      s = {
        ...s,
        stages: { ...s.stages, [key]: 'queued' },
        counters: { ...s.counters, cardsPending: Math.max(0, s.counters.cardsPending - 1) },
      };
      if (e.payload.isNew)
        s = {
          ...s,
          counters: {
            ...s.counters,
            discoveredToday: s.counters.discoveredToday + 1,
            backlog: s.counters.backlog + 1,
          },
        };
      break;
    case 'SCORING_STARTED':
      s = { ...s, stages: { ...s.stages, [key]: 'scoring' } };
      break;
    case 'SCORED': {
      s = moveJob(
        { ...s, stages: omit(s.stages, key) },
        e.jobId,
        e.payload.status,
        e.createdAt,
        'DISCOVERED',
      );
      if (e.jobId && s.jobs[e.jobId]) {
        const job = s.jobs[e.jobId] as FactoryJob;
        const score = job.score
          ? { ...job.score, score: e.payload.score, decision: e.payload.decision }
          : null;
        s = { ...s, jobs: { ...s.jobs, [e.jobId]: { ...job, score } } };
      }
      const avgSum = s.avgSum + e.payload.score;
      const avgN = s.avgN + 1;
      s = {
        ...s,
        avgSum,
        avgN,
        counters: {
          ...s.counters,
          analyzedToday: s.counters.analyzedToday + 1,
          avgScoreToday: Math.round(avgSum / avgN),
        },
      };
      break;
    }
    case 'PREFILTERED':
      s = moveJob(
        { ...s, stages: omit(s.stages, key) },
        e.jobId,
        'REJECTED',
        e.createdAt,
        'DISCOVERED',
      );
      s = { ...s, counters: { ...s.counters, analyzedToday: s.counters.analyzedToday + 1 } };
      break;
    case 'SCORING_FAILED':
      s = moveJob(
        { ...s, stages: { ...s.stages, [key]: 'queued' } },
        e.jobId,
        'SCORING_PENDING',
        e.createdAt,
        'DISCOVERED',
      );
      break;
    case 'APPLIED':
    case 'RESCUED':
      s = moveJob(s, e.jobId, 'APPLIED', e.createdAt, e.payload.from);
      break;
    case 'DISMISSED':
      s = moveJob(s, e.jobId, 'DISMISSED', e.createdAt, e.payload.from);
      break;
    case 'RESTORED':
      s = moveJob(s, e.jobId, 'PASSED', e.createdAt, e.payload.from);
      break;
    case 'BURNED':
      if (e.jobId) s = burn(s, [e.jobId]);
      break;
  }
  const described = e.type === 'BURNED' || e.type === 'FILTERED_OUT' ? state : s;
  const lines = feedEntries(e, (ev) => describeEvent(described, ev)).filter(
    (l) => !s.feed.some((f) => f.key === l.key),
  );
  if (lines.length > 0) s = { ...s, feed: [...lines, ...s.feed].slice(0, FEED_SIZE) };
  return s;
}

export function factoryReducer(state: FactoryState, action: FactoryAction): FactoryState {
  switch (action.type) {
    case 'load':
      return initialState(action.snapshot);
    case 'event':
      return onEvent(state, action.event);
    case 'jobs': {
      const jobs = { ...state.jobs };
      let cards = state.cards;
      for (const fresh of action.jobs) {
        const current = jobs[fresh.id];
        jobs[fresh.id] =
          current && action.keepStatusOf.has(fresh.id)
            ? { ...fresh, status: current.status, area: current.area, appliedAt: current.appliedAt }
            : fresh;
        cards = omit(cards, fresh.postingKey);
      }
      return { ...state, jobs, cards };
    }
    case 'status':
      return moveJob(state, action.jobId, action.status, action.at, null);
    case 'burned':
      return burn(state, action.jobIds);
    case 'restore': {
      const current = state.jobs[action.job.id];
      const from = current?.status ?? null;
      const counters =
        from === action.job.status
          ? state.counters
          : shift(
              state.counters,
              from,
              action.job.status,
              current?.appliedAt ?? new Date().toISOString(),
            );
      return { ...state, counters, jobs: { ...state.jobs, [action.job.id]: action.job } };
    }
  }
}
