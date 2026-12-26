'use client';

import {
  DATA_PARTS,
  type DataPart,
  type DataResetResult,
  type DataSelection,
  STOPS_AUTO_APPLY,
} from '@jobs-finder/database/data-reset';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

declare global {
  interface Window {
    deleteMyData?: (selection: DataSelection) => Promise<DataResetResult>;
  }
}

const PARTS: Record<DataPart, { label: string; detail: string }> = {
  good: { label: 'Good jobs', detail: 'With their scores and unfinished applications' },
  rejected: { label: 'Rejected and discarded jobs', detail: 'With their scores' },
  applied: { label: 'Applied jobs', detail: 'And the record of every application' },
  waiting: { label: 'Waiting jobs and history', detail: 'Jobs not scored yet and past searches' },
  searches: { label: 'Saved searches', detail: 'Keywords and filters of each source' },
  cvs: { label: 'My CVs', detail: 'Uploaded files and the CV of each position' },
  answers: {
    label: 'Saved answers',
    detail: 'What the app learned to fill in forms. Your own answers file is not deleted',
  },
};

const ALL = [
  'Jobs, applications, searches and their schedules, job boards and history',
  'Your profile, every CV and saved answers',
  'The LinkedIn sign-in in this app and the scoring settings',
];

const ERRORS = {
  sending: 'An application is being sent right now. Try again when it finishes.',
  error: 'Could not delete everything you chose. Try again.',
};

function notes(selection: DataSelection): string[] {
  const has = (part: DataPart) => selection === 'everything' || selection.includes(part);
  return [
    ...(has('good') || has('applied')
      ? ['The app will forget where you already applied, so it could apply there again.']
      : []),
    ...(STOPS_AUTO_APPLY.some(has) ? ['Automatic applying is turned off.'] : []),
    ...(has('good') || has('rejected') || has('applied') || has('waiting')
      ? ['Deleted jobs can come back in a new search.']
      : []),
    ...(selection === 'everything'
      ? ['Your AI model and the files outside the app stay.']
      : has('cvs')
        ? ['Your profile stays. To apply from the app you will need to upload a CV again.']
        : []),
  ];
}

export function DeleteData() {
  const [chosen, setChosen] = useState<DataPart[]>([]);
  const [asking, setAsking] = useState<DataSelection>([]);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState('');

  function ask(selection: DataSelection) {
    setAsking(selection);
    setMessage('');
    setOpen(true);
  }

  async function remove() {
    setDeleting(true);
    setMessage('');
    const result = (await window.deleteMyData?.(asking).catch(() => null)) ?? 'error';
    if (result === 'deleted') return;
    setMessage(ERRORS[result]);
    setDeleting(false);
  }

  return (
    <>
      <p className="mb-4 text-sm text-muted-foreground">
        Choose what to delete from this computer. The rest stays as it is.
      </p>
      <fieldset className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        <legend className="sr-only">Data to delete</legend>
        {DATA_PARTS.map((part) => (
          <label key={part} className="flex cursor-pointer items-start gap-2 text-sm">
            <input
              type="checkbox"
              name={`delete-${part}`}
              className="mt-0.5 size-4 shrink-0 accent-primary"
              checked={chosen.includes(part)}
              onChange={(event) =>
                setChosen(
                  DATA_PARTS.filter((entry) =>
                    entry === part ? event.target.checked : chosen.includes(entry),
                  ),
                )
              }
            />
            <span>
              {PARTS[part].label}
              <span className="block text-muted-foreground">{PARTS[part].detail}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="mt-5 flex flex-wrap gap-2">
        <Button variant="destructive" disabled={chosen.length === 0} onClick={() => ask(chosen)}>
          Delete selected
        </Button>
        <Button variant="outline" onClick={() => ask('everything')}>
          Delete everything
        </Button>
      </div>
      <Dialog open={open} onOpenChange={(next) => !deleting && setOpen(next)}>
        <DialogContent className="dark fc-modal" data-motion="control" showCloseButton={!deleting}>
          <DialogHeader>
            <DialogTitle>
              {asking === 'everything' ? 'Delete everything?' : 'Delete this data?'}
            </DialogTitle>
            <DialogDescription>This cannot be undone. You will lose for good:</DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {(asking === 'everything' ? ALL : asking.map((part) => PARTS[part].label)).map(
              (line) => (
                <li key={line}>{line}</li>
              ),
            )}
          </ul>
          <div className="space-y-2 text-sm text-muted-foreground">
            {notes(asking).map((note) => (
              <p key={note}>{note}</p>
            ))}
          </div>
          <p role="alert" className="text-sm text-destructive empty:hidden">
            {message}
          </p>
          <DialogFooter>
            <Button variant="outline" disabled={deleting} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={deleting} onClick={() => void remove()}>
              {deleting ? 'Deleting…' : 'Delete for good'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
