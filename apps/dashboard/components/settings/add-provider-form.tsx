'use client';

import {
  DESKTOP_PROVIDER_DRIVERS,
  type DesktopProviderDriver,
} from '@jobs-finder/database/desktop-ai';
import { useState, useTransition } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { addDesktopProvider } from '@/lib/settings/actions';

const DRIVER_LABELS: Record<DesktopProviderDriver, string> = {
  claude: 'Claude Code CLI',
  codex: 'Codex CLI',
  opencode: 'OpenCode CLI',
  grok: 'Grok CLI',
  generic: 'Generic CLI',
};

function splitLines(value: FormDataEntryValue | null): string[] {
  return String(value ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function AddProviderForm({ disabled, onAdded }: { disabled: boolean; onAdded(): void }) {
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        setError(null);
        startSaving(async () => {
          try {
            const result = await addDesktopProvider({
              label: data.get('new-provider-label'),
              driver: data.get('new-provider-driver'),
              command: data.get('new-provider-command'),
              args: splitLines(data.get('new-provider-args')),
              modelsArgs: splitLines(data.get('new-provider-models-args')),
            });
            if (!result.ok) {
              setError(result.message);
              return;
            }
            form.reset();
            onAdded();
          } catch {
            setError('Could not add the provider. Try again.');
          }
        });
      }}
    >
      <fieldset disabled={disabled || saving}>
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor="new-provider-label">Name</FieldLabel>
            <Input id="new-provider-label" name="new-provider-label" required />
          </Field>
          <Field>
            <FieldLabel htmlFor="new-provider-driver">Type</FieldLabel>
            <select
              id="new-provider-driver"
              name="new-provider-driver"
              className="fc-select"
              defaultValue="generic"
            >
              {DESKTOP_PROVIDER_DRIVERS.map((driver) => (
                <option key={driver} value={driver}>
                  {DRIVER_LABELS[driver]}
                </option>
              ))}
            </select>
          </Field>
          <Field>
            <FieldLabel htmlFor="new-provider-command">Command</FieldLabel>
            <Input id="new-provider-command" name="new-provider-command" required />
          </Field>
          <Field>
            <FieldLabel htmlFor="new-provider-args">Arguments</FieldLabel>
            <Textarea id="new-provider-args" name="new-provider-args" rows={2} />
            <FieldDescription>One per line. Optional.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="new-provider-models-args">
              Arguments that list its models
            </FieldLabel>
            <Textarea id="new-provider-models-args" name="new-provider-models-args" rows={2} />
            <FieldDescription>One per line. Optional.</FieldDescription>
          </Field>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" variant="outline" className="self-start">
            {saving ? 'Adding…' : 'Save provider'}
          </Button>
        </FieldGroup>
      </fieldset>
    </form>
  );
}
