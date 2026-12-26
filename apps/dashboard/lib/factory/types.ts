import type {
  CvRole,
  Decision,
  JobStatus,
  PipelineEventType,
  RejectionCategory,
  ScoringHoldReason,
  Seniority,
  SourceName,
  WorkMode,
} from '@jobs-finder/database';
import type { RunProgress } from '@/lib/runs/types';

/** Where a package rests in the factory. DISMISSED jobs leave the floor, so they have none. */
export type FactoryArea = 'queued' | 'good' | 'rejected' | 'applications';

export function factoryAreaOf(status: JobStatus): FactoryArea | null {
  switch (status) {
    case 'DISCOVERED':
    case 'SCORING_PENDING':
      return 'queued';
    case 'PASSED':
      return 'good';
    case 'REJECTED':
      return 'rejected';
    case 'APPLIED':
      return 'applications';
    case 'DISMISSED':
      return null;
  }
}

export interface FactoryScore {
  score: number;
  decision: Decision;
  reason: string;
  summary: string | null;
  reasonCategory: RejectionCategory | null;
  breakdownSkills: number | null;
  breakdownExperience: number | null;
  breakdownRemote: number | null;
  breakdownSalary: number | null;
  matchingSkills: string[];
  missingSkills: string[];
  provider: string;
  model: string;
  cvRole: CvRole | null;
  cvReason: string | null;
  /** ISO timestamp. */
  scoredAt: string;
}

/** Dates are ISO strings so snapshot rows and streamed events share one wire format. */
export interface FactoryJob {
  id: string;
  /** Same key the pipeline events carry, so live events find their package. */
  postingKey: string;
  title: string;
  company: string;
  location: string | null;
  workMode: WorkMode | null;
  seniority: Seniority | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  source: SourceName | null;
  url: string | null;
  discoveredAt: string;
  postedAt: string | null;
  appliedAt: string | null;
  closedAt: string | null;
  status: JobStatus;
  area: FactoryArea | null;
  cvRole: CvRole | null;
  score: FactoryScore | null;
}

/** Payload shapes by event type, as written by the harness and the dashboard actions. */
export interface FactoryEventPayloads {
  CARD_FOUND: { title: string; company: string; location: string | null; source: SourceName };
  DETAIL_FETCHING: null;
  DETAIL_FETCHED: null;
  /** `reason: 'failed'` when the detail worker gave up after its retries. */
  FILTERED_OUT: { reason: string };
  PERSISTED: { isNew: boolean; potentialDuplicate: boolean };
  /** `slot` is the scoring machine, 0..concurrency-1; older events carry none. */
  SCORING_STARTED: { slot?: number } | null;
  SCORED: { score: number; decision: Decision; status: 'PASSED' | 'REJECTED'; slot?: number };
  PREFILTERED: { reason: string; reasonCategory: RejectionCategory | null };
  SCORING_FAILED: { reason: string; slot?: number };
  APPLIED: { from: JobStatus };
  DISMISSED: { from: JobStatus };
  RESCUED: { from: JobStatus };
  /** The job was soft-deleted; `from` is the REJECTED or DISMISSED status it was burned from. */
  BURNED: { from: JobStatus };
  RESTORED: { from: JobStatus };
}

export type FactoryEvent = {
  [T in PipelineEventType]: {
    id: string;
    /** ISO timestamp. */
    createdAt: string;
    runId: string | null;
    jobId: string | null;
    userId: string | null;
    postingKey: string;
    type: T;
    payload: FactoryEventPayloads[T];
  };
}[PipelineEventType];

export interface FactoryCounters {
  discoveredToday: number;
  analyzedToday: number;
  /** Totals of each area, which can exceed the rows the snapshot ships. */
  good: number;
  rejected: number;
  applied: number;
  applicationsToday: number;
  backlog: number;
  /** Queue cards waiting for or in their detail fetch. */
  cardsPending: number;
  /** Cards the detail worker gave up on. */
  cardsFailed: number;
  /** Null when nothing was scored today. */
  avgScoreToday: number | null;
}

/** A queued card not yet hydrated into a Job. */
export interface FactoryQueueCard {
  postingKey: string;
  source: SourceName;
  title: string;
  company: string;
  location: string | null;
}

export const PROFILE_STATE = {
  ACTIVE: 'active',
  INACTIVE: 'inactive',
  MISSING: 'missing',
} as const;

export type ProfileState = (typeof PROFILE_STATE)[keyof typeof PROFILE_STATE];

export interface ScoringHold {
  until: string;
  reason: ScoringHoldReason;
}

export interface FactorySettings {
  /** The user's own switch. */
  scoringPaused: boolean;
  /** The administrator's global emergency pause; the user cannot change it. */
  scoringPausedByAdmin: boolean;
  searchPaused: boolean;
  scoringHold: ScoringHold | null;
  nextSearchAt: string | null;
  /** Parallel scoring calls, 1..8; one AI Scoring machine each. */
  scoringConcurrency: number;
  /** Scoring only serves users with an active profile; without one every queued job waits. */
  profile: ProfileState;
}

export const SCORING_CONCURRENCY_MAX = 8;

export interface FactorySnapshot {
  /** ISO timestamp; "today" in the counters starts at the server's local midnight. */
  generatedAt: string;
  jobs: Record<FactoryArea, FactoryJob[]>;
  discarded: FactoryJob[];
  counters: FactoryCounters;
  activeRun: RunProgress | null;
  settings: FactorySettings;
  /** Oldest first, capped; `counters.cardsPending` has the total. */
  queueCards: FactoryQueueCard[];
  /** Newest first. */
  recentEvents: FactoryEvent[];
}

export const FACTORY_STREAM_PATH = '/api/factory/stream';
/** SSE event names the stream emits. `resync` means the gap was too large to replay. */
export const FACTORY_SSE_EVENT = 'pipeline';
export const FACTORY_SSE_RESYNC = 'resync';
