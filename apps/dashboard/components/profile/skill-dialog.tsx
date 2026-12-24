'use client';

import type { CvRole } from '@jobs-finder/database';
import { blockText, CV_ROLE_LABELS, withSkills } from '@jobs-finder/database/role-cv';
import { useId, useState, useTransition } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldDescription, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { saveSkill } from '@/lib/skills/actions';
import {
  MAX_DETAIL_CHARS,
  MAX_SKILL_CHARS,
  type SkillInput,
  type SkillsData,
} from '@/lib/skills/types';
import { Textarea } from './fields';

export function SkillDialog({
  data,
  initial,
  onClose,
  onSaved,
}: {
  data: SkillsData;
  initial: SkillInput;
  onClose(): void;
  onSaved(skill: SkillInput): void;
}) {
  const id = useId();
  const [name, setName] = useState(initial.name);
  const [inCv, setInCv] = useState(
    data.cvs.length > 0 && (!initial.id || initial.roles.length > 0),
  );
  const [roles, setRoles] = useState<CvRole[]>(() => {
    const owned = data.cvs.map((cv) => cv.role);
    const wanted = initial.roles.filter((role) => owned.includes(role));
    return wanted.length > 0 ? wanted : owned.slice(0, 1);
  });
  const [entry, setEntry] = useState(initial.entry ?? '');
  const [detail, setDetail] = useState(initial.detail ?? '');
  const [error, setError] = useState('');
  const [saving, startSaving] = useTransition();

  const chosen = data.cvs.filter((cv) => roles.includes(cv.role));
  const entries = [
    ...new Set(
      (chosen[0]?.blocks ?? []).filter((block) => block.kind === 'h3').map((b) => blockText(b)),
    ),
  ].filter((text) =>
    chosen.every((cv) => cv.blocks.some((b) => b.kind === 'h3' && blockText(b) === text)),
  );
  const place = entries.includes(entry) ? entry : '';
  const lostPlace = initial.entry !== null && entry === initial.entry && place === '';
  const skill: SkillInput = {
    ...(initial.id ? { id: initial.id } : {}),
    name: name.trim(),
    roles: inCv ? roles : [],
    entry: inCv && place ? place : null,
    detail: inCv && place ? detail.trim() : null,
  };
  const first = chosen[0];
  const preview =
    inCv && first && skill.name
      ? (withSkills(first, [{ ...skill, status: 'IN_CV' }]).blocks as typeof first.blocks).filter(
          (block) => block.kind !== 'h2' && !first.blocks.includes(block),
        )
      : [];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="dark fc-modal sm:max-w-lg" data-motion="control">
        <form
          className="flex max-h-[85vh] flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setError('');
            startSaving(async () => {
              const result = await saveSkill(skill).catch(() => null);
              if (result?.ok) onSaved(skill);
              else setError(result?.message ?? 'Could not save the skill. Try again.');
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>{initial.id ? 'Edit skill' : 'Add a skill you have'}</DialogTitle>
            <DialogDescription>Only add what you can defend in an interview.</DialogDescription>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-1">
            <Field>
              <FieldLabel htmlFor={`${id}-name`}>Skill</FieldLabel>
              <Input
                id={`${id}-name`}
                name="skill-name"
                value={name}
                required
                maxLength={MAX_SKILL_CHARS}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <label className="fc-choice">
              <input
                type="checkbox"
                name="skill-in-cv"
                checked={inCv}
                disabled={data.cvs.length === 0}
                onChange={(event) => setInCv(event.target.checked)}
              />
              <span>
                <b>Add it to my CV</b>
                <small>
                  {data.cvs.length === 0
                    ? 'You have no CV yet. The skill is saved for when you upload one.'
                    : inCv
                      ? 'The next jobs are scored with it.'
                      : 'It is only saved. Your CV and your scores stay the same.'}
                </small>
              </span>
            </label>
            {inCv && (
              <>
                <Field>
                  <FieldTitle>In which CV?</FieldTitle>
                  <div className="flex flex-wrap gap-1">
                    {data.cvs.map(({ role }) => (
                      <button
                        key={role}
                        type="button"
                        className="fc-chip"
                        aria-pressed={roles.includes(role)}
                        onClick={() =>
                          setRoles(
                            roles.includes(role)
                              ? roles.filter((other) => other !== role)
                              : [...roles, role],
                          )
                        }
                      >
                        {CV_ROLE_LABELS[role]}
                      </button>
                    ))}
                  </div>
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${id}-entry`}>Where did you use it?</FieldLabel>
                  <select
                    id={`${id}-entry`}
                    name="skill-entry"
                    className="fc-select"
                    value={place}
                    onChange={(event) => setEntry(event.target.value)}
                  >
                    <option value="">In general, only list it as a skill</option>
                    {entries.map((text) => (
                      <option key={text} value={text}>
                        {text}
                      </option>
                    ))}
                  </select>
                  {lostPlace && (
                    <FieldDescription>
                      “{initial.entry}” is not in this CV. Choose the job again to keep your line.
                    </FieldDescription>
                  )}
                </Field>
                {place && (
                  <Field>
                    <FieldLabel htmlFor={`${id}-detail`}>What did you do with it there?</FieldLabel>
                    <Textarea
                      id={`${id}-detail`}
                      name="skill-detail"
                      rows={2}
                      value={detail}
                      required
                      maxLength={MAX_DETAIL_CHARS}
                      onChange={(event) => setDetail(event.target.value)}
                    />
                    <FieldDescription>Your CV shows it exactly as you write it.</FieldDescription>
                  </Field>
                )}
                <div className="flex flex-col gap-1 text-sm" aria-live="polite">
                  <p className="font-medium">Added to your CV</p>
                  {preview.length === 0 ? (
                    <p className="text-muted-foreground">
                      {skill.name && first
                        ? 'Nothing new: this CV already names it. Choose a job to add what you did.'
                        : 'Choose a CV and write the skill.'}
                    </p>
                  ) : (
                    <ul className="list-disc pl-5 text-muted-foreground">
                      {preview.map((block) => (
                        <li key={`${block.kind}-${blockText(block)}`}>
                          {block.kind === 'li' ? `${place}: ` : 'Skills: '}
                          {blockText(block)}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            )}
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || (inCv && roles.length === 0)}>
              {saving ? 'Saving…' : inCv ? 'Add to my CV' : 'Save for later'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
