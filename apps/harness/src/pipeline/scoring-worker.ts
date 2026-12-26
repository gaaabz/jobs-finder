import {
  prisma,
  type ScoringHoldReason,
  SYSTEM_SETTINGS_ID,
  withSkills,
} from '@jobs-finder/database';
import type { DesktopAiChoice, DesktopProviderDefinition } from '@jobs-finder/database/desktop-ai';
import { resolveDesktopProviderDefinition } from '@jobs-finder/database/desktop-ai';
import { type Logger, logger } from '../lib/logger';
import {
  createDesktopScorer,
  DEFAULT_DESKTOP_SCORING_PROVIDER,
  type DesktopScoringProvider,
  isDesktopScoringProvider,
} from '../scoring/desktop-provider';
import { type DesktopSettingsResult, readDesktopSettings } from '../scoring/desktop-settings';
import type { JobScorer, ScorableJob, ScoreResult, ScoringProfile } from '../scoring/types';
import { type PipelineEventInput, PipelineEvents, postingKeysFor } from './events';
import { isExcludedCompany } from './excluded-company';
import {
  applyPrefilter,
  FALLBACK_MINIMUM_SCORE,
  FALLBACK_PREFILTER_ENABLED,
  persistPrefilterRejections,
  persistScoreResult,
  SCORABLE_STATUSES,
  scoreOneJob,
  type UserPrefilterRejection,
} from './score';

export const SCORING_LEASE_MS = 15 * 60_000;
export const QUOTA_COOLDOWN_MS = 15 * 60_000;
export const FAILED_JOB_RETRY_MS = 5 * 60_000;
const FAILURE_STREAK_LIMIT = 3;
const FAILURE_COOLDOWN_MS = 5 * 60_000;
const SCORING_POLL_MS = 5_000;
const MAX_SCORING_CONCURRENCY = 8;

export function clampConcurrency(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MAX_SCORING_CONCURRENCY, Math.max(1, Math.trunc(value)));
}

type WorkerOptions = Pick<DesktopAiChoice, 'model' | 'effort'>;

export interface SystemScoringSettings {
  options?: WorkerOptions;
  paused: boolean;
  concurrency: number;
  provider: DesktopScoringProvider;
  providerConfig?: DesktopProviderDefinition;
}

export interface SystemScoringRow {
  scoringPaused: boolean;
  scoringConcurrency: number;
}

export interface ResolveSystemScoringInput {
  row: SystemScoringRow | null;
  readDesktop(): Promise<DesktopSettingsResult>;
  onInvalid?(reason: string): void;
}

const DEFAULT_SCORING_CONCURRENCY = 3;

export async function resolveSystemScoring(
  input: ResolveSystemScoringInput,
): Promise<SystemScoringSettings> {
  const paused = input.row?.scoringPaused ?? false;
  const concurrency = input.row?.scoringConcurrency ?? DEFAULT_SCORING_CONCURRENCY;
  const desktop = await input.readDesktop();
  if (!desktop.ok) {
    input.onInvalid?.(desktop.reason);
    return { paused: true, concurrency, provider: DEFAULT_DESKTOP_SCORING_PROVIDER };
  }
  const { provider, model, effort } = desktop;
  const definition = resolveDesktopProviderDefinition(provider, desktop.providers ?? []);
  if (!definition) {
    input.onInvalid?.('unknown desktop scoring provider');
    return { paused: true, concurrency, provider: DEFAULT_DESKTOP_SCORING_PROVIDER };
  }
  const result: SystemScoringSettings = {
    paused,
    concurrency,
    provider,
    ...(definition.builtin ? {} : { providerConfig: definition }),
  };
  if (model) {
    result.options = effort ? { model, effort } : { model };
  }
  return result;
}

export function createWorkerScorer(
  provider: DesktopScoringProvider,
  options?: WorkerOptions,
  providerConfig?: DesktopProviderDefinition,
): JobScorer {
  if (!isDesktopScoringProvider(provider)) {
    throw new Error(`unknown scoring provider: ${provider}`);
  }
  return createDesktopScorer(provider, options, providerConfig);
}

export interface UserScoringSettings {
  minimumScore: number;
  prefilterEnabled: boolean;
}

export type ScoringSettings = SystemScoringSettings & UserScoringSettings;

export interface ClaimedJob extends ScorableJob {
  userJobId: string;
  userId: string;
}

export function roundRobinOrder(userIds: string[], lastUserId: string | null): string[] {
  const sorted = [...userIds].sort();
  const start = lastUserId === null ? 0 : sorted.findIndex((id) => id > lastUserId);
  if (start <= 0) return sorted;
  return [...sorted.slice(start), ...sorted.slice(0, start)];
}

export interface ScoringHold {
  until: Date;
  reason: ScoringHoldReason;
}

export interface ScoringStore {
  readSystemSettings(): Promise<SystemScoringSettings>;
  saveHold(hold: ScoringHold | null): Promise<void>;
  readUserSettings(userId: string): Promise<UserScoringSettings>;
  loadProfile(userId: string): Promise<ScoringProfile | null>;
  claim(leaseMs: number): Promise<ClaimedJob | null>;
  release(userJobId: string, retryAt: Date | null): Promise<void>;
  persistScore(
    result: ScoreResult,
    profileId: string,
    scorer: JobScorer,
    minimumScore: number,
    userJobId: string,
  ): Promise<boolean>;
  persistPrefilter(rejection: UserPrefilterRejection, profileId: string): Promise<void>;
  discard(userJobId: string): Promise<void>;
  postingKey(jobId: string): Promise<string>;
  countWaitingForProfile?(): Promise<number>;
}

export interface ScoringWorkerDeps {
  store: ScoringStore;
  createScorer(
    provider: DesktopScoringProvider,
    options?: WorkerOptions,
    providerConfig?: DesktopProviderDefinition,
  ): JobScorer;
  events: PipelineEvents;
  now?: () => Date;
  log?: Logger;
  pollMs?: number;
}

function scorerKey({ provider, options, providerConfig }: SystemScoringSettings): string {
  return JSON.stringify([
    provider,
    options?.model,
    options?.effort,
    providerConfig
      ? {
          id: providerConfig.id,
          driver: providerConfig.driver,
          command: providerConfig.command,
          args: providerConfig.args,
        }
      : null,
  ]);
}

export class ScoringWorker {
  private readonly inFlight = new Map<number, Promise<void>>();
  private readonly busy = new Set<string>();
  private claiming = 0;
  private paused = false;
  private cooldownUntil = 0;
  private heldScorer = '';
  private failureStreak = 0;
  private scorer: { key: string; instance: JobScorer } | null = null;
  private wake: (() => void) | null = null;
  private readonly noProfileLogged = new Set<string>();
  private profileWaitLogged = false;
  private readonly log: Logger;

  constructor(private readonly deps: ScoringWorkerDeps) {
    this.log = deps.log ?? logger.child({ worker: 'scoring' });
  }

  private now(): number {
    return (this.deps.now?.() ?? new Date()).getTime();
  }

  isBusy(userJobId: string): boolean {
    return this.busy.has(userJobId);
  }

  isClaiming(): boolean {
    return this.claiming > 0;
  }

  isAccepting(): boolean {
    return !this.paused && this.now() >= this.cooldownUntil;
  }

  isWorking(): boolean {
    return this.inFlight.size > 0 || this.claiming > 0;
  }

  get busySlots(): number[] {
    return [...this.inFlight.keys()];
  }

  async tick(signal?: AbortSignal): Promise<number> {
    const profiles = new Map<string, ScoringProfile | null>();
    const userSettings = new Map<string, UserScoringSettings>();
    let started = 0;

    for (;;) {
      if (signal?.aborted) break;

      const system = await this.deps.store.readSystemSettings();
      this.paused = system.paused;
      if (this.now() < this.cooldownUntil) {
        if (scorerKey(system) === this.heldScorer) break;
        await this.endHold();
      }
      if (system.paused) break;
      const slot = this.freeSlot(clampConcurrency(system.concurrency));
      if (slot === null) break;

      let scorer: JobScorer;
      try {
        scorer = this.resolveScorer(system);
      } catch (error) {
        this.log.error('could not construct the scorer; scoring waits', {
          provider: system.provider,
          error,
        });
        await this.hold(FAILURE_COOLDOWN_MS, 'FAILURE', scorerKey(system));
        break;
      }

      this.claiming += 1;
      let job: ClaimedJob | null;
      try {
        job = await this.deps.store.claim(SCORING_LEASE_MS);
        if (job) this.busy.add(job.userJobId);
      } finally {
        this.claiming -= 1;
      }
      if (!job) {
        await this.reportWaitingForProfile();
        break;
      }
      this.profileWaitLogged = false;
      let handedOver = false;
      try {
        if (!profiles.has(job.userId)) {
          profiles.set(job.userId, await this.deps.store.loadProfile(job.userId));
        }
        const profile = profiles.get(job.userId);
        if (!profile) {
          if (!this.noProfileLogged.has(job.userId)) {
            this.log.warn('user has no active CandidateProfile; their scoring waits', {
              userId: job.userId,
            });
            this.noProfileLogged.add(job.userId);
          }
          await this.deps.store.release(job.userJobId, new Date(this.now() + FAILED_JOB_RETRY_MS));
          continue;
        }
        this.noProfileLogged.delete(job.userId);

        let user = userSettings.get(job.userId);
        if (!user) {
          user = await this.deps.store.readUserSettings(job.userId);
          userSettings.set(job.userId, user);
        }
        const settings: ScoringSettings = { ...system, ...user };

        if (isExcludedCompany(job, profile.excludedCompanies)) {
          await this.discard(job);
          continue;
        }

        if (settings.prefilterEnabled) {
          const { rejected } = applyPrefilter([job], profile);
          const rejection = rejected[0];
          if (rejection) {
            await this.prefilter(
              { ...rejection, userJobId: job.userJobId },
              profile.id,
              job.userId,
            );
            continue;
          }
        }

        const call = this.score(job, slot, { scorer, profile, settings, signal }).finally(() => {
          this.busy.delete(job.userJobId);
          this.inFlight.delete(slot);
          this.wake?.();
        });
        this.inFlight.set(slot, call);
        handedOver = true;
        started += 1;
      } finally {
        if (!handedOver) this.busy.delete(job.userJobId);
      }
    }
    return started;
  }

  async drain(): Promise<void> {
    await Promise.all([...this.inFlight.values()]);
  }

  async run(signal: AbortSignal): Promise<void> {
    const pollMs = this.deps.pollMs ?? SCORING_POLL_MS;
    await this.endHold();
    while (!signal.aborted) {
      try {
        await this.tick(signal);
      } catch (error) {
        this.log.error('scoring cycle failed, continuing', { error });
      }
      await this.sleep(pollMs, signal);
    }
    await this.drain();
  }

  private sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        this.wake = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener('abort', done, { once: true });
      this.wake = done;
    });
  }

  private async reportWaitingForProfile(): Promise<void> {
    const count = this.deps.store.countWaitingForProfile;
    if (!count || this.profileWaitLogged) return;
    let waiting: number;
    try {
      waiting = await count.call(this.deps.store);
    } catch (error) {
      this.log.error('could not count the jobs waiting for a profile', { error });
      return;
    }
    if (waiting === 0) return;
    this.profileWaitLogged = true;
    this.log.warn('jobs wait for scoring because there is no active CandidateProfile', {
      waiting,
    });
  }

  private freeSlot(concurrency: number): number | null {
    if (this.inFlight.size >= concurrency) return null;
    for (let slot = 0; slot < concurrency; slot++) {
      if (!this.inFlight.has(slot)) return slot;
    }
    return null;
  }

  private resolveScorer(system: SystemScoringSettings): JobScorer {
    const { provider, options, providerConfig } = system;
    const key = scorerKey(system);
    if (this.scorer?.key !== key) {
      this.scorer = { key, instance: this.deps.createScorer(provider, options, providerConfig) };
      this.log.info('scorer resolved', { provider });
    }
    return this.scorer.instance;
  }

  private async discard(job: ClaimedJob): Promise<void> {
    try {
      await this.deps.store.discard(job.userJobId);
    } catch (error) {
      this.log.error('failed to discard a job of an excluded company', { jobId: job.id, error });
      await this.deps.store.release(job.userJobId, new Date(this.now() + FAILED_JOB_RETRY_MS));
      return;
    }
    await this.deps.events.emit({
      type: 'FILTERED_OUT',
      postingKey: await this.deps.store.postingKey(job.id),
      userId: job.userId,
      jobId: job.id,
      payload: { reason: 'excludedCompany' },
    });
  }

  private async prefilter(
    rejection: UserPrefilterRejection,
    profileId: string,
    userId: string,
  ): Promise<void> {
    try {
      await this.deps.store.persistPrefilter(rejection, profileId);
    } catch (error) {
      this.log.error('failed to persist a prefilter rejection', { jobId: rejection.jobId, error });
      await this.deps.store.release(
        rejection.userJobId,
        new Date(this.now() + FAILED_JOB_RETRY_MS),
      );
      return;
    }
    const event: PipelineEventInput = {
      type: 'PREFILTERED',
      postingKey: await this.deps.store.postingKey(rejection.jobId),
      userId,
      jobId: rejection.jobId,
      payload: { reason: rejection.reason, reasonCategory: rejection.reasonCategory },
    };
    await this.deps.events.emit(event);
  }

  private async score(
    job: ClaimedJob,
    slot: number,
    context: {
      scorer: JobScorer;
      profile: ScoringProfile;
      settings: ScoringSettings;
      signal?: AbortSignal;
    },
  ): Promise<void> {
    const { scorer, profile, settings, signal } = context;
    const key = scorerKey(settings);
    try {
      const outcome = await scoreOneJob(job, {
        scorer,
        profile,
        persist: (result) =>
          this.deps.store.persistScore(
            result,
            profile.id,
            scorer,
            settings.minimumScore,
            job.userJobId,
          ),
        events: this.deps.events,
        postingKey: await this.deps.store.postingKey(job.id),
        userId: job.userId,
        slot,
        log: this.log,
        signal,
      });

      switch (outcome.status) {
        case 'scored':
          this.failureStreak = 0;
          if (outcome.quotaExhausted) await this.hold(QUOTA_COOLDOWN_MS, 'QUOTA', key);
          return;
        case 'quota_exhausted':
          await this.deps.store.release(job.userJobId, null);
          await this.hold(QUOTA_COOLDOWN_MS, 'QUOTA', key);
          return;
        case 'aborted':
          await this.deps.store.release(job.userJobId, null);
          return;
        case 'failed':
          await this.deps.store.release(job.userJobId, new Date(this.now() + FAILED_JOB_RETRY_MS));
          await this.recordFailure(job.id, outcome.error, key);
          return;
      }
    } catch (error) {
      this.log.error('scoring call crashed', { jobId: job.id, error });
      await this.deps.store
        .release(job.userJobId, signal?.aborted ? null : new Date(this.now() + FAILED_JOB_RETRY_MS))
        .catch((releaseError) =>
          this.log.error('could not release a scoring lease', { jobId: job.id, releaseError }),
        );
    }
  }

  private async hold(ms: number, reason: ScoringHoldReason, scorer: string): Promise<void> {
    const until = this.now() + ms;
    if (until <= this.cooldownUntil) return;
    this.cooldownUntil = until;
    this.heldScorer = scorer;
    this.log.warn('scoring is on hold; no new scoring calls until it ends', {
      reason,
      until: new Date(until).toISOString(),
    });
    await this.saveHold({ until: new Date(until), reason });
  }

  private async endHold(): Promise<void> {
    this.cooldownUntil = 0;
    this.failureStreak = 0;
    await this.saveHold(null);
  }

  private async saveHold(hold: ScoringHold | null): Promise<void> {
    try {
      await this.deps.store.saveHold(hold);
    } catch (error) {
      this.log.error('could not save the scoring hold', { error });
    }
  }

  private async recordFailure(jobId: string, error: unknown, scorer: string): Promise<void> {
    this.failureStreak += 1;
    this.log.warn('scoring call failed; the job is retried later', { jobId, error });
    if (this.failureStreak >= FAILURE_STREAK_LIMIT) {
      this.failureStreak = 0;
      await this.hold(FAILURE_COOLDOWN_MS, 'FAILURE', scorer);
    }
  }
}

const SCORABLE_JOB_SELECT = {
  id: true,
  title: true,
  company: true,
  location: true,
  description: true,
  workMode: true,
  seniority: true,
  employmentType: true,
  salaryMin: true,
  salaryMax: true,
  salaryCurrency: true,
} as const;

const CLAIM_CANDIDATES = 5;

export function claimableUserJob(now: Date) {
  return {
    deletedAt: null,
    status: { in: SCORABLE_STATUSES },
    job: { closedAt: null },
    user: {
      candidateProfiles: { some: { isActive: true } },
      settings: { isNot: { scoringPaused: true } },
    },
    OR: [{ scoringLeaseUntil: null }, { scoringLeaseUntil: { lt: now } }],
  };
}

function createPrismaScoringStore(): ScoringStore {
  let lastUserId: string | null = null;
  let lastInvalid: string | null = null;

  return {
    async readSystemSettings() {
      const settings = await prisma.systemSettings.findUnique({
        where: { id: SYSTEM_SETTINGS_ID },
      });
      let invalid = false;
      const system = await resolveSystemScoring({
        row: settings,
        readDesktop: () => readDesktopSettings(),
        onInvalid: (reason) => {
          invalid = true;
          if (reason === lastInvalid) return;
          lastInvalid = reason;
          logger.error('desktop scoring settings are invalid; scoring is paused', { reason });
        },
      });
      if (!invalid) lastInvalid = null;
      return system;
    },

    async saveHold(hold) {
      const data = {
        scoringHoldUntil: hold?.until ?? null,
        scoringHoldReason: hold?.reason ?? null,
      };
      await prisma.systemSettings.upsert({
        where: { id: SYSTEM_SETTINGS_ID },
        create: { id: SYSTEM_SETTINGS_ID, ...data },
        update: data,
      });
    },

    async readUserSettings(userId) {
      const settings = await prisma.userSettings.findUnique({ where: { userId } });
      return {
        minimumScore: settings?.minimumScore ?? FALLBACK_MINIMUM_SCORE,
        prefilterEnabled: settings?.prefilterEnabled ?? FALLBACK_PREFILTER_ENABLED,
      };
    },

    async loadProfile(userId) {
      const profile = await prisma.candidateProfile.findFirst({
        where: { userId, isActive: true },
        include: {
          user: {
            select: {
              roleCvs: {
                orderBy: { rank: 'asc' },
                select: { role: true, text: true, blocks: true },
              },
              savedSkills: { where: { status: 'IN_CV' }, orderBy: { createdAt: 'asc' } },
              settings: { select: { scoringCvRole: true } },
            },
          },
        },
      });
      if (!profile) return null;
      const { user, ...columns } = profile;
      return {
        ...columns,
        roleCvs: (user?.roleCvs ?? []).map((cv) => {
          const { role, text } = withSkills(cv, user?.savedSkills ?? []);
          return { role, text };
        }),
        scoringCvRole: user?.settings?.scoringCvRole ?? null,
      };
    },

    async claim(leaseMs) {
      const now = new Date();
      const waiting = await prisma.userJob.findMany({
        where: claimableUserJob(now),
        distinct: ['userId'],
        select: { userId: true },
      });

      for (const userId of roundRobinOrder(
        waiting.map((entry) => entry.userId),
        lastUserId,
      )) {
        const candidates = await prisma.userJob.findMany({
          where: { userId, ...claimableUserJob(now) },
          orderBy: { createdAt: 'asc' },
          take: CLAIM_CANDIDATES,
          select: { id: true, cvRole: true, job: { select: SCORABLE_JOB_SELECT } },
        });
        for (const candidate of candidates) {
          const claimed = await prisma.userJob.updateMany({
            where: { id: candidate.id, ...claimableUserJob(now) },
            data: { scoringLeaseUntil: new Date(now.getTime() + leaseMs) },
          });
          if (claimed.count === 1) {
            lastUserId = userId;
            return {
              ...candidate.job,
              cvRole: candidate.cvRole,
              userJobId: candidate.id,
              userId,
            };
          }
        }
      }
      return null;
    },

    countWaitingForProfile() {
      const eligible = claimableUserJob(new Date());
      return prisma.userJob.count({
        where: {
          ...eligible,
          user: { ...eligible.user, candidateProfiles: { none: { isActive: true } } },
        },
      });
    },

    async release(userJobId, retryAt) {
      await prisma.userJob.updateMany({
        where: { id: userJobId, status: { in: SCORABLE_STATUSES } },
        data: { status: 'SCORING_PENDING', scoringLeaseUntil: retryAt },
      });
    },

    persistScore: persistScoreResult,
    persistPrefilter: (rejection, profileId) => persistPrefilterRejections([rejection], profileId),

    async discard(userJobId) {
      await prisma.userJob.updateMany({
        where: { id: userJobId, status: { in: SCORABLE_STATUSES } },
        data: { deletedAt: new Date(), scoringLeaseUntil: null },
      });
    },

    async postingKey(jobId) {
      const keys = await postingKeysFor([jobId]);
      return keys.get(jobId) ?? `job:${jobId}`;
    },
  };
}

export const prismaScoringStore = createPrismaScoringStore();

let sharedWorker: ScoringWorker | null = null;

export const scoringView = {
  isRegistered: (): boolean => sharedWorker !== null,
  isBusy: (userJobId: string): boolean => sharedWorker?.isBusy(userJobId) ?? false,
  isClaiming: (): boolean => sharedWorker?.isClaiming() ?? false,
  isAccepting: (): boolean => sharedWorker?.isAccepting() ?? false,
  isWorking: (): boolean => sharedWorker?.isWorking() ?? false,
};

export function createScoringWorker(): ScoringWorker {
  sharedWorker = new ScoringWorker({
    store: prismaScoringStore,
    createScorer: (provider, options, providerConfig) =>
      createWorkerScorer(provider, options, providerConfig),
    events: new PipelineEvents(null),
  });
  return sharedWorker;
}
