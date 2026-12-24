'use client';

import type { ProfileProposal } from '@jobs-finder/database';
import { CircleAlert } from 'lucide-react';
import { useEffect, useState, useTransition } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { updateProfile } from '@/lib/profile/actions';
import { EMPTY_PROFILE } from '@/lib/profile/merge';
import { distilledPromptLines } from '@/lib/profile/render';
import { type EditableProfile, EXCLUSION_KEYS } from '@/lib/profile/types';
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

const EMPTY_EDITABLE: EditableProfile = {
  ...EMPTY_PROFILE,
  excludedRoles: [],
  excludedTechnologies: [],
  excludedCompanies: [],
  excludedLocations: [],
};

const PATCH_KEYS = [
  'name',
  'summary',
  'yearsExperience',
  'preferredRoles',
  'preferredLocations',
  'workModes',
  'languages',
  'skills',
  'salaryMin',
  'salaryCurrency',
  'distilled',
  ...EXCLUSION_KEYS,
] as const satisfies readonly (keyof EditableProfile)[];

function changedFields(before: EditableProfile, after: EditableProfile): Partial<EditableProfile> {
  const patch: Partial<EditableProfile> = {};
  for (const key of PATCH_KEYS) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      Object.assign(patch, { [key]: after[key] });
    }
  }
  return patch;
}

/** Asks before a reload, tab close or in-app link would drop unsaved edits. */
function useUnsavedChangesGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const message = 'You have unsaved profile changes. Leave without saving?';
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    function onClick(event: MouseEvent) {
      const link = (event.target as Element | null)?.closest('a[href]');
      if (link === null || link === undefined || link.getAttribute('target') === '_blank') return;
      if (!window.confirm(message)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [dirty]);
}

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="grid gap-4 border-t py-6 md:grid-cols-[13rem_minmax(0,1fr)] md:gap-8">
      <div>
        <h3 className="text-sm font-medium">{title}</h3>
        {description !== undefined && (
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{description}</p>
        )}
      </div>
      <div className="min-w-0 space-y-5">{children}</div>
    </section>
  );
}

function Item({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={htmlFor}>{label}</FieldLabel>
      {children}
      {hint !== undefined && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  );
}

/**
 * The active profile, always editable. Saving sends only the fields that changed; with no
 * active profile it creates one.
 */
export function ProfileEditor({
  profileId,
  initial,
  maxHighlights,
}: {
  profileId: string | null;
  initial: EditableProfile | null;
  maxHighlights: number;
}) {
  const base = initial ?? EMPTY_EDITABLE;
  const [draft, setDraft] = useState(base);
  const [groups, setGroups] = useState(() => toGroups(base.skills));
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  const values: EditableProfile = { ...draft, skills: toRecord(groups) };
  const d = values.distilled;
  const patch = changedFields(base, values);
  const dirty = Object.keys(patch).length > 0;
  useUnsavedChangesGuard(dirty);

  const scorerChars = distilledPromptLines(d).join('\n').length;

  function set<K extends keyof EditableProfile>(key: K, value: EditableProfile[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
  }
  function setDistilled<K extends keyof ProfileProposal['distilled']>(
    key: K,
    value: ProfileProposal['distilled'][K],
  ) {
    setDraft((previous) => ({ ...previous, distilled: { ...previous.distilled, [key]: value } }));
  }

  function onReset() {
    setError(null);
    setDraft(base);
    setGroups(toGroups(base.skills));
  }

  function onSave() {
    setError(null);
    startSaving(async () => {
      const result = await updateProfile(profileId, patch);
      if (!result.ok) setError(result.message);
    });
  }

  return (
    <section aria-labelledby="profile-heading" data-unsaved={dirty}>
      <h2 id="profile-heading" className="text-base font-medium">
        Profile
      </h2>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
        {initial === null
          ? 'There is no profile yet. Fill in at least a name and save to create it.'
          : 'Every verdict is measured against these fields. Edit them at any time.'}
      </p>

      <div className="mt-4">
        <Section title="Identity & summary">
          <Item label="Name" htmlFor="profile-name">
            <Input
              id="profile-name"
              value={values.name ?? ''}
              required
              onChange={(event) => set('name', event.target.value || null)}
              className="max-w-sm"
            />
          </Item>
          <Item
            label="Summary"
            htmlFor="profile-summary"
            hint={`Used as scoring guidance: every verdict reads it. ${(values.summary ?? '').length.toLocaleString('en-US')} characters.`}
          >
            <Textarea
              id="profile-summary"
              rows={12}
              value={values.summary ?? ''}
              placeholder="Not stated"
              onChange={(event) => set('summary', event.target.value || null)}
            />
          </Item>
        </Section>

        <Section title="Experience & level">
          <Item label="Years of experience">
            <NumberInput
              label="Years of experience"
              value={values.yearsExperience}
              onChange={(value) => set('yearsExperience', value)}
            />
          </Item>
          <Item label="Level">
            <LevelSelect
              value={d.seniority}
              onChange={(value) => setDistilled('seniority', value)}
            />
          </Item>
          <Item label="Languages">
            <ChipList
              label="Add a language"
              value={values.languages}
              onChange={(value) => set('languages', value)}
            />
          </Item>
        </Section>

        <Section title="Skills" description="Grouped by category.">
          <SkillGroupsEditor groups={groups} onChange={setGroups} />
        </Section>

        <Section
          title="Skill depth"
          description="The skills worth judging jobs by, with years and level."
        >
          <SkillDepthEditor skills={d.skills} onChange={(value) => setDistilled('skills', value)} />
          <p className="text-xs text-muted-foreground tabular-nums">
            Approx. {scorerChars.toLocaleString('en-US')} characters sent to the scorer per job for
            skill depth, level, leadership, domains, fundamentals and highlights.
          </p>
        </Section>

        <Section title="Highlights, fundamentals, domains, leadership">
          <Item label="Highlights" hint={`Up to ${maxHighlights}.`}>
            <TextList
              label="Highlight"
              max={maxHighlights}
              value={d.highlights}
              onChange={(value) => setDistilled('highlights', value)}
            />
          </Item>
          <Item label="Fundamentals">
            <ChipList
              label="Add a fundamental"
              value={d.fundamentals}
              onChange={(value) => setDistilled('fundamentals', value)}
            />
          </Item>
          <Item label="Domains">
            <ChipList
              label="Add a domain"
              value={d.domains}
              onChange={(value) => setDistilled('domains', value)}
            />
          </Item>
          <Item label="Leadership" htmlFor="profile-leadership">
            <Input
              id="profile-leadership"
              value={d.leadership ?? ''}
              placeholder="Not stated"
              onChange={(event) => setDistilled('leadership', event.target.value || null)}
            />
          </Item>
        </Section>

        <Section title="Preferences" description="What you are looking for now.">
          <Item label="Preferred roles">
            <ChipList
              label="Add a preferred role"
              value={values.preferredRoles}
              onChange={(value) => set('preferredRoles', value)}
            />
          </Item>
          <Item label="Preferred locations">
            <ChipList
              label="Add a preferred location"
              value={values.preferredLocations}
              onChange={(value) => set('preferredLocations', value)}
            />
          </Item>
          <Item label="Work modes">
            <WorkModesToggle
              value={values.workModes}
              onChange={(value) => set('workModes', value)}
            />
          </Item>
          <Item label="Salary floor">
            <SalaryInput
              min={values.salaryMin}
              currency={values.salaryCurrency}
              onChange={(salaryMin, salaryCurrency) =>
                setDraft((previous) => ({ ...previous, salaryMin, salaryCurrency }))
              }
            />
          </Item>
        </Section>

        <Section
          title="Exclusions"
          description="Jobs that match are filtered out before scoring. A CV import never changes these."
        >
          <Item label="Excluded roles" hint="Matched against the job title.">
            <ChipList
              label="Add an excluded role"
              value={values.excludedRoles}
              onChange={(value) => set('excludedRoles', value)}
            />
          </Item>
          <Item
            label="Excluded technologies"
            hint="Matched against the job title only, never the description."
          >
            <ChipList
              label="Add an excluded technology"
              value={values.excludedTechnologies}
              onChange={(value) => set('excludedTechnologies', value)}
            />
          </Item>
          <Item label="Excluded companies" hint="Their jobs are discarded and never saved.">
            <ChipList
              label="Add an excluded company"
              value={values.excludedCompanies}
              onChange={(value) => set('excludedCompanies', value)}
            />
          </Item>
          <Item label="Excluded locations" hint="Matched against the job's location text.">
            <ChipList
              label="Add an excluded location"
              value={values.excludedLocations}
              onChange={(value) => set('excludedLocations', value)}
            />
          </Item>
        </Section>
      </div>

      <div
        className={cn(
          'fc-savebar sticky z-10 -mx-6 flex flex-wrap items-center gap-3 border-t px-6 py-3',
        )}
      >
        <p className={cn('text-sm', dirty ? 'font-medium' : 'text-muted-foreground')}>
          {dirty
            ? `Unsaved changes in ${Object.keys(patch).length} ${Object.keys(patch).length === 1 ? 'field' : 'fields'}`
            : 'All changes saved'}
        </p>
        <div className="ml-auto flex gap-2">
          <Button type="button" variant="outline" onClick={onReset} disabled={!dirty || saving}>
            Reset
          </Button>
          <Button type="button" onClick={onSave} disabled={!dirty || saving}>
            {saving && <Spinner />}
            Save changes
          </Button>
        </div>
        {error !== null && (
          <p className="flex w-full items-center gap-1.5 text-sm text-destructive">
            <CircleAlert aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
