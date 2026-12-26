'use client';

import type { SourceName } from '@jobs-finder/database';
import type { BackgroundState } from '@jobs-finder/database/background';
import { MAX_SCHEDULE_TIMES, MAX_SCHEDULES } from '@jobs-finder/database/schedule';
import { ChevronDown, Plus, Trash2, X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useState, useTransition } from 'react';
import { dayAndTime } from '@/components/factory/present';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatRunScope, formatSource } from '@/lib/format';
import type { AutomaticSearchesView } from '@/lib/search/queries';
import { createSchedule, deleteSchedule, updateSchedule } from '@/lib/search/schedule-actions';
import { nextSearch, type SavedSchedule, type ScheduleInput } from '@/lib/search/schedules';
import { describeSchedule, everyHours } from '@/lib/search/times';
import { updateNotifyNewJobs } from '@/lib/settings/actions';
import { SEARCH_CONFIGS } from './source-configs';

declare global {
  interface Window {
    readBackground?: () => Promise<BackgroundState | null>;
    setBackground?: (change: Partial<BackgroundState>) => Promise<BackgroundState | null>;
  }
}

const DAYS = [
  { day: 1, label: 'Mon' },
  { day: 2, label: 'Tue' },
  { day: 3, label: 'Wed' },
  { day: 4, label: 'Thu' },
  { day: 5, label: 'Fri' },
  { day: 6, label: 'Sat' },
  { day: 0, label: 'Sun' },
];

const PRESETS = [
  { hours: 24, label: 'Once a day' },
  { hours: 6, label: 'Every 6 hours' },
  { hours: 3, label: 'Every 3 hours' },
  { hours: 1, label: 'Every hour' },
];

function Check({
  checked,
  disabled,
  onChange,
  label,
  children,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange(checked: boolean): void;
  label: string;
  children?: ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm has-disabled:cursor-default has-disabled:opacity-60">
      <input
        type="checkbox"
        className="mt-0.5 size-4 shrink-0 accent-primary"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        {label}
        {children && <span className="block text-muted-foreground">{children}</span>}
      </span>
    </label>
  );
}

function Times({ times, onChange }: { times: string[]; onChange(times: string[]): void }) {
  const id = useId();
  const [draft, setDraft] = useState('');
  const full = times.length >= MAX_SCHEDULE_TIMES;
  const add = () => {
    if (!draft || full) return;
    onChange([...new Set([...times, draft])].sort());
    setDraft('');
  };
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-2 text-sm font-medium">Times</legend>
      <ul className="flex flex-wrap gap-1.5">
        {times.map((time) => (
          <li key={time} className="fc-time">
            {time}
            <button
              type="button"
              aria-label={`Remove ${time}`}
              title={times.length === 1 ? 'Keep at least one time' : undefined}
              disabled={times.length === 1}
              onClick={() => onChange(times.filter((other) => other !== time))}
            >
              <X aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <label htmlFor={id} className="sr-only">
          New time
        </label>
        <Input
          id={id}
          type="time"
          value={draft}
          disabled={full}
          onChange={(event) => setDraft(event.target.value)}
          className="w-36"
        />
        <Button type="submit" variant="outline" disabled={!draft || full}>
          <Plus aria-hidden strokeWidth={1.75} />
          Add time
        </Button>
      </form>
      <div className="flex flex-wrap items-center gap-1.5">
        {PRESETS.map(({ hours, label }) => (
          <button
            key={hours}
            type="button"
            className="fc-chip"
            onClick={() => onChange(everyHours(hours, times[0] ?? '08:00'))}
          >
            {label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function Background() {
  const [state, setState] = useState<BackgroundState | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    void window.readBackground?.().then(setState, () => undefined);
  }, []);
  if (!state) return null;

  const change = (next: Partial<BackgroundState>) => {
    setError('');
    void window
      .setBackground?.(next)
      .then(setState, () => setError('Could not save this. Try again.'));
  };
  return (
    <section aria-labelledby="schedule-background" className="flex flex-col gap-3">
      <h3 id="schedule-background" className="fc-section">
        While the window is closed
      </h3>
      <p className="text-sm text-muted-foreground">The app can only search while it is running.</p>
      <Check
        label="Keep running when I close the window"
        checked={state.keepRunning}
        onChange={(keepRunning) => change({ keepRunning })}
      >
        Its icon stays next to the clock. Right-click it to quit.
      </Check>
      {state.openAtLogin !== null && (
        <Check
          label="Start with Windows"
          checked={state.openAtLogin}
          disabled={!state.keepRunning}
          onChange={(openAtLogin) => change({ openAtLogin })}
        >
          {state.keepRunning
            ? 'It opens in the background, without a window.'
            : 'Turn on the option above first.'}
        </Check>
      )}
      <p role="alert" className="text-sm text-destructive empty:hidden">
        {error}
      </p>
    </section>
  );
}

function Days({ days, onChange }: { days: number[]; onChange(days: number[]): void }) {
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium">Days</legend>
      <div className="flex flex-wrap gap-1.5">
        {DAYS.map(({ day, label }) => {
          const on = days.includes(day);
          const last = on && days.length === 1;
          return (
            <button
              key={day}
              type="button"
              className="fc-chip"
              aria-pressed={on}
              aria-disabled={last || undefined}
              title={last ? 'Keep at least one day' : undefined}
              onClick={() => {
                if (last) return;
                onChange(on ? days.filter((other) => other !== day) : [...days, day].sort());
              }}
            >
              {label}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

function ScheduleCard({
  schedule,
  ready,
  open,
  onOpen,
  onChange,
  onRemove,
}: {
  schedule: SavedSchedule;
  ready: SourceName[];
  open: boolean;
  onOpen(): void;
  onChange(patch: Partial<ScheduleInput>): void;
  onRemove(): void;
}) {
  const id = useId();
  const { enabled, source, times, days, catchUp } = schedule;
  const scope = formatRunScope(source);
  const next = nextSearch(schedule, ready, new Date());
  const status = !enabled
    ? 'Off'
    : next
      ? `Next ${dayAndTime(next.toISOString())}`
      : source
        ? `${scope} is off or has no saved search`
        : 'No saved search uses a source that is on';
  return (
    <li className="fc-fold" data-off={!enabled || undefined}>
      <div className="fc-fold__head">
        <input
          type="checkbox"
          aria-label={`${scope}, ${describeSchedule(schedule)}`}
          className="size-4 shrink-0 accent-primary"
          checked={enabled}
          onChange={(event) => onChange({ enabled: event.target.checked })}
        />
        <button type="button" aria-expanded={open} aria-controls={id} onClick={onOpen}>
          <span>
            <b>{scope}</b>
            <small>{describeSchedule(schedule)}</small>
          </span>
          <small data-warn={(enabled && !next) || undefined} suppressHydrationWarning>
            {status}
          </small>
          <ChevronDown aria-hidden strokeWidth={1.75} />
        </button>
      </div>
      {open && (
        <div id={id} className="fc-fold__body">
          <div>
            <label htmlFor={`${id}-source`} className="mb-2 block text-sm font-medium">
              Search
            </label>
            <select
              id={`${id}-source`}
              className="fc-select"
              value={source ?? ''}
              onChange={({ target }) => onChange({ source: (target.value || null) as SourceName })}
            >
              <option value="">All the sources that are on</option>
              {SEARCH_CONFIGS.map((config) => (
                <option key={config.source} value={config.source}>
                  Only {formatSource(config.source)}
                </option>
              ))}
            </select>
          </div>
          <Days days={days} onChange={(next) => onChange({ days: next })} />
          <Times times={times} onChange={(next) => onChange({ times: next })} />
          <Check
            label="Catch up on missed searches"
            checked={catchUp}
            onChange={(next) => onChange({ catchUp: next })}
          >
            If the app was closed at that time, it searches once when it opens.
          </Check>
          <Button type="button" variant="outline" className="self-start" onClick={onRemove}>
            <Trash2 aria-hidden strokeWidth={1.75} />
            Delete schedule
          </Button>
        </div>
      )}
    </li>
  );
}

const FAILED = 'Could not save this. Try again.';

export function AutomaticSearches({
  ready,
  ...saved
}: AutomaticSearchesView & { ready: SourceName[] }) {
  const { searchPaused } = saved;
  const [schedules, setSchedules] = useState(saved.schedules);
  const [open, setOpen] = useState<string | null>(null);
  const [notify, setNotify] = useState(saved.notify);
  const [error, setError] = useState('');
  const [saving, startSaving] = useTransition();

  const save = (
    action: () => Promise<{ ok: boolean; message?: string }>,
    undo: () => void = () => undefined,
  ) => {
    setError('');
    startSaving(async () => {
      const result = await action().catch(() => null);
      if (result?.ok) return;
      undo();
      setError(result?.message ?? FAILED);
    });
  };

  const change = (before: SavedSchedule, patch: Partial<ScheduleInput>) => {
    const after = { ...before, ...patch };
    const put = (schedule: SavedSchedule) =>
      setSchedules((all) => all.map((other) => (other.id === schedule.id ? schedule : other)));
    put(after);
    save(
      () => updateSchedule(after),
      () => put(before),
    );
  };

  const add = () =>
    save(async () => {
      const result = await createSchedule();
      if (result.ok) {
        setSchedules((all) => [...all, result.schedule]);
        setOpen(result.schedule.id);
      }
      return result;
    });

  const remove = (id: string) =>
    save(async () => {
      const result = await deleteSchedule(id);
      if (result.ok) setSchedules((all) => all.filter((schedule) => schedule.id !== id));
      return result;
    });

  return (
    <div className="flex flex-col gap-8">
      <section aria-label="Schedules" className="flex flex-col gap-3">
        {schedules.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Nothing searches by itself yet. Add as many schedules as you want, each with its own
            days, times and source.
          </p>
        )}
        {searchPaused && schedules.length > 0 && (
          <p role="status" className="text-sm text-(--fc-warn)">
            Search is paused, so automatic searches are skipped until you resume it.
          </p>
        )}
        {schedules.length > 0 && (
          <ul className="flex flex-col gap-2">
            {schedules.map((schedule) => (
              <ScheduleCard
                key={schedule.id}
                schedule={schedule}
                ready={ready}
                open={open === schedule.id}
                onOpen={() => setOpen((current) => (current === schedule.id ? null : schedule.id))}
                onChange={(patch) => change(schedule, patch)}
                onRemove={() => remove(schedule.id)}
              />
            ))}
          </ul>
        )}
        <Button
          type="button"
          variant={schedules.length === 0 ? 'default' : 'outline'}
          className="self-start"
          disabled={saving || schedules.length >= MAX_SCHEDULES}
          onClick={add}
        >
          <Plus aria-hidden strokeWidth={1.75} />
          Add schedule
        </Button>
        <p role="alert" className="text-sm text-destructive empty:hidden">
          {error}
        </p>
      </section>
      <Check
        label="Tell me when there are new good jobs"
        checked={notify}
        onChange={(next) => {
          setNotify(next);
          save(
            () => updateNotifyNewJobs(next),
            () => setNotify(!next),
          );
        }}
      >
        A Windows notification after any search, only while you are not looking at the app.
      </Check>
      <Background />
    </div>
  );
}
