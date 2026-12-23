'use client';

import type { CvRole } from '@jobs-finder/database';
import { CV_ROLE_LABELS } from '@jobs-finder/database/role-cv';
import { Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Disclosure } from '@/components/factory/disclosure';
import { Button } from '@/components/ui/button';
import { saveTargetRoles, setScoringCvRole } from '@/lib/cv/actions';
import type { RoleCvOverview, RoleCvView } from '@/lib/cv/role-cvs';

const FORMATS = ['pdf', 'html'] as const;
type Format = (typeof FORMATS)[number];

const EXPORT_MESSAGES = {
  saved: 'CV saved.',
  canceled: 'Export canceled.',
  error: 'Could not export this CV. Try again.',
};

declare global {
  interface Window {
    exportCv?: (command: { role: string; format: Format }) => Promise<keyof typeof EXPORT_MESSAGES>;
  }
}

function CvCard({ cv, remove }: { cv: RoleCvView; remove: (() => Promise<string>) | null }) {
  const label = CV_ROLE_LABELS[cv.role];
  const [confirming, setConfirming] = useState(false);
  const [removing, startRemoving] = useTransition();
  const [message, setMessage] = useState('');
  const [exporting, startExporting] = useTransition();

  function save(format: Format) {
    startExporting(async () => {
      const result = await window.exportCv?.({ role: cv.role, format }).catch(() => null);
      setMessage(EXPORT_MESSAGES[result ?? 'error']);
    });
  }

  return (
    <li className="fc-cv">
      <div className="fc-cv__head">
        <h4>{label}</h4>
        <div className="flex gap-1">
          {FORMATS.map((format) => (
            <Button
              key={format}
              type="button"
              variant="ghost"
              size="sm"
              disabled={exporting}
              aria-label={`Export ${label} CV as ${format.toUpperCase()}`}
              onClick={() => save(format)}
            >
              {format.toUpperCase()}
            </Button>
          ))}
          {remove && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={confirming}
              aria-label={`Delete the ${label} CV`}
              onClick={() => setConfirming(true)}
            >
              <Trash2 aria-hidden strokeWidth={1.75} />
            </Button>
          )}
        </div>
      </div>
      {confirming && remove && (
        <div className="fc-cv__confirm">
          <p>Delete this CV and stop looking for this position?</p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            autoFocus
            disabled={removing}
            onClick={() => setConfirming(false)}
          >
            Keep
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={removing}
            onClick={() =>
              startRemoving(async () => {
                const problem = await remove();
                setMessage(problem);
                if (problem) setConfirming(false);
              })
            }
          >
            {removing ? 'Deleting…' : 'Delete'}
          </Button>
        </div>
      )}
      <Disclosure summary={<>Read this CV</>}>
        <p className="fc-cv__text">{cv.text}</p>
      </Disclosure>
      {cv.omitted.length > 0 && (
        <Disclosure
          summary={
            <>
              {cv.omitted.length} {cv.omitted.length === 1 ? 'line' : 'lines'} left out of this
              version
            </>
          }
        >
          <ul className="fc-cv__omitted">
            {cv.omitted.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Disclosure>
      )}
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {message}
      </p>
    </li>
  );
}

export function RoleCvs({
  overview: { cvs, missing, selected, targets },
}: {
  overview: RoleCvOverview;
}) {
  const router = useRouter();
  const [choice, setChoice] = useState<CvRole | null>(selected);
  const [error, setError] = useState('');
  const [saving, startSaving] = useTransition();

  function choose(role: CvRole | null) {
    const before = choice;
    setChoice(role);
    setError('');
    startSaving(async () => {
      const result = await setScoringCvRole(role).catch(() => null);
      if (!result?.ok) {
        setChoice(before);
        setError(result?.message ?? 'Could not change the CV used for scoring. Try again.');
        return;
      }
      router.refresh();
    });
  }

  async function remove(role: CvRole): Promise<string> {
    const result = await saveTargetRoles(targets.filter((other) => other !== role)).catch(
      () => null,
    );
    if (!result?.ok) return result?.error ?? 'Could not delete this CV. Try again.';
    router.refresh();
    return '';
  }

  if (cvs.length === 0) return null;
  return (
    <section aria-labelledby="role-cvs-title" className="flex flex-col gap-4">
      <div>
        <h3 id="role-cvs-title" className="fc-section">
          Your CVs by position
        </h3>
        <p className="text-sm text-muted-foreground">
          Built only with lines from {cvs[0]?.sourceFileName}. Nothing is added or reworded.
        </p>
      </div>
      <fieldset className="fc-choices" disabled={saving}>
        <legend className="mb-2 text-sm font-medium">Score jobs with</legend>
        {[null, ...cvs.map((cv) => cv.role)].map((role) => (
          <label key={role ?? 'auto'} className="fc-choice">
            <input
              type="radio"
              name="scoring-cv"
              checked={choice === role}
              onChange={() => choose(role)}
            />
            <span>
              <b>{role ? CV_ROLE_LABELS[role] : 'Best match'}</b>
              <small>{role ? 'For every job' : 'Picked for each job'}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {cvs.map((cv) => (
          <CvCard key={cv.role} cv={cv} remove={cvs.length > 1 ? () => remove(cv.role) : null} />
        ))}
      </ul>
      {missing.length > 0 && <MissingRoles missing={missing} />}
    </section>
  );
}

export function MissingRoles({ missing }: { missing: RoleCvOverview['missing'] }) {
  return (
    <Disclosure summary={<>Positions your CV does not support ({missing.length})</>}>
      <dl className="fc-missing">
        {missing.map(({ role, reason }) => (
          <div key={role}>
            <dt>{CV_ROLE_LABELS[role]}</dt>
            <dd>{reason}</dd>
          </div>
        ))}
      </dl>
    </Disclosure>
  );
}
