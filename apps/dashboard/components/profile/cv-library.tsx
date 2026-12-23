'use client';

import type { CvRole } from '@jobs-finder/database';
import { CV_ROLE_LABELS, CV_ROLES } from '@jobs-finder/database/role-cv';
import { FileUp } from 'lucide-react';
import { useId, useState, useTransition } from 'react';
import { Disclosure } from '@/components/factory/disclosure';
import { Button } from '@/components/ui/button';
import {
  processVersion,
  saveTargetRoles,
  type UseVersionResult,
  uploadVersion,
} from '@/lib/cv/actions';
import { MAX_CV_BYTES, type VersionInfo } from '@/lib/cv/types';

export function CvLibrary({
  versions,
  targets,
  busy,
  onQueued,
}: {
  versions: VersionInfo[] | null;
  targets: CvRole[];
  busy: boolean;
  onQueued?(importId: string | null): void;
}) {
  const id = useId();
  const [error, setError] = useState('');
  const [pending, start] = useTransition();
  const [roles, setRoles] = useState(targets);
  const locked = busy || pending;
  const disabled = locked || roles.length === 0;
  const changed = roles.length !== targets.length || roles.some((role) => !targets.includes(role));

  function run(task: () => Promise<UseVersionResult>) {
    setError('');
    start(async () => {
      const result = await task().catch(() => null);
      if (result?.ok) onQueued?.(result.importId);
      else setError(result?.error ?? 'Could not add the CV. Try again.');
    });
  }

  function upload(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_CV_BYTES) {
      setError('The file is over 5 MB.');
      return;
    }
    const data = new FormData();
    data.append('cv', file);
    run(() => uploadVersion(data, roles));
  }

  if (versions === null) {
    return (
      <p role="alert" className="text-sm text-destructive">
        Cannot open the CV folder on this computer.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <fieldset
        className="mb-2 flex flex-col gap-2"
        disabled={locked}
        aria-describedby={`${id}-roles`}
      >
        <legend className="mb-1 text-sm font-medium">Which positions do you want?</legend>
        <p id={`${id}-roles`} className="text-sm text-muted-foreground">
          You get one CV for each, built only from what yours says.
        </p>
        <div className="flex flex-wrap gap-1">
          {CV_ROLES.map((role) => (
            <button
              key={role}
              type="button"
              className="fc-chip"
              aria-pressed={roles.includes(role)}
              onClick={() =>
                setRoles(
                  roles.includes(role) ? roles.filter((other) => other !== role) : [...roles, role],
                )
              }
            >
              {CV_ROLE_LABELS[role]}
            </button>
          ))}
        </div>
        {targets.length > 0 && changed && (
          <Button
            type="button"
            className="mt-1 self-start"
            disabled={disabled}
            onClick={() => run(() => saveTargetRoles(roles))}
          >
            {pending ? 'Updating…' : 'Update my CVs'}
          </Button>
        )}
      </fieldset>
      <label
        className="fc-drop"
        data-disabled={disabled}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          if (!disabled) upload(event.dataTransfer.files[0]);
        }}
      >
        <FileUp aria-hidden strokeWidth={1.75} />
        <span>
          <b>{pending ? 'Adding your CV…' : 'Choose your CV or drop it here'}</b>
          <small id={`${id}-help`}>
            {roles.length === 0
              ? 'Choose at least one position first'
              : 'PDF, Word or HTML, up to 5 MB'}
          </small>
        </span>
        <input
          id="local-cvs"
          type="file"
          accept=".pdf,.docx,.html"
          disabled={disabled}
          aria-describedby={`${id}-help`}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            upload(file);
          }}
        />
      </label>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {versions.length > 0 && (
        <Disclosure
          open={onQueued !== undefined}
          summary={<>CVs you already added ({versions.length})</>}
        >
          <ul className="flex flex-col gap-1">
            {versions.map(({ id: versionId, name, createdAt }) => (
              <li key={versionId} className="flex items-center gap-3 text-sm">
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <time dateTime={createdAt} className="text-muted-foreground">
                  {createdAt.slice(0, 10)}
                </time>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  aria-label={`Use ${name}`}
                  onClick={() => run(() => processVersion(versionId, roles))}
                >
                  Use
                </Button>
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </div>
  );
}
