'use client';

import { isAppError, parseRepoUrl, userMessage } from '@shiplog/core/client';
import { AlertCircle } from 'lucide-react';
import { useActionState, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { type AnalyzeState, analyzeRepo } from '../../app/actions';
import { Button } from '../ui/button';
import { Input } from '../ui/input';

function SubmitButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending}>
      {pending ? 'Starting…' : label}
    </Button>
  );
}

interface AnalyzeFormProps {
  /** Pre-filled and hidden: the form becomes a single "Analyze" / "Try again" button. */
  repo?: string;
  submitLabel?: string;
}

/** The user-facing message when `input` is not a repository address, else null. */
function clientError(input: string): string | null {
  try {
    parseRepoUrl(input.trim());
    return null;
  } catch (error) {
    if (isAppError(error, 'INVALID_REPO_URL')) return userMessage('INVALID_REPO_URL');
    throw error;
  }
}

/**
 * The repository form (landing page). Progressive enhancement: with JavaScript the address is
 * checked with core's `parseRepoUrl` on blur and on submit, so a typo never leaves the page. The
 * `analyzeRepo` server action validates again and stays authoritative (the form works without
 * JavaScript); it redirects on success, and a failure is shown inline under the field.
 */
export function AnalyzeForm({ repo, submitLabel = 'Analyze' }: AnalyzeFormProps) {
  const [state, action] = useActionState<AnalyzeState, FormData>(analyzeRepo, null);
  // Controlled so a rejected submission keeps what was typed (React resets uncontrolled fields).
  const [value, setValue] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  if (repo !== undefined) {
    return (
      <form action={action} className="flex flex-col items-start gap-2">
        <input type="hidden" name="repo" value={repo} />
        <SubmitButton label={submitLabel} />
        {state ? <FormError message={state.message} id="analyze-error" /> : null}
      </form>
    );
  }

  // A server failure stays until the next submission; the local check takes precedence.
  const error = localError ?? state?.message ?? null;

  return (
    <form
      action={action}
      noValidate
      className="flex w-full max-w-xl flex-col gap-2"
      onSubmit={(event) => {
        const message = clientError(value);
        if (message) {
          event.preventDefault();
          setLocalError(message);
        }
      }}
    >
      <label htmlFor="repo" className="text-sm font-medium">
        GitHub repository
      </label>
      <div className="flex gap-2">
        <Input
          id="repo"
          name="repo"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setLocalError(null);
          }}
          onBlur={() => setLocalError(value.trim() === '' ? null : clientError(value))}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          required
          maxLength={300}
          placeholder="github.com/owner/repo or owner/repo"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'analyze-error' : undefined}
        />
        <SubmitButton label={submitLabel} />
      </div>
      {error ? <FormError message={error} id="analyze-error" /> : null}
    </form>
  );
}

function FormError({ message, id }: { message: string; id: string }) {
  return (
    <p id={id} role="alert" className="flex items-start gap-2 text-sm text-fg">
      <AlertCircle className="mt-0.5 size-4 shrink-0 text-critical" aria-hidden="true" />
      <span>{message}</span>
    </p>
  );
}
