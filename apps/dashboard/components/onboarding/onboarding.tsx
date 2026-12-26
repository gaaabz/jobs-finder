'use client';

import { CV_ROLE_LABELS } from '@jobs-finder/database/role-cv';
import { Check } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useState, useTransition } from 'react';
import { useFactoryControls } from '@/components/factory/factory-context';
import { CvLibrary } from '@/components/profile/cv-library';
import { WorkModesToggle } from '@/components/profile/editors';
import { MissingRoles } from '@/components/profile/role-cvs';
import { SavedSkills } from '@/components/profile/saved-skills';
import { LocationCombobox } from '@/components/search/location-combobox';
import { DesktopProviderForm } from '@/components/settings/desktop-provider-form';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import type { RoleCvOverview } from '@/lib/cv/role-cvs';
import type { VersionInfo } from '@/lib/cv/types';
import { readImport, retryImport, updateProfile } from '@/lib/profile/actions';
import {
  type ActiveProfile,
  IMPORT_POLL_INTERVAL_MS,
  type ImportView,
  isImportInFlight,
} from '@/lib/profile/types';
import { queueRun } from '@/lib/runs/actions';
import { saveSearch } from '@/lib/search/actions';
import { locationsForSource, RECENCY_OPTIONS } from '@/lib/search/options';
import type { DesktopScoringSettings } from '@/lib/settings/queries';
import type { SkillsData } from '@/lib/skills/types';

const STEPS = ['Model', 'CV', 'Search'] as const;
type Step = 0 | 1 | 2;

function Reading({ view, onRetried }: { view: ImportView; onRetried(): void }) {
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const [retrying, startRetrying] = useTransition();
  const reading = isImportInFlight(view.status);

  useEffect(() => {
    if (!reading) return;
    const tick = () =>
      setSeconds(Math.max(0, Math.round((Date.now() - Date.parse(view.createdAt)) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [reading, view.createdAt]);

  if (reading) {
    return (
      <div role="status" className="fc-reading">
        <Spinner />
        <span>
          <b>Reading {view.sourceFileName}</b>
          <small>
            Filling in your profile and building one CV per position. Usually about a minute.
          </small>
        </span>
        <output aria-hidden>{seconds}s</output>
      </div>
    );
  }
  if (view.status !== 'FAILED') return null;
  return (
    <div role="alert" className="flex flex-col items-start gap-2 text-sm">
      <p className="text-destructive">
        Could not read {view.sourceFileName}: {error || (view.error ?? 'unknown error')}
      </p>
      <Button
        type="button"
        variant="outline"
        disabled={retrying}
        onClick={() =>
          startRetrying(async () => {
            const result = await retryImport(view.id).catch(() => null);
            if (result?.ok) onRetried();
            else setError(result?.message ?? 'the retry did not start');
          })
        }
      >
        Try again
      </Button>
    </div>
  );
}

function SearchStep({
  profile,
  overview,
  keywords: savedKeywords,
  locationKey: savedLocation,
  onChangeRoles,
}: {
  profile: ActiveProfile | null;
  overview: RoleCvOverview;
  keywords: string;
  locationKey: string;
  onChangeRoles(): void;
}) {
  const id = useId();
  const router = useRouter();
  const { enabledSources, onSource } = useFactoryControls();
  const [keywords, setKeywords] = useState(savedKeywords);
  const [locationKey, setLocationKey] = useState(savedLocation);
  const [recency, setRecency] = useState('7d');
  const [workModes, setWorkModes] = useState(profile?.profile.workModes ?? []);
  const [error, setError] = useState('');
  const [starting, start] = useTransition();
  const roles = overview.cvs.map((cv) => CV_ROLE_LABELS[cv.role]);

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        setError('');
        start(async () => {
          try {
            const preferred = profile
              ? await updateProfile(profile.id, { workModes })
              : { ok: true as const };
            if (!preferred.ok) {
              setError(preferred.message);
              return;
            }
            const saved = await saveSearch({ source: 'LINKEDIN', keywords, locationKey, recency });
            const enabled =
              saved.ok && !enabledSources.includes('LINKEDIN')
                ? await onSource('LINKEDIN', true)
                : saved;
            const queued = enabled.ok ? await queueRun() : enabled;
            if (!queued.ok) {
              setError(queued.message);
              return;
            }
            router.push('/');
            router.refresh();
          } catch {
            setError('Could not start the search. Try again.');
          }
        });
      }}
    >
      {(roles.length > 0 || overview.missing.length > 0) && (
        <div className="flex flex-col items-start gap-2">
          {roles.length > 0 ? (
            <p className="text-sm">
              Your profile is ready, with {roles.length} {roles.length === 1 ? 'CV' : 'CVs'} built
              from yours: <b>{roles.join(', ')}</b>. Each job is scored with the one that fits.
            </p>
          ) : (
            <p className="text-sm">
              Your CV does not support the positions you chose, so jobs are scored against your
              profile.
            </p>
          )}
          {overview.missing.length > 0 && <MissingRoles missing={overview.missing} />}
          <Button type="button" variant="outline" size="sm" onClick={onChangeRoles}>
            Change positions
          </Button>
        </div>
      )}
      <Field>
        <FieldLabel htmlFor={`${id}-keywords`}>Position to search on LinkedIn</FieldLabel>
        <Input
          id={`${id}-keywords`}
          value={keywords}
          required
          onChange={(event) => setKeywords(event.target.value)}
        />
        {roles.length > 1 && (
          <div className="flex flex-wrap gap-1">
            {roles.map((role) => (
              <button
                key={role}
                type="button"
                className="fc-chip"
                aria-pressed={keywords === role}
                onClick={() => setKeywords(role)}
              >
                {role}
              </button>
            ))}
          </div>
        )}
      </Field>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor={`${id}-location`}>Location</FieldLabel>
          <LocationCombobox
            id={`${id}-location`}
            options={locationsForSource('LINKEDIN')}
            value={locationKey}
            onValueChange={setLocationKey}
            contentClassName="dark fc-menu fc-listbox"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-recency`}>Posted</FieldLabel>
          <select
            id={`${id}-recency`}
            className="fc-select"
            value={recency}
            onChange={(event) => setRecency(event.target.value)}
          >
            {RECENCY_OPTIONS.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field>
        <FieldTitle>Work modes you accept</FieldTitle>
        <WorkModesToggle value={workModes} onChange={setWorkModes} />
        <FieldDescription>
          Jobs that state another mode are rejected. Choose none to accept any.
        </FieldDescription>
      </Field>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" className="self-start" disabled={starting}>
        {starting ? 'Starting…' : 'Start searching'}
      </Button>
      <FieldDescription>
        Change this, or add the other sources and automatic searches, in Search settings at the top
        of the app.
      </FieldDescription>
    </form>
  );
}

export function Onboarding({
  settings,
  versions,
  latest,
  profile,
  overview,
  skills,
  keywords,
  locationKey,
}: {
  settings: DesktopScoringSettings;
  versions: VersionInfo[] | null;
  latest: ImportView | null;
  profile: ActiveProfile | null;
  overview: RoleCvOverview;
  skills: SkillsData;
  keywords: string;
  locationKey: string;
}) {
  const router = useRouter();
  const hasProfile = profile !== null;
  const [step, setStep] = useState<Step>(hasProfile ? 2 : latest && settings.ai?.model ? 1 : 0);
  const [importId, setImportId] = useState(latest?.id ?? null);
  const [view, setView] = useState(latest);
  const reading = view !== null && isImportInFlight(view.status);

  useEffect(() => {
    if (importId === null || (view?.id === importId && !isImportInFlight(view.status))) return;
    let active = true;
    const poll = async () => {
      const next = await readImport(importId).catch(() => null);
      if (!active || next === null) return;
      setView(next);
      if (next.status === 'ACCEPTED' || next.status === 'PROPOSED') {
        router.refresh();
        if (hasProfile) setStep(2);
      }
    };
    void poll();
    const timer = setInterval(poll, IMPORT_POLL_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [importId, view?.id, view?.status, hasProfile, router]);

  useEffect(() => {
    if (hasProfile) setStep(2);
  }, [hasProfile]);

  useEffect(() => {
    if (latest) {
      setImportId(latest.id);
      setView(latest);
    }
  }, [latest]);

  return (
    <div className="flex flex-col gap-6">
      <ol className="fc-steps">
        {STEPS.map((label, index) => (
          <li key={label} aria-current={index === step ? 'step' : undefined}>
            <button
              type="button"
              disabled={index > step || (index === 0 && reading)}
              onClick={() => setStep(index as Step)}
            >
              <span aria-hidden>
                {index < step ? <Check strokeWidth={2.5} /> : String(index + 1)}
              </span>
              {label}
            </button>
          </li>
        ))}
      </ol>
      {step === 0 && (
        <section aria-labelledby="onboarding-step">
          <h3 id="onboarding-step" className="fc-section mb-4">
            Which AI should read your CV and score jobs?
          </h3>
          <DesktopProviderForm onboarding settings={settings} onSaved={() => setStep(1)} />
        </section>
      )}
      {step === 1 && (
        <section aria-labelledby="onboarding-step" className="flex flex-col gap-4">
          <h3 id="onboarding-step" className="fc-section">
            Your positions and your CV
          </h3>
          {view && <Reading view={view} onRetried={() => router.refresh()} />}
          {!reading && (
            <CvLibrary
              key={overview.targets.join()}
              versions={versions}
              targets={overview.targets}
              busy={false}
              onQueued={(queued) => {
                if (queued) setImportId(queued);
                else setStep(2);
                router.refresh();
              }}
            />
          )}
        </section>
      )}
      {step === 2 && (
        <section aria-labelledby="onboarding-step" className="flex flex-col gap-4">
          <SavedSkills data={skills} onlyMissing />
          <h3 id="onboarding-step" className="fc-section">
            What should we look for?
          </h3>
          <SearchStep
            key={`${profile?.id}-${overview.cvs.map((cv) => cv.role).join()}`}
            profile={profile}
            overview={overview}
            keywords={keywords}
            locationKey={locationKey}
            onChangeRoles={() => setStep(1)}
          />
        </section>
      )}
    </div>
  );
}
