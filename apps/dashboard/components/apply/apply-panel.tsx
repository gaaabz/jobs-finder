'use client';

import type { ApplicationStatus } from '@jobs-finder/database';
import {
  ArrowLeft,
  BellRing,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  List,
  Maximize2,
  Minimize2,
  PanelRight,
  PictureInPicture2,
  RotateCw,
  X,
} from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { Disclosure } from '@/components/factory/disclosure';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import {
  answerQuestion,
  approveApplication,
  cancelApplication,
  confirmApplication,
  forgetAnswer,
  setAnswersFile,
  setAutoApply,
  startApplication,
} from '@/lib/apply/actions';
import { inTabOrder, needsUser, type OpenQuestion, openQuestions } from '@/lib/apply/dock';
import type { ApplicationsView, ApplicationView } from '@/lib/apply/types';
import type { ActionResult } from '@/lib/jobs/actions';
import { cn } from '@/lib/utils';
import type { Applications } from './use-applications';
import './apply-panel.css';

declare global {
  interface Window {
    pathOfFile?: (file: File) => string;
    placeApplyBrowser?: (
      place: {
        attemptId: string;
        x: number;
        y: number;
        width: number;
        height: number;
        covered: boolean;
      } | null,
    ) => void;
    applyBrowserFrame?: (attemptId: string) => Promise<BrowserFrame | null>;
    navigateApplyBrowser?: (action: 'back' | 'reload') => void;
  }
}

interface BrowserFrame {
  url: string;
  image: string | null;
}

const FRAME_MS = 1_000;
const PLACE_MS = 120;
const KEY_STEP = 40;

const STATUS: Record<ApplicationStatus, { label: string; tone: 'wait' | 'live' | 'good' | 'bad' }> =
  {
    QUEUED: { label: 'Waiting its turn', tone: 'live' },
    FILLING: { label: 'Filling in', tone: 'live' },
    NEEDS_LINK: { label: 'Needs the company page', tone: 'wait' },
    NEEDS_REVIEW: { label: 'Needs you', tone: 'wait' },
    APPROVED: { label: 'Sending', tone: 'live' },
    SUBMITTING: { label: 'Sending', tone: 'live' },
    SUBMITTED: { label: 'Sent', tone: 'good' },
    UNCERTAIN: { label: 'Was it sent?', tone: 'wait' },
    FAILED: { label: 'Could not apply', tone: 'bad' },
    CANCELLED: { label: 'Stopped', tone: 'bad' },
  };

const ORDER: ApplicationStatus[] = [
  'NEEDS_REVIEW',
  'UNCERTAIN',
  'SUBMITTING',
  'APPROVED',
  'FILLING',
  'QUEUED',
  'NEEDS_LINK',
  'FAILED',
  'SUBMITTED',
];

const STOPPABLE = new Set<ApplicationStatus>([
  'QUEUED',
  'FILLING',
  'NEEDS_LINK',
  'NEEDS_REVIEW',
  'FAILED',
]);

function useBrowserFrame(attemptId: string | null): BrowserFrame | null {
  const [frame, setFrame] = useState<BrowserFrame | null>(null);

  useEffect(() => {
    setFrame(null);
    if (attemptId === null) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      const next = await window.applyBrowserFrame?.(attemptId).catch(() => null);
      if (!active) return;
      if (next) setFrame((last) => ({ url: next.url, image: next.image ?? last?.image ?? null }));
      timer = setTimeout(() => void read(), FRAME_MS);
    };
    void read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [attemptId]);

  return frame;
}

function isCovered(slot: HTMLElement, box: DOMRect): boolean {
  return [0.03, 0.5, 0.97].some((across) =>
    [0.03, 0.5, 0.97].some((down) => {
      const top = document.elementFromPoint(box.x + box.width * across, box.y + box.height * down);
      return top !== null && !slot.contains(top);
    }),
  );
}

function BrowserSlot({ attemptId, moving }: { attemptId: string; moving: boolean }) {
  const slot = useRef<HTMLDivElement>(null);
  const frame = useBrowserFrame(attemptId);

  useEffect(() => {
    let last = '';
    const place = () => {
      const box = slot.current?.getBoundingClientRect();
      if (!slot.current || !box) return;
      const next = {
        attemptId,
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        covered: moving || isCovered(slot.current, box),
      };
      const key = JSON.stringify(next);
      if (key === last) return;
      last = key;
      window.placeApplyBrowser?.(next);
    };
    place();
    const timer = setInterval(place, PLACE_MS);
    return () => clearInterval(timer);
  }, [attemptId, moving]);

  useEffect(() => () => window.placeApplyBrowser?.(null), []);

  return (
    <div className="ap-web">
      <div className="ap-url">
        <button
          type="button"
          className="ap-tool"
          aria-label="Back"
          onClick={() => window.navigateApplyBrowser?.('back')}
        >
          <ArrowLeft aria-hidden />
        </button>
        <button
          type="button"
          className="ap-tool"
          aria-label="Reload the page"
          onClick={() => window.navigateApplyBrowser?.('reload')}
        >
          <RotateCw aria-hidden />
        </button>
        <span className="ap-url__text" title={frame?.url}>
          {frame?.url ?? 'Opening the page'}
        </span>
      </div>
      <div ref={slot} className="ap-browser">
        {frame?.image ? (
          // biome-ignore lint/performance/noImgElement: a live data URL has nothing to optimize.
          <img src={frame.image} alt="" draggable={false} />
        ) : (
          <>
            <Spinner /> Opening the page
          </>
        )}
      </div>
    </div>
  );
}

interface ItemProps {
  item: ApplicationView;
  busy: boolean;
  run(action: () => Promise<ActionResult>): void;
}

function Actions({ item, busy, run }: ItemProps) {
  const { status, browserOpen } = item;
  return (
    <div className="ap-actions">
      {STOPPABLE.has(status) && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => run(() => cancelApplication(item.id))}
        >
          {status === 'FAILED' ? 'Remove' : 'Stop'}
        </Button>
      )}
      {status === 'NEEDS_REVIEW' && browserOpen && (
        <Button disabled={busy} onClick={() => run(() => approveApplication(item.id))}>
          {item.readyToSend ? 'Looks good, send it' : 'Continue'}
        </Button>
      )}
      {(status === 'NEEDS_REVIEW' || status === 'NEEDS_LINK') && !browserOpen && (
        <Button disabled={busy} onClick={() => run(() => startApplication(item.jobId))}>
          {status === 'NEEDS_LINK' ? 'Open LinkedIn' : 'Open the form'}
        </Button>
      )}
      {status === 'FAILED' && (
        <Button disabled={busy} onClick={() => run(() => startApplication(item.jobId))}>
          Try again
        </Button>
      )}
      {status === 'UNCERTAIN' && (
        <>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => run(() => startApplication(item.jobId))}
          >
            No, open it again
          </Button>
          <Button disabled={busy} onClick={() => run(() => confirmApplication(item.id))}>
            Yes, it was sent
          </Button>
        </>
      )}
    </div>
  );
}

const FEW_OPTIONS = 8;

function AnswerForm({
  field,
  busy,
  onAnswer,
}: {
  field: OpenQuestion;
  busy: boolean;
  onAnswer(value: string): void;
}) {
  const { kind, options } = field.ask;
  const [value, setValue] = useState(field.value);
  const chosen = value.split('\n').filter(Boolean);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (value.trim()) onAnswer(value);
  };

  if (kind === 'checkbox' || (kind === 'choice' && options.length <= FEW_OPTIONS))
    return (
      <div className="ap-options">
        {(kind === 'checkbox' ? ['Yes'] : options).map((option) => (
          <Button
            key={option}
            variant={option === field.value ? 'default' : 'outline'}
            disabled={busy}
            onClick={() => onAnswer(option)}
          >
            {option}
          </Button>
        ))}
      </div>
    );

  return (
    <form className="ap-answer" data-kind={kind} onSubmit={submit}>
      {kind === 'choices' ? (
        <div className="ap-options">
          {options.map((option) => (
            <label key={option} className="ap-check">
              <input
                type="checkbox"
                checked={chosen.includes(option)}
                onChange={(event) =>
                  setValue(
                    options
                      .filter((entry) =>
                        entry === option ? event.target.checked : chosen.includes(entry),
                      )
                      .join('\n'),
                  )
                }
              />
              {option}
            </label>
          ))}
        </div>
      ) : kind === 'choice' ? (
        <select
          aria-label={field.label}
          className="ap-select"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        >
          <option value="">Choose</option>
          {options.map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
      ) : kind === 'textarea' ? (
        <Textarea
          aria-label={field.label}
          rows={4}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      ) : (
        <Input
          type={kind === 'date' ? 'date' : 'text'}
          aria-label={field.label}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      )}
      <Button type="submit" disabled={busy || !value.trim()}>
        {field.source === 'draft' && value === field.value ? 'Looks right' : 'Save and fill in'}
      </Button>
    </form>
  );
}

function Questions({ item }: { item: ApplicationView }) {
  const [sent, setSent] = useState<ReadonlyMap<string, number>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [folded, setFolded] = useState(false);
  const [skipped, setSkipped] = useState(0);
  const open = openQuestions(item, sent);
  const at = open.length > 0 ? skipped % open.length : 0;
  const field = open[at];
  if (!field) return null;

  const answer = async (value: string) => {
    setBusy(true);
    setError(null);
    const { id, refused } = field.ask;
    const result = await answerQuestion(item.id, id, value).catch(() => null);
    if (result?.ok) {
      setSent((before) => new Map(before).set(id, refused));
      setSkipped(at);
    } else setError(result?.message ?? 'Could not reach the app. Try again.');
    setBusy(false);
  };

  return (
    <section className="ap-ask" aria-label="Questions from the page">
      <header className="ap-ask__head">
        <span role="status">
          {open.length === 1
            ? 'One question from the page'
            : `${open.length} questions from the page`}
        </span>
        {open.length > 1 && !folded && (
          <Button size="sm" variant="ghost" onClick={() => setSkipped(at + 1)}>
            Next question
          </Button>
        )}
        <Tool
          label={folded ? 'Show the question' : 'Hide the question'}
          onClick={() => setFolded(!folded)}
        >
          {folded ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
        </Tool>
      </header>
      {!folded && (
        <div
          key={`${field.ask.id}-${field.ask.refused}`}
          className="ap-ask__body"
          data-motion="live"
        >
          <h4>{field.label.replace(/\s*[*✱]/g, '')}</h4>
          {field.ask.refused > 0 && (
            <p role="alert" className="ap-ask__note" data-tone="bad">
              The page did not take that answer. Try it another way, or write it in the page.
            </p>
          )}
          {field.source === 'draft' && (
            <p className="ap-ask__note">I wrote this for you. Keep it or change it.</p>
          )}
          {error && (
            <p role="alert" className="ap-ask__note" data-tone="bad">
              {error}
            </p>
          )}
          <AnswerForm field={field} busy={busy} onAnswer={(value) => void answer(value)} />
        </div>
      )}
    </section>
  );
}

function Detail({ item, busy, run, moving }: ItemProps & { moving: boolean }) {
  const { status, browserOpen } = item;
  return (
    <section className="ap-detail" aria-label={`${item.title}, ${item.company}`}>
      <header className="ap-detail__head">
        <div className="ap-detail__text">
          <h3>{item.title}</h3>
          <p className="ap-muted">{item.company}</p>
          <p role="status" className="ap-message" data-tone={STATUS[status].tone}>
            <b>{STATUS[status].label}.</b> {item.confirmation ?? item.message}
          </p>
        </div>
        <Actions item={item} busy={busy} run={run} />
      </header>
      {browserOpen ? (
        <>
          <BrowserSlot attemptId={item.id} moving={moving} />
          <Questions item={item} />
        </>
      ) : (
        <dl className="ap-fields">
          {item.fields
            .filter((field) => field.value)
            .map((field) => (
              <div key={field.label}>
                <dt>{field.label}</dt>
                <dd>{field.value}</dd>
              </div>
            ))}
        </dl>
      )}
    </section>
  );
}

function Overview({
  view,
  busy,
  run,
  onOpen,
}: {
  view: ApplicationsView;
  busy: boolean;
  run: ItemProps['run'];
  onOpen(id: string): void;
}) {
  const items = view.items.toSorted((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
  return (
    <div className="ap-side">
      <label className="ap-auto">
        <input
          type="checkbox"
          checked={view.autoApply}
          disabled={busy}
          onChange={(event) => {
            const on = event.target.checked;
            run(() => setAutoApply(on));
          }}
        />
        <span>
          Apply to good jobs by itself
          <small>It sends only with answers from your CV or approved by you.</small>
        </span>
      </label>
      <div className="ap-notes">
        <label>
          <span>{view.answersFile ? 'Answers file' : 'Use a file with your answers'}</span>
          <input
            type="file"
            accept=".md,.txt"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              const path = file && window.pathOfFile?.(file);
              if (path) run(() => setAnswersFile(path));
            }}
          />
        </label>
        {view.answersFile ? (
          <p>
            <b title={view.answersFile}>{view.answersFile.split(/[\\/]/).at(-1)}</b>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => run(() => setAnswersFile(null))}
            >
              Stop using it
            </Button>
          </p>
        ) : (
          <small>For example a note with your salary, visa and years per technology.</small>
        )}
      </div>
      <ul className="ap-list">
        {items.map((entry) => (
          <li key={entry.id}>
            <button type="button" data-motion="control" onClick={() => onOpen(entry.id)}>
              <span className="ap-list__text">
                <b>{entry.title}</b>
                <span>{entry.company}</span>
                <span className="ap-status" data-tone={STATUS[entry.status].tone}>
                  {STATUS[entry.status].label}
                </span>
              </span>
              <ChevronRight aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {view.answers.length > 0 && (
        <Disclosure summary={<>Saved answers ({view.answers.length})</>}>
          <ul className="ap-answers">
            {view.answers.map((answer) => (
              <li key={answer.id}>
                <span>{answer.question}</span>
                <b>{answer.answer}</b>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  aria-label={`Forget the answer to ${answer.question}`}
                  onClick={() => run(() => forgetAnswer(answer.id))}
                >
                  Forget
                </Button>
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
      {items.length === 0 && <p className="ap-empty">Open a job and press “Apply for me”.</p>}
    </div>
  );
}

function useRun(refresh: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (action: () => Promise<ActionResult>) => {
    setBusy(true);
    setError(null);
    void action()
      .catch(() => null)
      .then(async (result) => {
        if (!result) setError('Could not reach the app. Try again.');
        else if (!result.ok) setError(result.message);
        await refresh();
        setBusy(false);
      });
  };
  return { busy, error, run };
}

function Tool({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <button type="button" className="ap-tool" aria-label={label} title={label} onClick={onClick}>
      {children}
    </button>
  );
}

export function ApplySidebar({ apps }: { apps: Applications }) {
  const { view, active, chosen, open, width, resize, setMode, refresh } = apps;
  const { busy, error, run } = useRun(refresh);
  const [moving, setMoving] = useState(false);
  const [wide, setWide] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const item = view?.items.find((entry) => entry.id === chosen) ?? null;
  const tabs = inTabOrder(
    item && !active.some((entry) => entry.id === item.id) ? [item, ...active] : active,
  );
  const strip = useRef<HTMLElement>(null);

  useEffect(() => panel.current?.focus({ preventScroll: true }), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the chosen tab decides when to scroll.
  useEffect(() => {
    strip.current?.querySelector('[aria-current]')?.scrollIntoView({ inline: 'nearest' });
  }, [item?.id]);

  return (
    <aside
      ref={panel}
      aria-label="Applications"
      tabIndex={-1}
      className={cn('dark ap-dock', wide && 'ap-dock--wide')}
      style={{ width: wide ? undefined : width }}
    >
      {!wide && (
        // biome-ignore lint/a11y/useSemanticElements: a focusable splitter has no HTML element.
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Panel width"
          aria-valuenow={width}
          tabIndex={0}
          className="ap-resize"
          data-moving={moving}
          onPointerDown={(event) => {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            setMoving(true);
          }}
          onPointerMove={(event) => {
            if (moving) resize(window.innerWidth - event.clientX);
          }}
          onLostPointerCapture={() => setMoving(false)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') resize(width + KEY_STEP);
            if (event.key === 'ArrowRight') resize(width - KEY_STEP);
          }}
        />
      )}
      <header className="ap-bar">
        <nav
          ref={strip}
          aria-label="Applications in progress"
          className="ap-tabs"
          onWheel={(event) => {
            event.currentTarget.scrollLeft += event.deltaY;
          }}
        >
          <button
            type="button"
            className="ap-tab"
            aria-current={item === null ? 'true' : undefined}
            onClick={() => open(null)}
          >
            <List aria-hidden />
            <span>All applications</span>
          </button>
          {tabs.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className="ap-tab"
              aria-current={entry.id === item?.id ? 'true' : undefined}
              title={`${entry.title}, ${entry.company}`}
              onClick={() => open(entry.id)}
            >
              {needsUser(entry) ? (
                <BellRing aria-hidden data-motion="live" className="ap-bell" />
              ) : (
                <i aria-hidden className="ap-dot" data-tone={STATUS[entry.status].tone} />
              )}
              <span>{entry.title}</span>
            </button>
          ))}
        </nav>
        <div className="ap-tools">
          <Tool
            label={wide ? 'Restore the panel' : 'Fill the window'}
            onClick={() => setWide(!wide)}
          >
            {wide ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
          </Tool>
          <Tool label="Show as a floating preview" onClick={() => setMode('preview')}>
            <PictureInPicture2 aria-hidden />
          </Tool>
          <Tool label="Close the panel" onClick={() => setMode('closed')}>
            <X aria-hidden />
          </Tool>
        </div>
      </header>
      {error && (
        <p role="alert" className="ap-error">
          {error}
        </p>
      )}
      {item ? (
        <Detail key={item.id} item={item} busy={busy} run={run} moving={moving} />
      ) : (
        view && <Overview view={view} busy={busy} run={run} onOpen={open} />
      )}
    </aside>
  );
}

export function ApplyPreview({ apps }: { apps: Applications }) {
  const { active, open, setMode, refresh } = apps;
  const { busy, error, run } = useRun(refresh);
  const item = active[0];
  const frame = useBrowserFrame(item?.browserOpen ? item.id : null);
  if (!item) return null;
  const waiting = needsUser(item);
  return (
    <section
      aria-label={`Browser preview: ${item.title}, ${item.company}`}
      className="ap-float"
      data-motion="live"
      data-waiting={waiting}
    >
      <div className="ap-float__screen">
        {frame?.image ? (
          // biome-ignore lint/performance/noImgElement: a live data URL has nothing to optimize.
          <img src={frame.image} alt="" draggable={false} />
        ) : (
          <span>{item.browserOpen ? 'Opening the page' : STATUS[item.status].label}</span>
        )}
        <div className="ap-float__hover">
          <Button onClick={() => open(item.id)}>
            <PanelRight aria-hidden />
            Open in sidebar
          </Button>
          <Button variant="outline" onClick={() => setMode('closed')}>
            <X aria-hidden />
            Close
          </Button>
        </div>
      </div>
      <div className="ap-float__info">
        <p className="ap-float__title">
          {waiting && <BellRing aria-hidden data-motion="live" className="ap-bell" />}
          <b>{item.title}</b>
          {active.length > 1 && <span>+{active.length - 1}</span>}
        </p>
        <p role="status" className="ap-message" data-tone={STATUS[item.status].tone}>
          <b>{waiting ? 'The browser needs you.' : `${STATUS[item.status].label}.`}</b>{' '}
          {error ?? item.message ?? item.company}
        </p>
        {waiting && (
          <Button
            disabled={busy}
            onClick={() => {
              if (!item.browserOpen && item.status !== 'UNCERTAIN')
                run(() => startApplication(item.jobId));
              open(item.id);
            }}
          >
            Open the browser
          </Button>
        )}
      </div>
    </section>
  );
}

export function ApplyToggle({ apps }: { apps: Applications }) {
  const { active, waiting, mode, open, setMode } = apps;
  const shown = mode === 'sidebar';
  return (
    <button
      type="button"
      className="fc-btn ap-toggle"
      data-motion="live"
      data-waiting={waiting > 0}
      aria-pressed={shown}
      onClick={() => (shown ? setMode('closed') : open(active[0]?.id ?? null))}
    >
      {waiting > 0 ? (
        <BellRing aria-hidden data-motion="live" className="ap-bell" />
      ) : (
        <PanelRight aria-hidden strokeWidth={1.75} />
      )}
      <span className="fc-btn__label">{waiting > 0 ? 'Browser needs you' : 'Browser'}</span>
      {active.length > 0 && <span className="fc-count">{active.length}</span>}
    </button>
  );
}
