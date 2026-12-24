'use client';

import { CV_ROLE_LABELS } from '@jobs-finder/database/role-cv';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Button } from '@/components/ui/button';
import type { ActionResult } from '@/lib/jobs/actions';
import { leaveSkillOut, removeSkill } from '@/lib/skills/actions';
import type { SavedSkillView, SkillInput, SkillsData } from '@/lib/skills/types';
import { SkillDialog } from './skill-dialog';

const NEW_SKILL: SkillInput = { name: '', roles: [], entry: null, detail: null };

function stateOf(skill: SavedSkillView, data: SkillsData): string {
  if (skill.status === 'COVERED') return 'Your uploaded CV already shows it';
  const roles = skill.roles.filter((role) => data.cvs.some((cv) => cv.role === role));
  if (skill.status !== 'IN_CV' || roles.length === 0) return 'Saved, not in your CV';
  return `In your CV: ${roles.map((role) => CV_ROLE_LABELS[role]).join(', ')}`;
}

export function SavedSkills({ data, onlyMissing }: { data: SkillsData; onlyMissing?: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState<SkillInput | null>(null);
  const [error, setError] = useState('');
  const [busy, start] = useTransition();
  const missing = data.skills.filter((skill) => skill.status === 'ASK');
  const settled = data.skills.filter((skill) => skill.status !== 'ASK');

  function run(task: () => Promise<ActionResult>) {
    setError('');
    start(async () => {
      const result = await task().catch(() => null);
      if (result?.ok) router.refresh();
      else setError(result?.message ?? 'Could not update the skill. Try again.');
    });
  }

  if (onlyMissing && missing.length === 0) return null;
  return (
    <section aria-label="Skills you added" className="flex flex-col gap-4">
      {missing.length > 0 && (
        <div className="fc-cv">
          <h4 className="font-semibold">Your new CV does not show these skills you added</h4>
          <p className="text-sm text-muted-foreground">Do you want them in it?</p>
          <ul className="flex flex-col gap-2 pt-2">
            {missing.map((skill) => (
              <li key={skill.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 break-words">{skill.name}</span>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  aria-label={`Add ${skill.name} to my CV`}
                  onClick={() =>
                    setEditing({
                      ...skill,
                      roles: skill.roles.length > 0 ? skill.roles : data.cvs.map((cv) => cv.role),
                    })
                  }
                >
                  Add to my CV
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  aria-label={`Leave ${skill.name} out`}
                  onClick={() => run(() => leaveSkillOut(skill.id))}
                >
                  Leave it out
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!onlyMissing && (
        <>
          <div>
            <h3 className="fc-section">Skills you added</h3>
            <p className="text-sm text-muted-foreground">
              Add one here or from the detail of any job.
            </p>
          </div>
          {settled.length > 0 && (
            <ul className="flex flex-col gap-2">
              {settled.map((skill) => (
                <li key={skill.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 break-words">
                    <b className="font-medium">{skill.name}</b>
                    <span className="block text-muted-foreground">{stateOf(skill, data)}</span>
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    aria-label={`Edit ${skill.name}`}
                    onClick={() => setEditing(skill)}
                  >
                    Edit
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    aria-label={`Remove ${skill.name}`}
                    onClick={() => run(() => removeSkill(skill.id))}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start"
            onClick={() => setEditing(NEW_SKILL)}
          >
            Add a skill
          </Button>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {editing && (
        <SkillDialog
          data={data}
          initial={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            router.refresh();
          }}
        />
      )}
    </section>
  );
}
