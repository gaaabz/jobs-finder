'use client';

import type { Seniority, SourceName, WorkMode } from '@jobs-finder/database';
import {
  ArrowDown,
  Check,
  ChevronDown,
  ExternalLink,
  Funnel,
  Search,
  Undo2,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { type CSSProperties, useId, useMemo, useRef, useState } from 'react';
import type { FactoryJob } from '@/lib/factory/types';
import {
  formatEnumLabel,
  formatLocation,
  formatSalary,
  formatSource,
  formatWorkMode,
} from '@/lib/format';
import { searchSettingsHref } from '@/lib/search/links';
import { statusToneOf, toneOf } from './job-drawer';
import './job-results.css';
import { ago, type LiveStage, type StatusGroup, type StatusView, statusOf } from './present';

type Sort = 'score' | 'salary' | 'date';

interface Filters {
  query: string;
  minScore: number;
  workMode: 'All' | WorkMode | 'NONE';
  seniority: 'All' | Seniority;
  source: 'All' | SourceName;
  status: 'All' | StatusGroup;
  date: 'All' | 'hour' | 'today' | 'days3';
}

const DEFAULT_FILTERS: Filters = {
  query: '',
  minScore: 0,
  workMode: 'All',
  seniority: 'All',
  source: 'All',
  status: 'All',
  date: 'All',
};
const SENIORITIES: Seniority[] = [
  'INTERNSHIP',
  'ENTRY_LEVEL',
  'ASSOCIATE',
  'MID_SENIOR',
  'DIRECTOR',
  'EXECUTIVE',
];
const STATUS_OPTIONS = [
  'All',
  'Good match',
  'Rejected',
  'Applied',
  'Processing',
  'Discarded',
] as const;
const SORT_OPTIONS: { value: Sort; label: string }[] = [
  { value: 'score', label: 'Score' },
  { value: 'salary', label: 'Salary' },
  { value: 'date', label: 'Newest' },
];
const SORT_LABELS: Record<Sort, string> = { score: 'Score', salary: 'Salary', date: 'Found' };
const DATE_MINUTES = { hour: 60, today: 1440, days3: 4320 } as const;

function Select<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange(value: T): void;
  className?: string;
}) {
  return (
    <label className={className ? `jr-field ${className}` : 'jr-field'}>
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown aria-hidden className="size-[15px]" />
    </label>
  );
}

const salaryKey = (j: FactoryJob) => j.salaryMax ?? j.salaryMin ?? -1;

export function JobList({
  jobs,
  stages,
  threshold,
  selectedId,
  onOpen,
  onApply,
  onDiscard,
  onRestore,
}: {
  jobs: FactoryJob[];
  stages: Record<string, LiveStage>;
  threshold: number;
  selectedId: string | null;
  onOpen(job: FactoryJob): void;
  onApply(job: FactoryJob): void;
  onDiscard(job: FactoryJob): void;
  onRestore(job: FactoryJob): void;
}) {
  const [f, setF] = useState<Filters>(DEFAULT_FILTERS);
  const [sort, setSort] = useState<Sort>('score');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const root = useRef<HTMLElement>(null);
  const filtersId = useId();
  const set = <K extends keyof Filters>(key: K, value: Filters[K]) =>
    setF((prev) => ({ ...prev, [key]: value }));

  const withStatus = useMemo(
    () =>
      jobs.map((job) => ({
        job,
        status: statusOf(job, stages[job.postingKey]) as StatusView,
      })),
    [jobs, stages],
  );
  const counts = useMemo(() => {
    const tally: Record<(typeof STATUS_OPTIONS)[number], number> = {
      All: 0,
      'Good match': 0,
      Rejected: 0,
      Applied: 0,
      Processing: 0,
      Discarded: 0,
    };
    for (const { status } of withStatus) {
      tally[status.group] += 1;
      if (status.group !== 'Discarded') tally.All += 1;
    }
    return tally;
  }, [withStatus]);
  const rows = useMemo(() => {
    const now = Date.now();
    const needle = f.query.trim().toLowerCase();
    const filtered = withStatus.filter(({ job, status }) => {
      if (
        needle &&
        !job.title.toLowerCase().includes(needle) &&
        !job.company.toLowerCase().includes(needle)
      )
        return false;
      if (f.minScore > 0 && (job.score?.score ?? -1) < f.minScore) return false;
      if (
        f.workMode === 'NONE'
          ? job.workMode !== null
          : f.workMode !== 'All' && job.workMode !== f.workMode
      )
        return false;
      if (f.seniority !== 'All' && job.seniority !== f.seniority) return false;
      if (f.source !== 'All' && job.source !== f.source) return false;
      if (f.status === 'All' ? status.group === 'Discarded' : status.group !== f.status)
        return false;
      if (
        f.date !== 'All' &&
        now - new Date(job.discoveredAt).getTime() > DATE_MINUTES[f.date] * 60000
      )
        return false;
      return true;
    });
    const sorters: Record<Sort, (a: FactoryJob, b: FactoryJob) => number> = {
      score: (a, b) => (b.score?.score ?? -1) - (a.score?.score ?? -1),
      salary: (a, b) => salaryKey(b) - salaryKey(a),
      date: (a, b) => b.discoveredAt.localeCompare(a.discoveredAt),
    };
    return filtered.sort((a, b) => sorters[sort](a.job, b.job));
  }, [withStatus, f, sort]);

  const panelFilters =
    Number(f.minScore > 0) +
    Number(f.workMode !== 'All') +
    Number(f.seniority !== 'All') +
    Number(f.source !== 'All') +
    Number(f.date !== 'All');
  const dirty = panelFilters > 0 || f.query !== '' || f.status !== 'All';

  const act = (job: FactoryJob, run: (job: FactoryJob) => void) => {
    const index = rows.findIndex((r) => r.job.id === job.id);
    const neighbour = rows[index + 1] ?? rows[index - 1];
    run(job);
    requestAnimationFrame(() => {
      const list = root.current;
      if (!list?.isConnected) return;
      const find = (id: string | undefined) =>
        id === undefined
          ? null
          : list.querySelector<HTMLElement>(`[data-jr-open="${CSS.escape(id)}"]`);
      (find(job.id) ?? find(neighbour?.job.id) ?? list).focus({ preventScroll: true });
    });
  };

  const sortHead = (key: Sort, className: string) => (
    <th scope="col" className={className} aria-sort={sort === key ? 'descending' : undefined}>
      <button
        type="button"
        className="jr-sort"
        onClick={() => setSort(key)}
        aria-pressed={sort === key}
      >
        {SORT_LABELS[key]}
        <ArrowDown aria-hidden className="size-[14px]" />
      </button>
    </th>
  );
  const now = Date.now();

  return (
    <section
      ref={root}
      aria-label="Job list"
      tabIndex={-1}
      data-jr-list
      data-docked={selectedId !== null}
      className="jr-list"
    >
      <div className="jr-head">
        <h2 className="jr-title">Jobs</h2>
        <p className="jr-sub">
          <span className="jr-count jr-mono">
            <b>{rows.length}</b> of {counts[f.status === 'Discarded' ? 'Discarded' : 'All']} jobs
            loaded
          </span>
          {dirty && (
            <button
              type="button"
              onClick={() => setF(DEFAULT_FILTERS)}
              className="jr-btn jr-btn--quiet jr-btn--sm"
            >
              Reset filters
            </button>
          )}
        </p>
      </div>

      <search aria-label="Find jobs" className="jr-toolbar">
        <div className="jr-search">
          <label className="jr-sr" htmlFor={`${filtersId}-q`}>
            Search title or company
          </label>
          <Search aria-hidden className="size-[18px]" />
          <input
            id={`${filtersId}-q`}
            type="search"
            className="jr-input"
            placeholder="Search title or company"
            autoComplete="off"
            enterKeyHint="search"
            value={f.query}
            onChange={(e) => set('query', e.target.value)}
          />
        </div>
        <div className="jr-status-wrap">
          <fieldset className="jr-seg">
            <legend className="jr-sr">Status</legend>
            {STATUS_OPTIONS.map((s) => (
              <button
                key={s}
                type="button"
                className="jr-seg__btn"
                aria-pressed={f.status === s}
                onClick={() => set('status', s)}
              >
                {s}
                <span className="jr-seg__n jr-mono">{counts[s]}</span>
              </button>
            ))}
          </fieldset>
        </div>
        <span className="jr-toolbar__gap" aria-hidden />
        <button
          type="button"
          className="jr-btn jr-filters-toggle"
          aria-expanded={filtersOpen}
          aria-controls={filtersId}
          onClick={() => setFiltersOpen((open) => !open)}
        >
          <Funnel aria-hidden className="size-[16px]" />
          Filters
          {panelFilters > 0 && (
            <span className="jr-badge jr-mono">
              {panelFilters}
              <span className="jr-sr"> active</span>
            </span>
          )}
        </button>
        <Select<Sort>
          className="jr-field--sort"
          label="Sort"
          value={sort}
          onChange={setSort}
          options={SORT_OPTIONS}
        />
        <div id={filtersId} className="jr-filters" data-open={filtersOpen}>
          <label className="jr-field jr-field--range">
            <span>Min score</span>
            <input
              type="range"
              min={0}
              max={95}
              step={5}
              value={f.minScore}
              onChange={(e) => set('minScore', Number(e.target.value))}
            />
            <output className="jr-mono">{f.minScore}%</output>
          </label>
          <Select
            label="Work mode"
            value={f.workMode}
            onChange={(v) => set('workMode', v)}
            options={[
              { value: 'All', label: 'All' },
              { value: 'REMOTE', label: 'Remote' },
              { value: 'HYBRID', label: 'Hybrid' },
              { value: 'ONSITE', label: 'On-site' },
              { value: 'NONE', label: 'Not stated' },
            ]}
          />
          <Select
            label="Seniority"
            value={f.seniority}
            onChange={(v) => set('seniority', v)}
            options={[
              { value: 'All', label: 'All' },
              ...SENIORITIES.map((s) => ({ value: s, label: formatEnumLabel(s) })),
            ]}
          />
          <Select
            label="Source"
            value={f.source}
            onChange={(v) => set('source', v)}
            options={[
              { value: 'All', label: 'All' },
              { value: 'LINKEDIN', label: 'LinkedIn' },
              { value: 'SOMEWHERE', label: 'Somewhere' },
              { value: 'GETONBOARD', label: 'Get on Board' },
              { value: 'ATS', label: 'ATS boards' },
              { value: 'HOWDY', label: 'Howdy' },
              { value: 'STRIDER', label: 'Strider' },
            ]}
          />
          <Select
            label="Discovered"
            value={f.date}
            onChange={(v) => set('date', v)}
            options={[
              { value: 'All', label: 'All' },
              { value: 'hour', label: 'Last hour' },
              { value: 'today', label: 'Today' },
              { value: 'days3', label: 'Last 3 days' },
            ]}
          />
        </div>
      </search>

      <div className="jr-scroll">
        <table className="jr-table" aria-label="Jobs">
          <thead>
            <tr>
              {sortHead('score', 'jr-h-score')}
              <th scope="col" className="jr-h-role">
                Role
              </th>
              <th scope="col" className="jr-h-loc">
                Location
              </th>
              {sortHead('salary', 'jr-h-salary')}
              <th scope="col" className="jr-h-level">
                Level
              </th>
              <th scope="col" className="jr-h-source">
                Source
              </th>
              <th scope="col" className="jr-h-status">
                Status
              </th>
              {sortHead('date', 'jr-h-found')}
              <th scope="col" className="jr-h-actions">
                <span className="jr-sr">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ job, status }) => {
              const settled = status.group !== 'Processing';
              const score = settled ? (job.score?.score ?? null) : null;
              const found = ago(job.discoveredAt, now);
              const location = formatLocation(job.location);
              const canDiscard = job.status === 'PASSED';
              const canApply = job.status === 'PASSED' || job.status === 'REJECTED';
              return (
                <tr
                  key={job.id}
                  data-tone={toneOf(score, threshold)}
                  aria-current={job.id === selectedId ? 'true' : undefined}
                >
                  <td className="jr-c-score">
                    <span className="jr-score jr-mono">
                      {score === null ? (
                        <>
                          <span aria-hidden>—</span>
                          <span className="jr-sr">Not scored</span>
                        </>
                      ) : (
                        `${score}%`
                      )}
                    </span>
                    {score !== null && (
                      <span className="jr-meter" aria-hidden>
                        <i style={{ '--v': score } as CSSProperties} />
                      </span>
                    )}
                  </td>
                  <td className="jr-c-role">
                    <button
                      type="button"
                      className="jr-open"
                      data-jr-open={job.id}
                      aria-label={`Open ${job.title}, ${job.company}`}
                      onClick={() => onOpen(job)}
                    >
                      {job.title}
                    </button>
                    <span className="jr-cell-sub">
                      {job.company}
                      <span className="jr-inline-loc">
                        {' · '}
                        {location}
                        {job.workMode && ` · ${formatWorkMode(job.workMode)}`}
                      </span>
                    </span>
                  </td>
                  <td className="jr-c-loc">
                    {location}
                    {job.workMode && (
                      <span className="jr-cell-sub">{formatWorkMode(job.workMode)}</span>
                    )}
                  </td>
                  <td className="jr-c-salary jr-mono">
                    {formatSalary(job.salaryMin, job.salaryMax, job.salaryCurrency)}
                  </td>
                  <td className="jr-c-level">
                    {job.seniority ? formatEnumLabel(job.seniority) : 'Not stated'}
                  </td>
                  <td className="jr-c-source">
                    {job.source ? formatSource(job.source) : 'Not stated'}
                  </td>
                  <td className="jr-c-status">
                    <span className="jr-status" data-tone={statusToneOf(status)}>
                      <span aria-hidden className="jr-dot" />
                      {status.label}
                    </span>
                    <span className="jr-status-found">Found {found}</span>
                  </td>
                  <td className="jr-c-found jr-mono">{found}</td>
                  <td className="jr-c-actions">
                    {job.url ? (
                      <a
                        href={job.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="jr-ibtn"
                        title="Open posting"
                        aria-label={`Open posting for ${job.title} in a new tab`}
                      >
                        <ExternalLink aria-hidden className="size-[16px]" />
                      </a>
                    ) : (
                      <span aria-hidden className="jr-slot" />
                    )}
                    {canDiscard ? (
                      <button
                        type="button"
                        className="jr-ibtn jr-ibtn--discard"
                        title="Discard"
                        aria-label={`Discard ${job.title}`}
                        onClick={() => act(job, onDiscard)}
                      >
                        <X aria-hidden className="size-[16px]" />
                      </button>
                    ) : job.status === 'DISMISSED' ? (
                      <button
                        type="button"
                        className="jr-ibtn"
                        title="Restore"
                        aria-label={`Restore ${job.title}`}
                        onClick={() => act(job, onRestore)}
                      >
                        <Undo2 aria-hidden className="size-[16px]" />
                      </button>
                    ) : (
                      <span aria-hidden className="jr-slot" />
                    )}
                    {canApply ? (
                      <button
                        type="button"
                        className="jr-ibtn jr-ibtn--apply"
                        title={job.status === 'REJECTED' ? 'Applied anyway' : 'Mark applied'}
                        aria-label={
                          job.status === 'REJECTED'
                            ? `Mark ${job.title} as applied anyway`
                            : `Mark ${job.title} as applied`
                        }
                        onClick={() => act(job, onApply)}
                      >
                        <Check aria-hidden className="size-[16px]" strokeWidth={2.25} />
                      </button>
                    ) : (
                      <span aria-hidden className="jr-slot" />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && (
          <div className="jr-empty">
            <h3>{jobs.length === 0 ? 'No jobs yet' : 'No jobs match these filters'}</h3>
            <p>
              {jobs.length === 0
                ? 'Jobs appear here as the pipeline finds and scores them.'
                : 'Loosen the search or a filter to see more of the loaded jobs.'}
            </p>
            {jobs.length === 0 && (
              <Link href={searchSettingsHref()} className="jr-btn">
                Search settings
              </Link>
            )}
            {dirty && (
              <button type="button" className="jr-btn" onClick={() => setF(DEFAULT_FILTERS)}>
                Reset filters
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
