'use client';

import { Maximize, X } from 'lucide-react';
import { type CSSProperties, type KeyboardEvent, useRef } from 'react';
import type { FactoryCounters } from '@/lib/factory/types';
import { COLOR, clockTime, type FeedEntry, STATIONS, TONE_COLOR } from './present';
import type { FactoryStation } from './scene';

export function Hud({ counters, scoring }: { counters: FactoryCounters; scoring: number }) {
  const segments = [
    { label: 'Cards', value: counters.cardsPending, color: COLOR.muted },
    { label: 'Queued', value: counters.backlog, color: COLOR.slate },
    { label: 'Scoring', value: scoring, color: COLOR.violet },
    { label: 'Good', value: counters.good, color: COLOR.green },
    { label: 'Rejected', value: counters.rejected, color: COLOR.red },
  ];
  const total = segments.reduce((sum, s) => sum + s.value, 0);
  return (
    <section aria-label="Pipeline" className="fc-hud">
      <div className="fc-card">
        <div className="fc-hud__head">
          <h2>Pipeline</h2>
          <span>
            {counters.avgScoreToday === null
              ? 'Nothing scored today'
              : `${counters.analyzedToday} scored today · avg ${counters.avgScoreToday}%`}
          </span>
        </div>
        <div aria-hidden className="fc-pipeline">
          {total > 0 &&
            segments.map((s) => (
              <div key={s.label} style={{ flex: s.value, background: s.color }} />
            ))}
        </div>
        <ul className="fc-legend">
          {segments.map((s) => (
            <li key={s.label}>
              <i aria-hidden style={{ background: s.color }} />
              {s.label} {s.value}
            </li>
          ))}
          {counters.cardsFailed > 0 && (
            <li data-warn>
              <i aria-hidden style={{ background: COLOR.amber }} />
              Failed {counters.cardsFailed}
              <span className="sr-only">
                {' '}
                cards whose details could not be fetched after retries
              </span>
            </li>
          )}
        </ul>
      </div>
    </section>
  );
}

export function ActivityFeed({ entries }: { entries: FeedEntry[] }) {
  return (
    <section aria-label="Activity" className="fc-feed fc-card">
      <div className="fc-feed__head">
        <h2>Activity</h2>
        <span>Live</span>
      </div>
      <ol>
        {entries.length === 0 && <li className="fc-feed__empty">No pipeline activity yet.</li>}
        {entries.map((e, i) => (
          <li key={e.key} style={{ opacity: 1 - i * 0.1 }}>
            <time suppressHydrationWarning>{clockTime(e.at)}</time>
            <i aria-hidden style={{ background: TONE_COLOR[e.tone] }} />
            <span title={e.text}>{e.text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

const ARROW_STEP: Record<string, 1 | -1> = {
  ArrowDown: 1,
  ArrowRight: 1,
  ArrowUp: -1,
  ArrowLeft: -1,
};

export function nextFocusIndex(key: string, at: number, count: number): number | null {
  const step = ARROW_STEP[key];
  if (step !== undefined) return (at + step + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

export function CameraBar({
  focus,
  onOverview,
  onStation,
}: {
  focus: FactoryStation | null;
  onOverview(): void;
  onStation(station: FactoryStation): void;
}) {
  const nav = useRef<HTMLElement>(null);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const buttons = [...(nav.current?.querySelectorAll('button') ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at === -1) return;
    const next = nextFocusIndex(event.key, at, buttons.length);
    if (next === null) return;
    event.preventDefault();
    buttons[next]?.focus();
  };

  return (
    <nav ref={nav} aria-label="Camera" className="fc-camera" onKeyDown={onKeyDown}>
      <button type="button" onClick={onOverview} aria-pressed={focus === null} className="fc-cam">
        <Maximize aria-hidden strokeWidth={1.75} />
        Overview
      </button>
      <hr aria-hidden />
      {STATIONS.map((s) => (
        <button
          key={s.key}
          type="button"
          onClick={() => onStation(s.key)}
          aria-pressed={focus === s.key}
          className="fc-cam"
        >
          <i aria-hidden style={{ background: s.color }} />
          {s.label}
        </button>
      ))}
    </nav>
  );
}

export interface TooltipView {
  x: number;
  y: number;
  title: string;
  company: string;
  matchText: string;
  matchColor: string;
  statusLabel: string;
  location: string;
  salary: string;
}

export function PackageTooltip({ tip }: { tip: TooltipView }) {
  return (
    <div role="tooltip" className="fc-tip" style={{ left: tip.x, top: tip.y }}>
      <div className="fc-tip__title">{tip.title}</div>
      <div className="fc-tip__company">{tip.company}</div>
      <div className="fc-tip__meta">
        <span
          className="fc-tip__match"
          style={{ color: tip.matchColor, background: `${tip.matchColor}1f` }}
        >
          {tip.matchText}
        </span>
        <span className="fc-tip__status">{tip.statusLabel}</span>
      </div>
      <div className="fc-tip__facts">
        <div>{tip.location}</div>
        <div className="fc-tip__salary">{tip.salary}</div>
      </div>
    </div>
  );
}

export interface ToastAction {
  label: string;
  run(): void;
}

export interface ToastView {
  id: number;
  text: string;
  color: string;
  error?: boolean;
  action?: ToastAction;
  question?: string;
  answers?: ToastAction[];
}

export function FactoryToast({ toast, onDismiss }: { toast: ToastView; onDismiss?(): void }) {
  return (
    <div
      role={toast.error ? 'alert' : 'status'}
      className="fc-toast"
      style={{ '--tone': toast.color } as CSSProperties}
    >
      <i aria-hidden />
      <span>{toast.text}</span>
      {toast.action && (
        <button type="button" className="fc-toast__action" onClick={toast.action.run}>
          {toast.action.label}
        </button>
      )}
      {onDismiss && (
        <button type="button" aria-label="Dismiss notification" onClick={onDismiss}>
          <X aria-hidden strokeWidth={1.75} />
        </button>
      )}
      {toast.answers && (
        <fieldset className="fc-toast__answers">
          <legend>{toast.question}</legend>
          {toast.answers.map(({ label, run }) => (
            <button key={label} type="button" className="fc-chip" onClick={run}>
              {label}
            </button>
          ))}
        </fieldset>
      )}
    </div>
  );
}

export function FactoryBoot() {
  return (
    <div role="status" className="fc-boot">
      BOOTING FACTORY…
    </div>
  );
}

export function SceneHint() {
  return (
    <div className="fc-hint">Drag to rotate · Scroll to zoom · Click a package to inspect</div>
  );
}
