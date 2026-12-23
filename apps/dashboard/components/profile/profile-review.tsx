'use client';

import type { DistilledSkill, ProfileProposal } from '@jobs-finder/database';
import { Check, CircleAlert, Eraser, FileText, Undo2 } from 'lucide-react';
import { useState, useTransition } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { formatWorkMode } from '@/lib/format';
import { acceptImport, discardImport } from '@/lib/profile/actions';
import {
  canClear,
  EMPTY_PROFILE,
  FIELDS,
  type FieldKey,
  initialDraft,
  mergeProposal,
  PREFERENCE_FIELDS,
  sameField,
  summarizeMerge,
} from '@/lib/profile/merge';
import { CANDIDATE_LEVEL_LABELS } from '@/lib/profile/types';
import { cn } from '@/lib/utils';
import {
  LevelSelect,
  SalaryInput,
  SkillDepthEditor,
  SkillGroupsEditor,
  toGroups,
  toRecord,
  WorkModesToggle,
} from './editors';
import { ChipList, NumberInput, Textarea, TextList } from './fields';

type RowStatus = 'changed' | 'kept' | 'cleared' | 'new';

const GRID = 'md:grid md:grid-cols-[9rem_minmax(0,1fr)_minmax(0,1.5fr)] md:gap-4';

function Empty({ children = 'Not stated' }: { children?: string }) {
  return <span className="italic text-muted-foreground/70">{children}</span>;
}

function showText(value: string | number | null) {
  return value === null || value === '' ? <Empty /> : String(value);
}

function showList(value: string[]) {
  return value.length === 0 ? <Empty>None</Empty> : value.join(', ');
}

function showSkill(skill: DistilledSkill): string {
  const years = skill.years === null ? '' : ` · ${skill.years} y`;
  return `${skill.name}${years} · ${skill.level}`;
}

function show(key: FieldKey, profile: ProfileProposal): React.ReactNode {
  const d = profile.distilled;
  switch (key) {
    case 'name':
      return showText(profile.name);
    case 'summary':
      return showText(profile.summary);
    case 'yearsExperience':
      return showText(profile.yearsExperience);
    case 'seniority':
      return d.seniority === null ? <Empty /> : CANDIDATE_LEVEL_LABELS[d.seniority];
    case 'preferredRoles':
      return showList(profile.preferredRoles);
    case 'preferredLocations':
      return showList(profile.preferredLocations);
    case 'workModes':
      return showList(profile.workModes.map((mode) => formatWorkMode(mode)));
    case 'languages':
      return showList(profile.languages);
    case 'salary':
      return profile.salaryMin === null ? (
        <Empty />
      ) : (
        `${profile.salaryCurrency ?? ''} ${profile.salaryMin.toLocaleString('en-US')}`.trim()
      );
    case 'skills': {
      const entries = Object.entries(profile.skills);
      if (entries.length === 0) return <Empty>None</Empty>;
      return (
        <ul className="space-y-1">
          {entries.map(([category, names]) => (
            <li key={category}>
              <span className="text-foreground">{category}:</span> {names.join(', ')}
            </li>
          ))}
        </ul>
      );
    }
    case 'skillDepth':
      if (d.skills.length === 0) return <Empty>None</Empty>;
      return (
        <ul className="space-y-0.5">
          {d.skills.map((skill) => (
            <li key={skill.name}>{showSkill(skill)}</li>
          ))}
        </ul>
      );
    case 'highlights':
      if (d.highlights.length === 0) return <Empty>None</Empty>;
      return (
        <ul className="list-disc space-y-0.5 pl-4">
          {d.highlights.map((highlight) => (
            <li key={highlight}>{highlight}</li>
          ))}
        </ul>
      );
    case 'fundamentals':
      return showList(d.fundamentals);
    case 'domains':
      return showList(d.domains);
    case 'leadership':
      return showText(d.leadership);
  }
}

const STATUS_BADGE: Partial<Record<RowStatus, React.ReactNode>> = {
  changed: <Badge variant="outline">Changed</Badge>,
  cleared: <Badge variant="destructive">Cleared</Badge>,
};

interface RowContext {
  current: ProfileProposal | null;
  proposal: ProfileProposal;
  values: ProfileProposal;
  cleared: FieldKey[];
  onTake(key: FieldKey, source: ProfileProposal): void;
  onClear(key: FieldKey): void;
}

function Row({
  field,
  children,
  current,
  proposal,
  values,
  cleared,
  onTake,
  onClear,
}: RowContext & { field: FieldKey; children: React.ReactNode }) {
  const access = FIELDS[field];
  const hasCurrent = current !== null && !access.isEmpty(current);
  const isCleared = cleared.includes(field);
  const emptied = hasCurrent && !isCleared && access.isEmpty(values);
  const status: RowStatus =
    current === null
      ? 'new'
      : isCleared
        ? 'cleared'
        : emptied || sameField(field, current, values)
          ? 'kept'
          : 'changed';
  const cvStates = !access.isEmpty(proposal);
  const showCvOption = cvStates && !sameField(field, proposal, values);

  let note: string | null = null;
  if (status === 'cleared') note = 'Will be cleared.';
  else if (emptied) note = 'Left empty — keeping current. Use Clear to remove it.';
  else if (status === 'kept' && hasCurrent && !cvStates) note = 'Not in the CV — keeping current';
  else if (status === 'kept' && hasCurrent && showCvOption) note = 'Keeping current';

  return (
    <div
      className={cn(
        'grid gap-2 border-t px-3 py-3',
        GRID,
        status === 'changed' && 'border-l-2 border-l-primary bg-primary/5',
        status === 'cleared' && 'border-l-2 border-l-destructive bg-destructive/5',
      )}
    >
      <div className="space-y-1 text-sm font-medium">
        <div>{access.label}</div>
        {STATUS_BADGE[status]}
      </div>
      <div className="text-sm break-words text-muted-foreground">
        <span className="mr-1 text-xs uppercase tracking-wide md:hidden">Current:</span>
        {current === null ? <Empty>No profile yet</Empty> : show(field, current)}
      </div>
      <div className="min-w-0 space-y-1.5">
        {children}
        {PREFERENCE_FIELDS.includes(field) && hasCurrent && (
          <p className="text-xs text-muted-foreground">Preference — kept unless you change it</p>
        )}
        {field === 'summary' && hasCurrent && (
          <p className="text-xs text-muted-foreground">
            Your summary is used as scoring guidance. Replacing it changes how jobs are judged.
          </p>
        )}
        {note !== null && (
          <p
            className={cn(
              'text-xs',
              status === 'cleared' ? 'text-destructive' : 'text-muted-foreground',
            )}
          >
            {note}
          </p>
        )}
        {showCvOption && (
          <div className="rounded-md border border-dashed px-2.5 py-2 text-sm text-muted-foreground">
            <span className="mr-1 text-xs font-medium uppercase tracking-wide">From the CV:</span>
            {show(field, proposal)}
          </div>
        )}
        <div className="flex flex-wrap gap-1">
          {showCvOption && (
            <Button type="button" variant="ghost" size="xs" onClick={() => onTake(field, proposal)}>
              <FileText aria-hidden />
              Use CV value
            </Button>
          )}
          {hasCurrent && current !== null && status !== 'kept' && (
            <Button type="button" variant="ghost" size="xs" onClick={() => onTake(field, current)}>
              <Undo2 aria-hidden />
              Keep current
            </Button>
          )}
          {hasCurrent && canClear(field) && !isCleared && (
            <Button type="button" variant="ghost" size="xs" onClick={() => onClear(field)}>
              <Eraser aria-hidden />
              Clear
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The CV's proposal next to the active profile, every field editable. Where the CV is
 * silent, and for the summary and preferences, the current value stays unless the user
 * picks the CV's or clears it. The server enforces the same rule on Accept.
 */
export function ProfileReview({
  importId,
  proposal,
  current,
  maxHighlights,
}: {
  importId: string;
  proposal: ProfileProposal;
  current: ProfileProposal | null;
  maxHighlights: number;
}) {
  const [draft, setDraft] = useState(() => initialDraft(proposal, current));
  const [groups, setGroups] = useState(() => toGroups(draft.skills));
  const [cleared, setCleared] = useState<FieldKey[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accepting, startAccepting] = useTransition();
  const [discarding, startDiscarding] = useTransition();
  const busy = accepting || discarding;

  const values: ProfileProposal = { ...draft, skills: toRecord(groups) };
  const d = values.distilled;
  const effectiveCleared = cleared.filter((key) => FIELDS[key].isEmpty(values));
  const summary = summarizeMerge(current, mergeProposal(current, values, effectiveCleared));

  function edit(next: (previous: ProfileProposal) => ProfileProposal) {
    setConfirming(false);
    setDraft(next);
  }
  function set<K extends keyof ProfileProposal>(key: K, value: ProfileProposal[K]) {
    edit((previous) => ({ ...previous, [key]: value }));
  }
  function setDistilled<K extends keyof ProfileProposal['distilled']>(
    key: K,
    value: ProfileProposal['distilled'][K],
  ) {
    edit((previous) => ({ ...previous, distilled: { ...previous.distilled, [key]: value } }));
  }
  function take(key: FieldKey, source: ProfileProposal) {
    setCleared((previous) => previous.filter((other) => other !== key));
    if (key === 'skills') {
      setConfirming(false);
      setGroups(toGroups(source.skills));
    } else {
      edit((previous) => FIELDS[key].copy(previous, source));
    }
  }
  function clear(key: FieldKey) {
    take(key, EMPTY_PROFILE);
    setCleared((previous) => [...previous, key]);
  }

  const context: RowContext = {
    current,
    proposal,
    values,
    cleared: effectiveCleared,
    onTake: take,
    onClear: clear,
  };

  function onAccept() {
    setError(null);
    startAccepting(async () => {
      const result = await acceptImport(importId, values, effectiveCleared);
      if (!result.ok) setError(result.message);
    });
  }

  function onDiscard() {
    setError(null);
    startDiscarding(async () => {
      const result = await discardImport(importId);
      if (!result.ok) setError(result.message);
    });
  }

  return (
    <section aria-labelledby="review-heading" className="mt-10">
      <h2 id="review-heading" className="text-base font-medium">
        Review the import
      </h2>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
        {current === null
          ? 'There is no profile yet; accepting creates it.'
          : 'Changed fields are highlighted. Edit anything before accepting.'}{' '}
        What the CV does not state keeps its current value; nothing is cleared unless you choose
        Clear. Exclusions and preferences you set stay as they are.
      </p>

      <div className="mt-4 overflow-hidden rounded-lg border">
        <div
          className={cn(
            'hidden bg-muted/50 px-3 py-2 text-xs font-medium text-muted-foreground',
            GRID,
          )}
        >
          <span>Field</span>
          <span>Current</span>
          <span>After import</span>
        </div>

        <Row field="name" {...context}>
          <Input
            aria-label="Name"
            value={values.name ?? ''}
            placeholder="Not stated"
            onChange={(event) => set('name', event.target.value || null)}
          />
        </Row>

        <Row field="summary" {...context}>
          <Textarea
            aria-label="Summary"
            value={values.summary ?? ''}
            placeholder="Not stated"
            onChange={(event) => set('summary', event.target.value || null)}
          />
        </Row>

        <Row field="yearsExperience" {...context}>
          <NumberInput
            label="Years of experience"
            value={values.yearsExperience}
            onChange={(value) => set('yearsExperience', value)}
          />
        </Row>

        <Row field="seniority" {...context}>
          <LevelSelect value={d.seniority} onChange={(value) => setDistilled('seniority', value)} />
        </Row>

        <Row field="preferredRoles" {...context}>
          <ChipList
            label="Add a preferred role"
            value={values.preferredRoles}
            onChange={(value) => set('preferredRoles', value)}
          />
        </Row>

        <Row field="preferredLocations" {...context}>
          <ChipList
            label="Add a preferred location"
            value={values.preferredLocations}
            onChange={(value) => set('preferredLocations', value)}
          />
        </Row>

        <Row field="workModes" {...context}>
          <WorkModesToggle value={values.workModes} onChange={(value) => set('workModes', value)} />
        </Row>

        <Row field="languages" {...context}>
          <ChipList
            label="Add a language"
            value={values.languages}
            onChange={(value) => set('languages', value)}
          />
        </Row>

        <Row field="salary" {...context}>
          <SalaryInput
            min={values.salaryMin}
            currency={values.salaryCurrency}
            onChange={(salaryMin, salaryCurrency) =>
              edit((previous) => ({ ...previous, salaryMin, salaryCurrency }))
            }
          />
        </Row>

        <Row field="skills" {...context}>
          <SkillGroupsEditor groups={groups} onChange={setGroups} />
        </Row>

        <Row field="skillDepth" {...context}>
          <SkillDepthEditor skills={d.skills} onChange={(value) => setDistilled('skills', value)} />
        </Row>

        <Row field="highlights" {...context}>
          <TextList
            label="Highlight"
            max={maxHighlights}
            value={d.highlights}
            onChange={(value) => setDistilled('highlights', value)}
          />
        </Row>

        <Row field="fundamentals" {...context}>
          <ChipList
            label="Add a fundamental"
            value={d.fundamentals}
            onChange={(value) => setDistilled('fundamentals', value)}
          />
        </Row>

        <Row field="domains" {...context}>
          <ChipList
            label="Add a domain"
            value={d.domains}
            onChange={(value) => setDistilled('domains', value)}
          />
        </Row>

        <Row field="leadership" {...context}>
          <Input
            aria-label="Leadership"
            value={d.leadership ?? ''}
            placeholder="Not stated"
            onChange={(event) => setDistilled('leadership', event.target.value || null)}
          />
        </Row>
      </div>

      {confirming ? (
        <div className="mt-4 max-w-[72ch] rounded-lg border p-4" role="alert">
          <p className="text-sm font-medium">
            {summary.changed.length} {summary.changed.length === 1 ? 'field' : 'fields'} will
            change, {summary.kept.length} kept, {summary.cleared.length} cleared.
          </p>
          {summary.changed.length > 0 && (
            <p className="mt-1 text-sm text-muted-foreground">
              Changing: {summary.changed.map((key) => FIELDS[key].label).join(', ')}.
            </p>
          )}
          {summary.cleared.length > 0 && (
            <p className="mt-1 text-sm text-destructive">
              Clearing: {summary.cleared.map((key) => FIELDS[key].label).join(', ')}.
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button type="button" onClick={onAccept} disabled={busy}>
              {accepting ? <Spinner /> : <Check aria-hidden strokeWidth={1.75} />}
              Write to profile
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setConfirming(false)}
              disabled={busy}
            >
              Back
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button type="button" onClick={() => setConfirming(true)} disabled={busy}>
            <Check aria-hidden strokeWidth={1.75} />
            Accept…
          </Button>
          <Button type="button" variant="outline" onClick={onDiscard} disabled={busy}>
            {discarding && <Spinner />}
            Discard
          </Button>
        </div>
      )}
      {error !== null && (
        <p className="mt-2 flex items-center gap-1.5 text-sm text-destructive">
          <CircleAlert aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
          {error}
        </p>
      )}
    </section>
  );
}
