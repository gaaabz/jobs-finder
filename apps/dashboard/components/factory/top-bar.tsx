'use client';

import type { SourceName } from '@jobs-finder/database';
import { Cpu, Factory, FileUser, History, Layers, List, Settings } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { ApplyToggle } from '@/components/apply/apply-panel';
import type { Applications } from '@/components/apply/use-applications';
import { RunTrigger } from '@/components/run-trigger';
import { SearchMenu } from '@/components/search/search-menu';
import { choiceSummary } from '@/components/settings/desktop-provider-form';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { UpdateButton } from '@/components/update-button';
import { profileNotice } from '@/lib/factory/scoring-gate';
import { type FactoryCounters, PROFILE_STATE, type ProfileState } from '@/lib/factory/types';
import type { FactoryConnectionState } from '@/lib/factory/use-factory-stream';
import type { RunProgress } from '@/lib/runs/types';
import type { SearchQueryPrefill } from '@/lib/search/queries';
import type { DesktopScoringSettings } from '@/lib/settings/queries';
import { cn } from '@/lib/utils';

export type FactoryView = 'factory' | 'list';

const SETTLED_NOTICE_MS = 6_000;

const LIVE_TONE = {
  RUNNING: 'running',
  PROCESSING: 'processing',
  QUEUED: 'queued',
  BLOCKED: 'blocked',
  STOPPING: 'stopping',
  STOPPED: 'stopped',
  IDLE: 'idle',
} as const;

type LiveTone = (typeof LIVE_TONE)[keyof typeof LIVE_TONE];

export interface LiveState {
  label: string;
  tone: LiveTone;
  note: string | null;
}

const CONNECTION_NOTE: Record<FactoryConnectionState, string | null> = {
  live: null,
  connecting: 'connecting…',
  reconnecting: 'reconnecting…',
};

export function liveState(
  run: RunProgress | null,
  cancelled: boolean,
  processing: boolean,
  connection: FactoryConnectionState,
  awaitingProfile = false,
): LiveState {
  const note = CONNECTION_NOTE[connection];
  if (run?.status === 'RUNNING') {
    return run.stopRequested
      ? { label: 'Stopping search', tone: LIVE_TONE.STOPPING, note }
      : { label: 'Searching', tone: LIVE_TONE.RUNNING, note };
  }
  if (run?.status === 'QUEUED') return { label: 'Search queued', tone: LIVE_TONE.QUEUED, note };
  if (cancelled) return { label: 'Search stopped', tone: LIVE_TONE.STOPPED, note };
  if (processing) return { label: 'Processing queue', tone: LIVE_TONE.PROCESSING, note };
  if (awaitingProfile) return { label: 'Scoring on hold', tone: LIVE_TONE.BLOCKED, note };
  return { label: 'Factory idle', tone: LIVE_TONE.IDLE, note };
}

export function LiveIndicator({
  run,
  cancelled,
  processing,
  connection,
  awaitingProfile,
}: {
  run: RunProgress | null;
  cancelled: boolean;
  processing: boolean;
  connection: FactoryConnectionState;
  awaitingProfile: boolean;
}) {
  const state = liveState(run, cancelled, processing, connection, awaitingProfile);
  const animated = state.tone === LIVE_TONE.RUNNING || state.tone === LIVE_TONE.PROCESSING;
  return (
    <div role="status" className="fc-live" data-tone={state.tone}>
      <span aria-hidden className="fc-dot" data-motion={animated ? 'live' : undefined} />
      <b>{state.label}</b>
      {state.note && <span className="fc-live__note">· {state.note}</span>}
    </div>
  );
}

export function ProfileNotice({ profile, backlog }: { profile: ProfileState; backlog: number }) {
  const notice = profileNotice(profile, backlog);
  if (!notice) return null;
  return (
    <p role="status" className="fc-notice fc-notice--profile">
      {notice.message}{' '}
      <Link href={notice.href} className="fc-notice__link">
        {notice.action}
      </Link>
    </p>
  );
}

export function PauseToggle({
  label,
  paused,
  onToggle,
  resumeTitle,
  pauseTitle,
}: {
  label: string;
  paused: boolean;
  onToggle(paused: boolean): void;
  resumeTitle: string;
  pauseTitle: string;
}) {
  return (
    <button
      type="button"
      onClick={() => onToggle(!paused)}
      title={paused ? resumeTitle : pauseTitle}
      className="fc-pause"
      data-paused={paused}
    >
      <span aria-hidden className="fc-dot" />
      {paused ? `${label} paused` : `${label} on`}
      <span className="fc-pause__action">· {paused ? 'Resume' : 'Pause'}</span>
    </button>
  );
}

function pluralLabel(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

export function Metrics({ counters, className }: { counters: FactoryCounters; className: string }) {
  return (
    <dl aria-label="Today" className={cn('fc-metrics', className)}>
      <div>
        <dt>
          <span className="fc-long">discovered today</span>
          <span className="fc-short">found</span>
        </dt>
        <dd>{counters.discoveredToday}</dd>
      </div>
      <div>
        <dt>
          <span className="fc-long">
            {pluralLabel(counters.good, 'good match', 'good matches')}
          </span>
          <span className="fc-short">good</span>
        </dt>
        <dd data-tone="good">{counters.good}</dd>
      </div>
      <div>
        <dt>
          <span className="fc-long">
            {pluralLabel(counters.applicationsToday, 'application today', 'applications today')}
          </span>
          <span className="fc-short">applied</span>
        </dt>
        <dd data-tone="applied">{counters.applicationsToday}</dd>
      </div>
    </dl>
  );
}

function ViewSwitch({ view, onView }: { view: FactoryView; onView(view: FactoryView): void }) {
  return (
    <fieldset className="fc-seg">
      <legend className="sr-only">View</legend>
      <button
        type="button"
        aria-pressed={view === 'factory'}
        className="fc-seg__btn"
        onClick={() => onView('factory')}
      >
        <Factory aria-hidden strokeWidth={1.75} />
        <span className="fc-seg__label">Factory</span>
      </button>
      <button
        type="button"
        aria-pressed={view === 'list'}
        className="fc-seg__btn"
        onClick={() => onView('list')}
      >
        <List aria-hidden strokeWidth={1.75} />
        <span className="fc-seg__label">List</span>
      </button>
    </fieldset>
  );
}

const SOURCE_TOGGLES: { source: SourceName; label: string }[] = [
  { source: 'LINKEDIN', label: 'LinkedIn' },
  { source: 'SOMEWHERE', label: 'Somewhere' },
  { source: 'GETONBOARD', label: 'Get on Board' },
  { source: 'ATS', label: 'ATS boards' },
  { source: 'HOWDY', label: 'Howdy' },
  { source: 'STRIDER', label: 'Strider' },
];

export function SourceSwitch({
  enabled,
  onToggle,
}: {
  enabled: SourceName[];
  onToggle(source: SourceName): void;
}) {
  return (
    <fieldset className="fc-sources fc-sources--stack">
      <legend className="sr-only">Sources searched</legend>
      {SOURCE_TOGGLES.map(({ source, label }) => {
        const on = enabled.includes(source);
        const last = on && enabled.length === 1;
        return (
          <button
            key={source}
            type="button"
            aria-pressed={on}
            aria-disabled={last || undefined}
            title={
              last
                ? `${label} is the only source left on`
                : `${on ? 'Stop searching' : 'Search'} ${label} on the next searches`
            }
            onClick={() => {
              if (!last) onToggle(source);
            }}
            className="fc-source"
          >
            {label}
          </button>
        );
      })}
    </fieldset>
  );
}

export function SourcesPopover({
  enabled,
  onToggle,
}: {
  enabled: SourceName[];
  onToggle(source: SourceName): void;
}) {
  const id = useId();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Sources, ${enabled.length} on`}
          className="fc-btn fc-btn--quiet fc-sources-trigger"
        >
          <Layers aria-hidden strokeWidth={1.75} />
          Sources
          <span aria-hidden className="fc-count">
            {enabled.length}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        collisionPadding={12}
        aria-labelledby={`${id}-title`}
        className="dark fc-pop"
        data-motion="control"
      >
        <h2 id={`${id}-title`}>Sources</h2>
        <p className="fc-pop__hint">Searches run on the sources that are on.</p>
        <SourceSwitch enabled={enabled} onToggle={onToggle} />
        {enabled.length === 1 && <p className="fc-pop__note">At least one source stays on.</p>}
      </PopoverContent>
    </Popover>
  );
}

const PANELS = [
  { href: '/profile', label: 'Your CV and profile', icon: FileUser },
  { href: '/runs', label: 'Search history', icon: History },
  { href: '/settings', label: 'Settings', icon: Settings },
] as const;

function PanelLinks() {
  const pathname = usePathname();
  return (
    <nav aria-label="Panels" className="fc-panels">
      {PANELS.map(({ href, label, icon: Icon }) => (
        <Tooltip key={href}>
          <TooltipTrigger asChild>
            <Link
              href={href}
              aria-label={label}
              aria-current={pathname === href ? 'page' : undefined}
              className="fc-btn fc-btn--quiet fc-btn--icon"
            >
              <Icon aria-hidden strokeWidth={1.75} />
            </Link>
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      ))}
    </nav>
  );
}

export function TopBar({
  apps,
  counters,
  run,
  connection,
  view,
  onView,
  prefills,
  onSearchSaved,
  enabledSources,
  onToggleSource,
  processing,
  profile,
  awaitingProfile,
  scoringPaused,
  scoringPausedByAdmin,
  onScoringPaused,
  searchPaused,
  onSearchPaused,
  ai,
}: {
  apps: Applications;
  ai: DesktopScoringSettings | null;
  counters: FactoryCounters;
  run: RunProgress | null;
  connection: FactoryConnectionState;
  view: FactoryView;
  onView(view: FactoryView): void;
  prefills: Partial<Record<SourceName, SearchQueryPrefill>>;
  onSearchSaved(text: string): void;
  enabledSources: SourceName[];
  onToggleSource(source: SourceName): void;
  processing: boolean;
  profile: ProfileState;
  awaitingProfile: boolean;
  scoringPaused: boolean;
  scoringPausedByAdmin: boolean;
  onScoringPaused(paused: boolean): void;
  searchPaused: boolean;
  onSearchPaused(paused: boolean): void;
}) {
  const [cancelled, setCancelled] = useState(false);
  const cancelledTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (cancelledTimer.current) clearTimeout(cancelledTimer.current);
    },
    [],
  );
  const onSettled = (settled: RunProgress) => {
    if (settled.status !== 'CANCELLED') return;
    setCancelled(true);
    if (cancelledTimer.current) clearTimeout(cancelledTimer.current);
    cancelledTimer.current = setTimeout(() => setCancelled(false), SETTLED_NOTICE_MS);
  };

  const chrome = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = chrome.current;
    const root = el?.parentElement;
    if (!el || !root) return;
    const sync = () =>
      root.style.setProperty(
        '--factory-bar-height',
        `${Math.ceil(el.getBoundingClientRect().height)}px`,
      );
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--factory-bar-height');
    };
  }, []);

  return (
    <header ref={chrome} className="fc-chrome">
      <div className="fc-bar">
        <div className="fc-brand">
          <svg aria-hidden className="fc-mark" viewBox="8 8 48 48">
            <path d="M56 14H34V38A12 12 0 0 1 22 50H8" />
            <path d="M44 28h12v12H44z" />
          </svg>
          <h1>Job Factory</h1>
        </div>
        <ViewSwitch view={view} onView={onView} />
        <Metrics counters={counters} className="fc-metrics--bar" />
        <div className="fc-actions">
          <UpdateButton />
          <SearchMenu variant="factory" prefills={prefills} onSaved={onSearchSaved} />
          <div className="fc-run">
            <RunTrigger
              initialRun={run}
              compact
              searchPaused={searchPaused}
              onSettled={onSettled}
            />
          </div>
          <ApplyToggle apps={apps} />
          <PanelLinks />
        </div>
      </div>
      <fieldset className="fc-strip">
        <legend className="sr-only">Pipeline controls</legend>
        <LiveIndicator
          run={run}
          cancelled={cancelled}
          processing={processing}
          connection={connection}
          awaitingProfile={awaitingProfile}
        />
        <PauseToggle
          label="Search"
          paused={searchPaused}
          onToggle={onSearchPaused}
          resumeTitle="Resume searching"
          pauseTitle="Pause searching; cancels your queued runs and stops the running one"
        />
        {scoringPausedByAdmin ? (
          <span className="fc-notice">Scoring is paused</span>
        ) : profile === PROFILE_STATE.ACTIVE ? (
          <PauseToggle
            label="Scoring"
            paused={scoringPaused}
            onToggle={onScoringPaused}
            resumeTitle="Resume scoring"
            pauseTitle="Pause scoring; calls in flight finish"
          />
        ) : (
          <ProfileNotice profile={profile} backlog={counters.backlog} />
        )}
        <Metrics counters={counters} className="fc-metrics--strip" />
        <div className="fc-strip__end">
          {ai && (
            <Link href="/settings" className="fc-ai" title="Change the AI model">
              <Cpu aria-hidden size={15} />
              <span className="truncate">{ai.ai ? choiceSummary(ai.ai) : 'Choose a model'}</span>
            </Link>
          )}
          <SourcesPopover enabled={enabledSources} onToggle={onToggleSource} />
        </div>
      </fieldset>
    </header>
  );
}
