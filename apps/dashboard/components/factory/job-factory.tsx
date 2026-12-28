'use client';

import type { CvRole, DismissReason, SourceName } from '@jobs-finder/database';
import { usePathname, useRouter } from 'next/navigation';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { ApplyPreview, ApplySidebar } from '@/components/apply/apply-panel';
import { useApplications } from '@/components/apply/use-applications';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { startApplication } from '@/lib/apply/actions';
import { rescoreWithCv } from '@/lib/cv/actions';
import {
  readActiveRun,
  readFactoryJobs,
  readMoreGoodJobs,
  readScoringSettings,
} from '@/lib/factory/actions';
import { awaitingProfile, isProcessing, scoringCanStart } from '@/lib/factory/scoring-gate';
import {
  type FactoryEvent,
  type FactoryJob,
  type FactorySnapshot,
  PROFILE_STATE,
} from '@/lib/factory/types';
import { useFactoryStream } from '@/lib/factory/use-factory-stream';
import { formatLocation, formatSalary } from '@/lib/format';
import {
  type ActionResult,
  burnJob,
  burnRejected,
  dismissJob,
  explainDismissal,
  markJobApplied,
  restoreJob,
} from '@/lib/jobs/actions';
import type { RunProgress } from '@/lib/runs/types';
import { searchSettingsHref } from '@/lib/search/links';
import {
  setUserScoringPaused,
  setUserSearchPaused,
  updateEnabledSources,
  updateMinimumScore,
  updateScoringConcurrency,
} from '@/lib/settings/actions';
import type { DesktopScoringSettings } from '@/lib/settings/queries';
import { cn } from '@/lib/utils';
import { FactoryControlsProvider, type SavedSearches } from './factory-context';
import {
  ActivityFeed,
  CameraBar,
  FactoryBoot,
  FactoryToast,
  Hud,
  PackageTooltip,
  SceneHint,
  type ToastView,
  type TooltipView,
} from './factory-overlays';
import { factoryReducer, initialState } from './factory-state';
import { geistMono, geistSans } from './fonts';
import { JobDrawer } from './job-drawer';
import { JobList } from './job-list';
import { COLOR, scoreColor, statusOf } from './present';
import type { FactoryScene, FactoryStation, PackageTarget } from './scene';
import { type FactoryView, TopBar } from './top-bar';
import './factory-controls.css';

const DETAIL_EVENTS = new Set(['PERSISTED', 'SCORED', 'PREFILTERED', 'SCORING_FAILED']);
const DETAIL_BATCH_MS = 400;
const TOAST_MS = 2600;
const DISCARD_TOAST_MS = 10_000;
const DISMISS_REASONS: { reason: DismissReason; label: string }[] = [
  { reason: 'ROLE', label: 'Position' },
  { reason: 'TECHNOLOGY', label: 'Stack' },
  { reason: 'SENIORITY', label: 'Seniority' },
  { reason: 'SALARY', label: 'Salary' },
  { reason: 'LOCATION', label: 'Location' },
  { reason: 'COMPANY', label: 'Company' },
  { reason: 'OTHER', label: 'Other' },
];
const GOOD_REFILL = 50;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function goodJobs(jobs: Record<string, FactoryJob>): FactoryJob[] {
  return Object.values(jobs)
    .filter((job) => job.status === 'PASSED' && !job.closedAt)
    .sort((a, b) => (b.score?.score ?? 0) - (a.score?.score ?? 0));
}

export function JobFactory({
  snapshot,
  minimumScore,
  searches,
  enabledSources: initialEnabledSources,
  ai,
  cvRoles,
  children,
}: {
  snapshot: FactorySnapshot;
  minimumScore: number;
  searches: SavedSearches;
  enabledSources: SourceName[];
  ai: DesktopScoringSettings | null;
  cvRoles: CvRole[];
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [state, dispatch] = useReducer(factoryReducer, snapshot, initialState);
  const [view, setView] = useState<FactoryView>('factory');
  const [threshold, setThreshold] = useState(minimumScore);
  const [enabledSources, setEnabledSources] = useState(initialEnabledSources);
  const [scoringPaused, setPaused] = useState(snapshot.settings.scoringPaused);
  const [scoringPausedByAdmin, setPausedByAdmin] = useState(snapshot.settings.scoringPausedByAdmin);
  const [searchPaused, setSearchPausedState] = useState(snapshot.settings.searchPaused);
  const [scoringConcurrency, setConcurrency] = useState(snapshot.settings.scoringConcurrency);
  const [profile, setProfile] = useState(snapshot.settings.profile);
  const [scoringHold, setScoringHold] = useState(snapshot.settings.scoringHold);
  const [nextSearchAt, setNextSearchAt] = useState(snapshot.settings.nextSearchAt);
  const [focus, setFocus] = useState<FactoryStation | null>(null);
  const [confirmBurn, setConfirmBurn] = useState(false);
  const [hover, setHover] = useState<(PackageTarget & { x: number; y: number }) | null>(null);
  const [selected, setSelected] = useState<PackageTarget | null>(null);
  const [toast, setToast] = useState<ToastView | null>(null);
  const [run, setRun] = useState<RunProgress | null>(snapshot.activeRun);
  const [ready, setReady] = useState(false);

  const host = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<FactoryScene | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const pending = useRef(new Set<string>());
  const early = useRef<FactoryEvent[]>([]);
  const detailIds = useRef(new Set<string>());
  const detailTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resyncing = useRef(false);
  const loadingGood = useRef(false);
  const loadedSnapshot = useRef(snapshot);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runIdRef = useRef(snapshot.activeRun?.id ?? null);
  runIdRef.current = run?.id ?? runIdRef.current;

  const stream = useFactoryStream(snapshot.recentEvents[0]?.id ?? null);

  useEffect(() => {
    const classes = [geistSans.variable, geistMono.variable];
    document.documentElement.classList.add(...classes);
    return () => document.documentElement.classList.remove(...classes);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(null);
  }, []);

  const openToast = useCallback((view: Omit<ToastView, 'id'>, ms: number) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ id: Date.now(), ...view });
    toastTimer.current = setTimeout(() => setToast(null), ms);
  }, []);

  const showToast = useCallback(
    (text: string, color: string, error = false) =>
      openToast({ text, color, error }, error ? TOAST_MS * 2 : TOAST_MS),
    [openToast],
  );

  const apps = useApplications((item) =>
    item.status === 'SUBMITTED'
      ? showToast(`Application sent: ${item.title}`, COLOR.green)
      : showToast(`Could not apply: ${item.title}`, COLOR.red, true),
  );
  const { mode: dock, setMode: setDock, refresh: refreshApplications } = apps;

  // biome-ignore lint/correctness/useExhaustiveDependencies: the scene is created once; later data flows through its methods.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let disposed = false;
    let scene: FactoryScene | null = null;
    void import('./scene').then(({ createFactoryScene }) => {
      if (disposed) return;
      scene = createFactoryScene(
        el,
        {
          onHover: (target) =>
            setHover((prev) =>
              prev === target ||
              (prev &&
                target &&
                prev.key === target.key &&
                Math.abs(prev.x - target.x) < 2 &&
                Math.abs(prev.y - target.y) < 2)
                ? prev
                : target,
            ),
          onSelect: setSelected,
          onFocus: setFocus,
          onBurnAll: () => setConfirmBurn(true),
          onSource: (source) => router.push(searchSettingsHref(source)),
          describe: (jobId) => {
            const job = stateRef.current.jobs[jobId];
            return job
              ? {
                  title: job.title,
                  company: job.company,
                  source: job.source,
                  score: job.score?.score ?? null,
                }
              : undefined;
          },
        },
        {
          showLabels: true,
          reducedMotion: prefersReducedMotion(),
          minimumScore,
          scoringConcurrency: loadedSnapshot.current.settings.scoringConcurrency,
          scoringPaused:
            loadedSnapshot.current.settings.scoringPaused ||
            loadedSnapshot.current.settings.scoringPausedByAdmin ||
            loadedSnapshot.current.settings.profile !== PROFILE_STATE.ACTIVE,
        },
      );
      sceneRef.current = scene;
      scene.load(loadedSnapshot.current);
      scene.setGoodJobs(goodJobs(stateRef.current.jobs));
      scene.setCounts(stateRef.current.counters);
      for (const e of early.current) scene.handleEvent(e);
      early.current = [];
      if (scene.software) setView('list');
      setReady(true);
    });
    return () => {
      disposed = true;
      scene?.destroy();
      sceneRef.current = null;
    };
  }, [router]);

  // Server actions revalidate this page; only a resync may reset the floor mid-animation.
  useEffect(() => {
    if (!resyncing.current || snapshot === loadedSnapshot.current) return;
    resyncing.current = false;
    loadedSnapshot.current = snapshot;
    dispatch({ type: 'load', snapshot });
    sceneRef.current?.load(snapshot);
    setRun(snapshot.activeRun);
    setPaused(snapshot.settings.scoringPaused);
    setPausedByAdmin(snapshot.settings.scoringPausedByAdmin);
    setSearchPausedState(snapshot.settings.searchPaused);
    setConcurrency(snapshot.settings.scoringConcurrency);
    setProfile(snapshot.settings.profile);
    setScoringHold(snapshot.settings.scoringHold);
    setNextSearchAt(snapshot.settings.nextSearchAt);
  }, [snapshot]);

  useEffect(() => {
    sceneRef.current?.setCounts(state.counters);
  }, [state.counters]);

  useEffect(() => {
    const loaded = goodJobs(state.jobs);
    sceneRef.current?.setGoodJobs(loaded);
    const { jobs, counters } = loadedSnapshot.current;
    if (
      loadingGood.current ||
      jobs.good.length >= counters.good ||
      loaded.length > GOOD_REFILL ||
      loaded.length >= stateRef.current.counters.good
    )
      return;
    loadingGood.current = true;
    void readMoreGoodJobs()
      .then(
        (best) => {
          const missing = best.filter((job) => !stateRef.current.jobs[job.id]);
          if (missing.length > 0)
            dispatch({ type: 'jobs', jobs: missing, keepStatusOf: new Set() });
        },
        () => {},
      )
      .finally(() => {
        loadingGood.current = false;
      });
  }, [state.jobs]);

  const flushDetails = useCallback(() => {
    detailTimer.current = null;
    const ids = [...detailIds.current];
    detailIds.current.clear();
    if (ids.length === 0) return;
    void readFactoryJobs(ids).then(
      (jobs) => dispatch({ type: 'jobs', jobs, keepStatusOf: new Set(pending.current) }),
      () => {},
    );
  }, []);

  useEffect(() => {
    const offEvent = stream.onEvent((event) => {
      dispatch({ type: 'event', event });
      if (sceneRef.current) sceneRef.current.handleEvent(event);
      else early.current.push(event);
      if (event.jobId && DETAIL_EVENTS.has(event.type)) {
        detailIds.current.add(event.jobId);
        detailTimer.current ??= setTimeout(flushDetails, DETAIL_BATCH_MS);
      }
      if (event.runId && runIdRef.current !== event.runId) {
        runIdRef.current = event.runId;
        void readActiveRun().then(setRun, () => {});
      }
    });
    const offResync = stream.onResync(() => {
      resyncing.current = true;
      router.refresh();
    });
    return () => {
      offEvent();
      offResync();
    };
  }, [stream.onEvent, stream.onResync, flushDetails, router]);

  useEffect(() => {
    const timer = setInterval(
      () => void readActiveRun().then(setRun, () => {}),
      run ? 4_000 : 15_000,
    );
    return () => clearInterval(timer);
  }, [run]);

  useEffect(() => {
    if (!ready) return;
    const sync = () => {
      const active = view === 'factory' && pathname === '/' && document.hasFocus();
      sceneRef.current?.setActive(active);
      if (!active) setHover(null);
    };
    sync();
    window.addEventListener('focus', sync);
    window.addEventListener('blur', sync);
    return () => {
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', sync);
    };
  }, [ready, view, pathname]);

  const thresholdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onThreshold = useCallback(
    (value: number) => {
      setThreshold(value);
      sceneRef.current?.setThreshold(value);
      if (thresholdTimer.current) clearTimeout(thresholdTimer.current);
      thresholdTimer.current = setTimeout(() => {
        void updateMinimumScore(value).then((result) => {
          if (!result.ok) showToast(result.message, COLOR.red, true);
        });
      }, 500);
    },
    [showToast],
  );

  useEffect(() => {
    if (ready) sceneRef.current?.setEnabledSources(enabledSources);
  }, [ready, enabledSources]);

  const sources = useRef(initialEnabledSources);
  const onSource = useCallback(async (source: SourceName, on: boolean) => {
    const put = (included: boolean) => {
      const others = sources.current.filter((other) => other !== source);
      sources.current = included ? [...others, source] : others;
      setEnabledSources(sources.current);
    };
    put(on);
    const result = await updateEnabledSources(sources.current).catch(() => ({
      ok: false as const,
      message: 'Could not change the sources. Try again.',
    }));
    if (!result.ok) put(!on);
    return result;
  }, []);

  useEffect(() => {
    if (ready)
      sceneRef.current?.setScoringPaused(
        !scoringCanStart({
          profile,
          paused: scoringPaused || scoringHold !== null,
          pausedByAdmin: scoringPausedByAdmin,
        }),
      );
  }, [ready, scoringPaused, scoringPausedByAdmin, scoringHold, profile]);

  useEffect(() => {
    if (ready) sceneRef.current?.setScoringConcurrency(scoringConcurrency);
  }, [ready, scoringConcurrency]);

  // The toggles live in the DB; the open factory re-reads them so it never shows a state
  // the harness is not following. Polls skip while a write is in flight.
  const settingsWrites = useRef(0);
  const syncSettings = useCallback(() => {
    if (settingsWrites.current > 0) return;
    void readScoringSettings().then(
      (s) => {
        if (settingsWrites.current > 0) return;
        setPaused(s.scoringPaused);
        setPausedByAdmin(s.scoringPausedByAdmin);
        setSearchPausedState(s.searchPaused);
        setConcurrency(s.scoringConcurrency);
        setProfile(s.profile);
        setScoringHold((held) =>
          held?.until === s.scoringHold?.until && held?.reason === s.scoringHold?.reason
            ? held
            : s.scoringHold,
        );
        setNextSearchAt(s.nextSearchAt);
      },
      () => {},
    );
  }, []);

  useEffect(() => {
    const timer = setInterval(syncSettings, 5_000);
    window.addEventListener('focus', syncSettings);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', syncSettings);
    };
  }, [syncSettings]);

  const writeSetting = useCallback(
    (write: () => Promise<ActionResult>, onDone: () => void) => {
      settingsWrites.current += 1;
      void write()
        .then(
          (result) => {
            if (result.ok) onDone();
            else showToast(result.message, COLOR.red, true);
          },
          (error: unknown) =>
            showToast(
              `Could not save the setting: ${error instanceof Error ? error.message : String(error)}.`,
              COLOR.red,
              true,
            ),
        )
        .finally(() => {
          settingsWrites.current -= 1;
          syncSettings();
        });
    },
    [showToast, syncSettings],
  );

  const onScoringPaused = useCallback(
    (paused: boolean) => {
      setPaused(paused);
      writeSetting(
        () => setUserScoringPaused(paused),
        () =>
          showToast(
            paused ? 'Scoring paused — calls in flight will finish' : 'Scoring resumed',
            paused ? COLOR.amber : COLOR.green,
          ),
      );
    },
    [showToast, writeSetting],
  );

  const onSearchPaused = useCallback(
    (paused: boolean) => {
      setSearchPausedState(paused);
      writeSetting(
        () => setUserSearchPaused(paused),
        () =>
          showToast(
            paused
              ? 'Search paused — queued runs cancelled, running one stopping'
              : 'Search resumed',
            paused ? COLOR.amber : COLOR.green,
          ),
      );
    },
    [showToast, writeSetting],
  );

  const onScoringConcurrency = useCallback(
    (value: number) => {
      setConcurrency(value);
      writeSetting(
        () => updateScoringConcurrency(value),
        () => {},
      );
    },
    [writeSetting],
  );

  const closeDrawer = useCallback(() => {
    setSelected(null);
    sceneRef.current?.clearSelection();
  }, []);

  const onRestore = useCallback(
    async (job: FactoryJob, discarding?: Promise<ActionResult>) => {
      const good: FactoryJob = { ...job, status: 'PASSED', area: 'good' };
      pending.current.add(job.id);
      dismissToast();
      dispatch({ type: 'restore', job: good });
      sceneRef.current?.restore(good);
      const discarded = await discarding;
      if (discarded && !discarded.ok) return;
      const result = await restoreJob(job.id);
      pending.current.delete(job.id);
      if (result.ok) {
        showToast(`Back in Good Jobs — ${job.title}`, COLOR.green);
        return;
      }
      dispatch({
        type: 'status',
        jobId: job.id,
        status: 'DISMISSED',
        at: new Date().toISOString(),
      });
      sceneRef.current?.discard(job.id);
      showToast(result.message, COLOR.red, true);
    },
    [dismissToast, showToast],
  );

  const onDiscard = useCallback(
    async (job: FactoryJob) => {
      pending.current.add(job.id);
      dispatch({
        type: 'status',
        jobId: job.id,
        status: 'DISMISSED',
        at: new Date().toISOString(),
      });
      sceneRef.current?.discard(job.id);
      setSelected((current) => (current?.jobId === job.id ? null : current));
      sceneRef.current?.clearSelection();
      const discarding = dismissJob(job.id);
      openToast(
        {
          text: `Discarded — ${job.title}`,
          color: COLOR.red,
          action: { label: 'Undo', run: () => void onRestore(job, discarding) },
          question: 'Why? (optional)',
          answers: DISMISS_REASONS.map(({ reason, label }) => ({
            label,
            run: () => {
              dismissToast();
              void discarding
                .then(() => explainDismissal(job.id, reason))
                .then((result) =>
                  showToast(
                    result.ok ? `Reason saved: ${label}` : result.message,
                    result.ok ? COLOR.green : COLOR.red,
                    !result.ok,
                  ),
                );
            },
          })),
        },
        DISCARD_TOAST_MS,
      );
      const result = await discarding;
      pending.current.delete(job.id);
      if (result.ok) return;
      dispatch({ type: 'restore', job });
      sceneRef.current?.restore(job);
      showToast(result.message, COLOR.red, true);
    },
    [dismissToast, onRestore, openToast, showToast],
  );

  const act = useCallback(
    async (job: FactoryJob, kind: 'apply' | 'burn') => {
      const before = job;
      pending.current.add(job.id);
      if (kind === 'burn') dispatch({ type: 'burned', jobIds: [job.id] });
      else
        dispatch({
          type: 'status',
          jobId: job.id,
          status: 'APPLIED',
          at: new Date().toISOString(),
        });
      if (kind === 'apply') sceneRef.current?.apply(job.id);
      else sceneRef.current?.burn(job.id);
      setSelected((current) => (current?.jobId === job.id ? null : current));
      sceneRef.current?.clearSelection();
      showToast(
        kind === 'apply'
          ? `${job.status === 'REJECTED' ? 'Rescued and marked as applied' : 'Marked as applied'} — ${job.company}`
          : `Burned — ${job.title}`,
        kind === 'apply' ? COLOR.sky : COLOR.red,
      );
      const result = kind === 'apply' ? await markJobApplied(job.id) : await burnJob(job.id);
      pending.current.delete(job.id);
      if (!result.ok) {
        dispatch({ type: 'restore', job: before });
        sceneRef.current?.restore(before);
        showToast(result.message, COLOR.red, true);
      }
    },
    [showToast],
  );
  const onApply = useCallback((job: FactoryJob) => void act(job, 'apply'), [act]);
  const onAutoApply = useCallback(
    async (job: FactoryJob) => {
      const result = await startApplication(job.id);
      if (!result.ok) return showToast(result.message, COLOR.red, true);
      closeDrawer();
      setDock(dock === 'sidebar' ? dock : 'preview');
      await refreshApplications();
    },
    [closeDrawer, dock, refreshApplications, setDock, showToast],
  );
  const onBurn = useCallback((job: FactoryJob) => void act(job, 'burn'), [act]);

  const onRescore = useCallback(
    async (job: FactoryJob, role: CvRole | null) => {
      const result = await rescoreWithCv(job.id, role).catch(() => null);
      if (!result?.ok) {
        showToast(result?.message ?? 'Could not queue the job for scoring.', COLOR.red, true);
        return;
      }
      const [fresh] = await readFactoryJobs([job.id]).catch(() => []);
      if (fresh) {
        dispatch({ type: 'restore', job: fresh });
        sceneRef.current?.restore(fresh);
      }
      showToast(`Scoring again: ${job.title}`, COLOR.violet);
    },
    [showToast],
  );

  const controls = useMemo(
    () => ({
      threshold,
      onThreshold,
      scoringConcurrency,
      onScoringConcurrency,
      searches,
      enabledSources,
      onSource,
    }),
    [
      threshold,
      onThreshold,
      scoringConcurrency,
      onScoringConcurrency,
      searches,
      enabledSources,
      onSource,
    ],
  );

  const burnAll = useCallback(async () => {
    setConfirmBurn(false);
    const result = await burnRejected();
    if (!result.ok) {
      showToast(result.message, COLOR.red, true);
      return;
    }
    dispatch({ type: 'burned', jobIds: result.ids });
    sceneRef.current?.burnMany(result.ids);
    showToast(`Burned ${result.count} rejected jobs`, COLOR.red);
  }, [showToast]);

  const jobs = useMemo(() => Object.values(state.jobs), [state.jobs]);
  const scoring = Object.values(state.stages).filter((s) => s === 'scoring').length;
  const scoringInFlight = scoring > 0;
  const gate = {
    profile,
    paused: scoringPaused || scoringHold !== null,
    pausedByAdmin: scoringPausedByAdmin,
  };
  const processing = isProcessing({
    ...gate,
    cardsPending: state.counters.cardsPending,
    scoringInFlight,
    backlog: state.counters.backlog,
  });
  const profileWaiting = awaitingProfile({ ...gate, backlog: state.counters.backlog });

  const selectedJob = selected?.jobId ? (state.jobs[selected.jobId] ?? null) : null;
  const selectedCard = selected ? (state.cards[selected.key] ?? null) : null;

  let tip: TooltipView | null = null;
  if (hover && view === 'factory') {
    const job = hover.jobId ? state.jobs[hover.jobId] : undefined;
    const card = state.cards[hover.key];
    if (job || card) {
      const status = statusOf(job ?? null, state.stages[hover.key]);
      const score = job && status.group !== 'Processing' ? (job.score?.score ?? null) : null;
      const width = host.current?.clientWidth ?? 1400;
      const x = hover.x + 18 + 240 > width ? hover.x - 248 : hover.x + 18;
      tip = {
        x,
        y: hover.y + 16,
        title: job?.title ?? card?.title ?? 'Job posting',
        company: job?.company ?? card?.company ?? '',
        matchText: score === null ? 'Match —' : `Match ${score}%`,
        matchColor: score === null ? COLOR.muted : scoreColor(score, threshold),
        statusLabel: status.label,
        location: formatLocation(job?.location ?? card?.location ?? null),
        salary: job
          ? formatSalary(job.salaryMin, job.salaryMax, job.salaryCurrency)
          : 'Salary not stated',
      };
    }
  }

  return (
    <>
      <div
        style={{ right: dock === 'sidebar' ? apps.width : 0 }}
        className={cn(
          geistSans.variable,
          geistMono.variable,
          'factory-ui dark fixed inset-0 z-40 overflow-hidden antialiased',
        )}
        data-view={view}
        data-drawer={selected && (selectedJob || selectedCard) ? 'open' : 'closed'}
        data-motion="control"
      >
        <a href="#factory-main" className="fc-skip">
          Skip to {view === 'list' ? 'job list' : 'factory'}
        </a>
        <div
          ref={host}
          className="absolute inset-0"
          style={{ visibility: view === 'factory' ? 'visible' : 'hidden' }}
        />

        <TopBar
          apps={apps}
          ai={ai}
          counters={state.counters}
          run={run}
          connection={stream.state}
          view={view}
          onView={setView}
          searches={searches}
          enabledSources={enabledSources}
          onToggleSource={(source) =>
            void onSource(source, !enabledSources.includes(source)).then((result) => {
              if (!result.ok) showToast(result.message, COLOR.red, true);
            })
          }
          processing={processing}
          profile={profile}
          scoringOnHold={profileWaiting || (scoringHold !== null && state.counters.backlog > 0)}
          scoringHold={scoringHold}
          nextSearchAt={nextSearchAt}
          scoringPaused={scoringPaused}
          scoringPausedByAdmin={scoringPausedByAdmin}
          onScoringPaused={onScoringPaused}
          searchPaused={searchPaused}
          onSearchPaused={onSearchPaused}
        />

        <section id="factory-main" aria-label="Job factory" tabIndex={-1} className="fc-main">
          {view === 'factory' && (
            <>
              <Hud counters={state.counters} scoring={scoring} />
              <ActivityFeed entries={state.feed} />
              <CameraBar
                focus={focus}
                onOverview={() => sceneRef.current?.overview()}
                onStation={(s) => sceneRef.current?.focusStation(s)}
              />
              <SceneHint />
              {tip && <PackageTooltip tip={tip} />}
              {!ready && <FactoryBoot />}
            </>
          )}

          {view === 'list' && (
            <JobList
              jobs={jobs}
              stages={state.stages}
              threshold={threshold}
              selectedId={selected?.jobId ?? null}
              onOpen={(job) => {
                setSelected({ key: job.postingKey, jobId: job.id });
                sceneRef.current?.select(job.id);
              }}
              onApply={onApply}
              onDiscard={(job) => void onDiscard(job)}
              onRestore={(job) => void onRestore(job)}
            />
          )}
        </section>

        {dock === 'preview' && <ApplyPreview apps={apps} />}

        {selected && (selectedJob || selectedCard) && (
          <JobDrawer
            cvRoles={cvRoles}
            onRescore={onRescore}
            job={selectedJob}
            card={selectedCard}
            status={statusOf(selectedJob, state.stages[selected.key])}
            threshold={threshold}
            onClose={closeDrawer}
            onApply={onApply}
            onAutoApply={(job) => void onAutoApply(job)}
            onDiscard={(job) => void onDiscard(job)}
            onRestore={(job) => void onRestore(job)}
            onBurn={onBurn}
          />
        )}

        <Dialog open={confirmBurn} onOpenChange={setConfirmBurn}>
          <DialogContent className="dark fc-modal" data-motion="control">
            <DialogHeader>
              <DialogTitle>Burn {state.counters.rejected} rejected jobs?</DialogTitle>
              <DialogDescription>They won't come back.</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirmBurn(false)}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={() => void burnAll()}>
                Burn all
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <FactoryControlsProvider value={controls}>{children}</FactoryControlsProvider>

        {toast && <FactoryToast key={toast.id} toast={toast} onDismiss={dismissToast} />}
      </div>
      {dock === 'sidebar' && <ApplySidebar apps={apps} />}
    </>
  );
}
