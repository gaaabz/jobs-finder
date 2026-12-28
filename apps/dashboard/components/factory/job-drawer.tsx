'use client';

import type { CvRole } from '@jobs-finder/database';
import { CV_ROLE_LABELS } from '@jobs-finder/database/role-cv';
import { Check, ExternalLink, Flame, Lock, Minus, Plus, Send, Undo2, X } from 'lucide-react';
import { type CSSProperties, useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { SkillDialog } from '@/components/profile/skill-dialog';
import { readJobDescription } from '@/lib/factory/actions';
import type { FactoryJob } from '@/lib/factory/types';
import {
  formatEnumLabel,
  formatLocation,
  formatSalary,
  formatSource,
  formatWorkMode,
} from '@/lib/format';
import { loadSkills } from '@/lib/skills/actions';
import { MAX_SKILL_CHARS, type SkillInput, type SkillsData } from '@/lib/skills/types';
import type { CardInfo } from './factory-state';
import './job-results.css';
import { ago, type StatusView } from './present';

export type Tone = 'good' | 'warn' | 'bad' | 'none';

export function toneOf(score: number | null, threshold: number): Tone {
  if (score === null) return 'none';
  if (score >= threshold) return 'good';
  if (score >= threshold - 12) return 'warn';
  return 'bad';
}

export function statusToneOf(status: StatusView): 'good' | 'bad' | 'applied' | 'live' | 'none' {
  switch (status.group) {
    case 'Good match':
      return 'good';
    case 'Rejected':
      return 'bad';
    case 'Applied':
      return 'applied';
    case 'Discarded':
      return 'none';
    case 'Processing':
      return status.label.startsWith('Queued') || status.label === 'Incoming' ? 'none' : 'live';
  }
}

function Field({
  label,
  children,
  tone,
  mono,
}: {
  label: string;
  children: string;
  tone?: string;
  mono?: boolean;
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={mono ? 'jr-mono' : undefined} data-tone={tone}>
        {children}
      </dd>
    </div>
  );
}

function Bars({ job, threshold }: { job: FactoryJob; threshold: number }) {
  const s = job.score;
  if (!s) return null;
  const axes: [string, number | null][] = [
    ['Skills', s.breakdownSkills],
    ['Experience', s.breakdownExperience],
    ['Remote', s.breakdownRemote],
    ['Salary', s.breakdownSalary],
  ];
  const present = axes.filter((a): a is [string, number] => a[1] !== null);
  return (
    <section aria-labelledby="jr-breakdown">
      <h3 id="jr-breakdown">Score breakdown</h3>
      {present.length === 0 ? (
        <p className="jr-note">No breakdown for this score</p>
      ) : (
        <ul className="jr-bars">
          {present.map(([label, v]) => (
            <li key={label} data-tone={toneOf(v, threshold)}>
              <span>{label}</span>
              <span className="jr-track" aria-hidden>
                <i style={{ '--v': v } as CSSProperties} />
              </span>
              <b className="jr-mono">{v}%</b>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Skills({
  job,
  onRescore,
}: {
  job: FactoryJob;
  onRescore(job: FactoryJob, role: CvRole | null): Promise<void>;
}) {
  const [data, setData] = useState<SkillsData | null>(null);
  const [editing, setEditing] = useState<SkillInput | null>(null);
  const [notice, setNotice] = useState('');
  const [rescorable, setRescorable] = useState(false);
  const [busy, start] = useTransition();

  useEffect(() => {
    let active = true;
    void loadSkills()
      .then((loaded) => active && setData(loaded))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const used = job.score?.cvRole ?? null;
  const saved = (name: string) =>
    data?.skills.find((skill) => skill.name.toLowerCase() === name.trim().toLowerCase());

  function add(name: string) {
    setNotice('');
    setRescorable(false);
    start(async () => {
      const fresh = await loadSkills().catch(() => null);
      if (!fresh) {
        setNotice('Could not open your skills. Try again.');
        return;
      }
      setData(fresh);
      setEditing(
        fresh.skills.find((skill) => skill.name.toLowerCase() === name.trim().toLowerCase()) ?? {
          name: name.slice(0, MAX_SKILL_CHARS),
          roles: used ? [used] : [],
          entry: null,
          detail: null,
        },
      );
    });
  }

  function onSaved(skill: SkillInput) {
    setEditing(null);
    const added = skill.roles.length > 0;
    setNotice(added ? `${skill.name} is now in your CV.` : `${skill.name} is saved for later.`);
    setRescorable(
      (job.status === 'PASSED' || job.status === 'REJECTED') &&
        used !== null &&
        skill.roles.includes(used),
    );
    void loadSkills()
      .then(setData)
      .catch(() => undefined);
  }

  const matching = job.score?.matchingSkills ?? [];
  const missing = job.score?.missingSkills ?? [];
  return (
    <section aria-labelledby="jr-skills">
      <h3 id="jr-skills">Why this job matches</h3>
      <div className="jr-skills">
        <div>
          <h4>Matching skills</h4>
          <ul>
            {matching.map((name) => (
              <li key={name} className="jr-skill jr-skill--ok">
                <Check aria-hidden className="size-[15px]" strokeWidth={2.25} />
                {name}
              </li>
            ))}
            {matching.length === 0 && <li className="jr-note">None detected</li>}
          </ul>
        </div>
        <div>
          <h4>Missing or weak</h4>
          <ul>
            {missing.map((name) => (
              <li key={name} className="jr-skill jr-skill--gap">
                <Minus aria-hidden className="size-[15px]" strokeWidth={2.25} />
                <span className="jr-skill__name">{name}</span>
                <button
                  type="button"
                  className="jr-skill__add"
                  disabled={busy}
                  aria-label={saved(name) ? `Edit ${name}, already added` : `I have ${name}`}
                  title={saved(name) ? 'Already added. Edit it' : 'I have this skill'}
                  onClick={() => add(name)}
                >
                  {saved(name) ? <Check aria-hidden /> : <Plus aria-hidden />}
                </button>
              </li>
            ))}
            {missing.length === 0 && <li className="jr-note">None detected</li>}
          </ul>
        </div>
      </div>
      <button
        type="button"
        className="jr-btn jr-btn--quiet jr-btn--sm jr-skills__other"
        disabled={busy}
        onClick={() => add('')}
      >
        <Plus aria-hidden className="size-[15px]" />
        Add another skill you have
      </button>
      <div role="status" className="jr-skills__notice">
        {notice && <p>{notice}</p>}
        {rescorable && (
          <button
            type="button"
            className="jr-btn jr-btn--sm"
            disabled={busy}
            onClick={() => start(() => onRescore(job, used))}
          >
            Score this job again
          </button>
        )}
      </div>
      {editing && data && (
        <SkillDialog
          data={data}
          initial={editing}
          onClose={() => setEditing(null)}
          onSaved={onSaved}
        />
      )}
    </section>
  );
}

function CvUsed({
  job,
  cvRoles,
  onRescore,
}: {
  job: FactoryJob;
  cvRoles: CvRole[];
  onRescore(job: FactoryJob, role: CvRole | null): Promise<void>;
}) {
  const [saving, startSaving] = useTransition();
  const used = job.score?.cvRole ?? null;
  const editable = job.status === 'PASSED' || job.status === 'REJECTED';
  return (
    <section aria-labelledby="jr-cv">
      <h3 id="jr-cv">CV used</h3>
      <p>
        <strong>{used ? CV_ROLE_LABELS[used] : 'Your profile, without a CV'}</strong>
      </p>
      {job.score?.cvReason && <p className="jr-note">{job.score.cvReason}</p>}
      {editable && cvRoles.length > 0 && (
        <label className="jr-cv__change">
          <span>Score again with</span>
          <select
            className="fc-select"
            value=""
            disabled={saving}
            onChange={({ target }) => {
              const role = cvRoles.find((candidate) => candidate === target.value) ?? null;
              startSaving(() => onRescore(job, role));
            }}
          >
            <option value="" disabled>
              {saving ? 'Queueing…' : 'Choose a CV'}
            </option>
            <option value="auto">Best match</option>
            {cvRoles.map((role) => (
              <option key={role} value={role}>
                {CV_ROLE_LABELS[role]}
              </option>
            ))}
          </select>
        </label>
      )}
    </section>
  );
}

function Description({ jobId }: { jobId: string }) {
  const [text, setText] = useState<string | null>();
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    setFailed(false);
    return readJobDescription(jobId).then(setText, () => setFailed(true));
  }, [jobId]);
  useEffect(() => void load(), [load]);

  return (
    <section aria-labelledby="jr-description" aria-busy={text === undefined && !failed}>
      <h3 id="jr-description">Job description</h3>
      {failed ? (
        <div role="alert" className="jr-note">
          <p>Could not load the description.</p>
          <button type="button" className="jr-btn jr-btn--sm" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : text === undefined ? (
        <p className="jr-note">Loading…</p>
      ) : text ? (
        <p className="jr-description">{text}</p>
      ) : (
        <p className="jr-note">This posting has no description.</p>
      )}
    </section>
  );
}

function Locked({ children }: { children: string }) {
  return (
    <div className="jr-locked">
      <Lock aria-hidden className="size-[15px]" />
      {children}
    </div>
  );
}

function BurnButton({ job, onBurn }: { job: FactoryJob; onBurn(job: FactoryJob): void }) {
  return (
    <button type="button" onClick={() => onBurn(job)} className="jr-btn jr-btn--danger jr-btn--lg">
      <Flame aria-hidden className="size-[15px]" />
      Burn
    </button>
  );
}

function shouldIgnoreEscape(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.isComposing) return true;
  const target = e.target;
  if (target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement && target.type === 'search' && target.value !== '')
    return true;
  return false;
}

export function JobDrawer({
  cvRoles,
  onRescore,
  job,
  card,
  status,
  threshold,
  onClose,
  onApply,
  onAutoApply,
  onDiscard,
  onRestore,
  onBurn,
}: {
  cvRoles: CvRole[];
  onRescore(job: FactoryJob, role: CvRole | null): Promise<void>;
  job: FactoryJob | null;
  card: CardInfo | null;
  status: StatusView;
  threshold: number;
  onClose(): void;
  onApply(job: FactoryJob): void;
  onAutoApply(job: FactoryJob): void;
  onDiscard(job: FactoryJob): void;
  onRestore(job: FactoryJob): void;
  onBurn(job: FactoryJob): void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const focusedFor = useRef<string | null | undefined>(undefined);
  const mounted = useRef(false);
  const jobId = job?.id ?? null;

  useEffect(() => {
    if (focusedFor.current === jobId) return;
    focusedFor.current = jobId;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      !heading.current?.closest('aside')?.contains(active)
    )
      opener.current = active;
    heading.current?.focus({ preventScroll: true });
  }, [jobId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || shouldIgnoreEscape(e)) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => {
        if (mounted.current) return;
        if (document.activeElement && document.activeElement !== document.body) return;
        const origin = opener.current;
        const target =
          origin?.isConnected && !origin.hasAttribute('disabled')
            ? origin
            : document.querySelector<HTMLElement>('[data-jr-list]');
        target?.focus({ preventScroll: true });
      });
    };
  }, []);

  const settled = job !== null && status.group !== 'Processing';
  const score = settled ? (job.score?.score ?? null) : null;
  const tone = toneOf(score, threshold);
  const title = job?.title ?? card?.title ?? 'Job posting';
  const company = job?.company ?? card?.company ?? 'Company not stated';
  const source = job?.source ?? card?.source ?? null;
  const summary = settled && job.score ? (job.score.summary ?? job.score.reason) : null;

  return (
    <aside aria-label="Job detail" className="jr-drawer">
      <div className="jr-drawer__bar">
        <span className="jr-drawer__kicker">Job detail</span>
        <button
          type="button"
          onClick={onClose}
          title="Close"
          aria-label="Close detail"
          className="jr-ibtn"
        >
          <X aria-hidden className="size-[18px]" />
        </button>
      </div>

      <div className="jr-drawer__scroll">
        <header>
          <div className="jr-chip" data-tone={tone}>
            Match <strong className="jr-mono">{score === null ? '—' : `${score}%`}</strong>
            {score === null && <span className="jr-sr">not scored yet</span>}
          </div>
          <h2 ref={heading} tabIndex={-1} className="jr-drawer__title">
            {title}
          </h2>
          <p className="jr-drawer__co">
            {company}
            {source && ` · via ${formatSource(source)}`}
          </p>
        </header>

        <dl className="jr-facts">
          <Field label="Location">{formatLocation(job?.location ?? card?.location ?? null)}</Field>
          <Field label="Salary" mono>
            {job
              ? formatSalary(job.salaryMin, job.salaryMax, job.salaryCurrency)
              : 'Salary not stated'}
          </Field>
          <Field label="Seniority">
            {job?.seniority ? formatEnumLabel(job.seniority) : 'Not stated'}
          </Field>
          <Field label="Work mode">{job ? formatWorkMode(job.workMode) : 'Not stated'}</Field>
          <Field label="Posted">
            {job?.postedAt ? ago(job.postedAt, Date.now()) : 'Not stated'}
          </Field>
          <Field label="Status" tone={statusToneOf(status)}>
            {status.label}
          </Field>
        </dl>

        {settled && job && <Bars job={job} threshold={threshold} />}
        {settled && job && <Skills key={`skills-${job.id}`} job={job} onRescore={onRescore} />}
        {settled && job?.score && (job.score.cvRole || cvRoles.length > 0) && (
          <CvUsed key={`cv-${job.id}`} job={job} cvRoles={cvRoles} onRescore={onRescore} />
        )}

        <section className="jr-summary" aria-labelledby="jr-summary">
          <h3 id="jr-summary">AI summary</h3>
          <p>
            {summary
              ? `“${summary}”`
              : settled
                ? 'This job has no AI verdict yet.'
                : 'Scoring in progress — the AI summary will appear once this package leaves the AI Scoring station.'}
          </p>
          {summary && job?.score && job.score.reason !== summary && <p>{job.score.reason}</p>}
        </section>

        {job && <Description key={`description-${job.id}`} jobId={job.id} />}
      </div>

      <div className="jr-drawer__actions">
        {job?.url && (
          <a
            href={job.url}
            target="_blank"
            rel="noopener noreferrer"
            className="jr-btn jr-btn--lg jr-btn--block"
          >
            <ExternalLink aria-hidden className="size-[15px]" />
            Open posting
            <span className="jr-sr"> (opens in a new tab)</span>
          </a>
        )}
        {job && cvRoles.length > 0 && (job.status === 'PASSED' || job.status === 'REJECTED') && (
          <button
            type="button"
            onClick={() => onAutoApply(job)}
            className="jr-btn jr-btn--primary jr-btn--lg jr-btn--block"
          >
            <Send aria-hidden className="size-[15px]" />
            Apply for me
          </button>
        )}
        {job && job.status === 'PASSED' ? (
          <div className="jr-pair">
            <button
              type="button"
              onClick={() => onDiscard(job)}
              className="jr-btn jr-btn--danger jr-btn--lg"
            >
              Discard
            </button>
            <button type="button" onClick={() => onApply(job)} className="jr-btn jr-btn--lg">
              <Check aria-hidden className="size-[15px]" strokeWidth={2.5} />
              Mark applied
            </button>
          </div>
        ) : job && job.status === 'REJECTED' ? (
          <div className="jr-pair">
            <BurnButton job={job} onBurn={onBurn} />
            <button type="button" onClick={() => onApply(job)} className="jr-btn jr-btn--lg">
              <Check aria-hidden className="size-[15px]" strokeWidth={2.5} />
              Applied anyway
            </button>
          </div>
        ) : job && job.status === 'APPLIED' ? (
          <Locked>Applied · already in Applications</Locked>
        ) : job && job.status === 'DISMISSED' ? (
          <div className="jr-pair">
            <BurnButton job={job} onBurn={onBurn} />
            <button type="button" onClick={() => onRestore(job)} className="jr-btn jr-btn--lg">
              <Undo2 aria-hidden className="size-[15px]" />
              Restore
            </button>
          </div>
        ) : (
          <Locked>Processing — actions unlock after routing</Locked>
        )}
      </div>
    </aside>
  );
}
