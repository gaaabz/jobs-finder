'use client';

import type { SourceName } from '@jobs-finder/database';
import { pickDesktopAiChoice } from '@jobs-finder/database/desktop-ai';
import {
  CalendarClock,
  ChevronRight,
  Factory,
  FileUser,
  History,
  Layers,
  List,
  Settings,
  SlidersHorizontal,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { ApplyToggle } from '@/components/apply/apply-panel';
import type { Applications } from '@/components/apply/use-applications';
import { RunTrigger } from '@/components/run-trigger';
import { SEARCH_CONFIGS } from '@/components/search/source-configs';
import { ModelPicker } from '@/components/settings/model-picker';
import { useAiSettings } from '@/components/settings/use-ai-settings';
import { useModelCatalog } from '@/components/settings/use-model-catalog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { UpdateButton } from '@/components/update-button';
import { holdNotice, type ProfileNotice, profileNotice } from '@/lib/factory/scoring-gate';
import {
  type FactoryCounters,
  PROFILE_STATE,
  type ProfileState,
  type ScoringHold,
} from '@/lib/factory/types';
import type { FactoryConnectionState } from '@/lib/factory/use-factory-stream';
import { formatSource } from '@/lib/format';
import type { RunProgress } from '@/lib/runs/types';
import { AUTOMATIC, searchSettingsHref } from '@/lib/search/links';
import type { DesktopScoringSettings } from '@/lib/settings/queries';
import { cn } from '@/lib/utils';
import type { SavedSearches } from './factory-context';
import { clockTime, dayAndTime } from './present';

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
  scoringOnHold = false,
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
  if (scoringOnHold) return { label: 'Scoring on hold', tone: LIVE_TONE.BLOCKED, note };
  return { label: 'Factory idle', tone: LIVE_TONE.IDLE, note };
}

export function LiveIndicator({
  run,
  cancelled,
  processing,
  connection,
  scoringOnHold,
}: {
  run: RunProgress | null;
  cancelled: boolean;
  processing: boolean;
  connection: FactoryConnectionState;
  scoringOnHold: boolean;
}) {
  const state = liveState(run, cancelled, processing, connection, scoringOnHold);
  const animated = state.tone === LIVE_TONE.RUNNING || state.tone === LIVE_TONE.PROCESSING;
  return (
    <div role="status" className="fc-live" data-tone={state.tone}>
      <span aria-hidden className="fc-dot" data-motion={animated ? 'live' : undefined} />
      <b>{state.label}</b>
      {state.note && <span className="fc-live__note">· {state.note}</span>}
    </div>
  );
}

export function StripNotice({ notice }: { notice: ProfileNotice | null }) {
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

export function SourcesPopover({
  searches,
  enabled,
  onToggle,
}: {
  searches: SavedSearches;
  enabled: SourceName[];
  onToggle(source: SourceName): void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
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
        <p className="fc-pop__hint">Turn a source on or off, or change what it looks for.</p>
        <fieldset className="fc-sources">
          <legend className="sr-only">Sources searched</legend>
          {SEARCH_CONFIGS.map(({ source }) => {
            const label = formatSource(source);
            const on = enabled.includes(source);
            const last = on && enabled.length === 1;
            const saved = searches[source];
            return (
              <div key={source} className="fc-source-row">
                <button
                  type="button"
                  aria-pressed={on}
                  aria-disabled={last || undefined}
                  title={last ? 'At least one source stays on' : undefined}
                  onClick={() => {
                    if (!last) onToggle(source);
                  }}
                  className="fc-source"
                >
                  {label}
                </button>
                <Link
                  href={searchSettingsHref(source)}
                  aria-label={`${label} search settings`}
                  className="fc-source-link"
                  data-warn={(on && !saved) || undefined}
                  onClick={close}
                >
                  <span>{saved ? saved.keywords || 'Every job' : 'Set up'}</span>
                  <ChevronRight aria-hidden strokeWidth={1.75} />
                </Link>
              </div>
            );
          })}
        </fieldset>
        <Link href={searchSettingsHref()} className="fc-btn fc-sources-all" onClick={close}>
          All search settings
        </Link>
      </PopoverContent>
    </Popover>
  );
}

function StripModel({ settings }: { settings: DesktopScoringSettings }) {
  const [open, setOpen] = useState(false);
  const catalog = useModelCatalog(open);
  const { entries, reload } = catalog;
  useEffect(() => {
    if (!entries) void reload();
  }, [entries, reload]);
  const { ai, favorites, error, save, toggleFavorite } = useAiSettings(settings);
  return (
    <ModelPicker
      label="AI model"
      choice={ai && pickDesktopAiChoice(ai)}
      settings={settings}
      catalog={catalog}
      favorites={favorites}
      error={error}
      align="end"
      manageHref="/settings"
      onOpenChange={setOpen}
      onChoose={(next) => save(ai?.cv ? { ...next, cv: ai.cv } : next)}
      onToggleFavorite={toggleFavorite}
    />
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
  searches,
  enabledSources,
  onToggleSource,
  processing,
  profile,
  scoringOnHold,
  scoringHold,
  nextSearchAt,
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
  searches: SavedSearches;
  enabledSources: SourceName[];
  onToggleSource(source: SourceName): void;
  processing: boolean;
  profile: ProfileState;
  scoringOnHold: boolean;
  scoringHold: ScoringHold | null;
  nextSearchAt: string | null;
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
          <Link href={searchSettingsHref()} className="fc-btn fc-btn--labelled">
            <SlidersHorizontal aria-hidden strokeWidth={1.75} />
            <span className="fc-btn__label">Search settings</span>
          </Link>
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
          scoringOnHold={scoringOnHold}
        />
        <PauseToggle
          label="Search"
          paused={searchPaused}
          onToggle={onSearchPaused}
          resumeTitle="Resume searching"
          pauseTitle="Pause searching; cancels your queued runs and stops the running one"
        />
        {nextSearchAt && !searchPaused && (
          <Link
            href={searchSettingsHref(AUTOMATIC)}
            className="fc-next"
            title="Change the automatic searches"
          >
            <CalendarClock aria-hidden />
            <span suppressHydrationWarning>Next {dayAndTime(nextSearchAt)}</span>
          </Link>
        )}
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
          <StripNotice notice={profileNotice(profile, counters.backlog)} />
        )}
        {scoringHold && !scoringPaused && !scoringPausedByAdmin && (
          <StripNotice notice={holdNotice(scoringHold, clockTime(scoringHold.until))} />
        )}
        <Metrics counters={counters} className="fc-metrics--strip" />
        <div className="fc-strip__end">
          {ai && <StripModel settings={ai} />}
          <SourcesPopover searches={searches} enabled={enabledSources} onToggle={onToggleSource} />
        </div>
      </fieldset>
    </header>
  );
}
