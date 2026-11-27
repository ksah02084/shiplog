'use client';

import Link from 'next/link';
import { Button } from '../ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '../ui/sheet';

export interface HowGeneratedProps {
  promptVersion: string;
  provider: string;
  model: string;
  /** The model that answered when it is not `model` (a provider-side fallback). */
  servedModel: string | null;
  claimsTotal: number;
  claimsDropped: number;
  /** Formatted date of generation. */
  generatedOn: string;
  href: string;
}

const PROVIDER_NAMES: Record<string, string> = { anthropic: 'Anthropic', gemini: 'Gemini' };

/**
 * "How is this generated" drawer for the narrative (UI 4.5, METRICS 8.6): who wrote it (provider,
 * model, prompt version), what the model was and was not given, the citation rule, and how many
 * claims that rule removed. Plain text only.
 */
export function HowGeneratedSheet(props: HowGeneratedProps) {
  const kept = Math.max(0, props.claimsTotal - props.claimsDropped);
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="ghost" size="sm">
          How is this generated
        </Button>
      </SheetTrigger>
      <SheetContent className="overflow-y-auto">
        <SheetTitle>How is this generated</SheetTitle>
        <SheetDescription>
          A language model wrote this summary from the one-line summaries of the merged pull
          requests credited to this person, plus a few counts such as how many were merged and when.
          The one-line summaries on pull requests are written the same way, one pull request at a
          time.
        </SheetDescription>
        <section className="flex flex-col gap-1 text-sm">
          <h3 className="font-medium">What is sent</h3>
          <p className="text-fg-muted">
            For a pull request summary: its title and description (the first 4,000 characters, sent
            as written), labels, the names of the files it changed with line counts, the first
            commit subjects and the titles of linked issues. For a person&apos;s summary: the
            one-line summaries of their merged pull requests, each with its number, merge date, kind
            and area tags, plus counts such as pull requests merged and active weeks. Text is sent
            as quoted data, and the answer must fit a fixed format.
          </p>
        </section>
        <section className="flex flex-col gap-1 text-sm">
          <h3 className="font-medium">What is not sent</h3>
          <p className="text-fg-muted">
            Source code, diffs, and review comments. Commit author email addresses are never sent.
            Generated text never changes a metric, except that a pull request whose title and labels
            give no kind takes the kind its summary suggests, marked as such.
          </p>
        </section>
        <section className="flex flex-col gap-1 text-sm">
          <h3 className="font-medium">Citation rule</h3>
          <p className="text-fg-muted">
            Every claim must cite pull requests that are credited to this person in this analysis. A
            claim without a citation, one that cites someone else&apos;s pull request, or one that
            mentions a pull request number it did not cite is removed before anything is shown.
          </p>
        </section>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-fg-muted">Provider</dt>
          <dd>{PROVIDER_NAMES[props.provider] ?? props.provider}</dd>
          <dt className="text-fg-muted">Model</dt>
          <dd className="break-words">{props.model}</dd>
          {props.servedModel && props.servedModel !== props.model ? (
            <>
              <dt className="text-fg-muted">Answered by</dt>
              <dd className="break-words">{props.servedModel}</dd>
            </>
          ) : null}
          <dt className="text-fg-muted">Prompt version</dt>
          <dd className="font-mono">{props.promptVersion}</dd>
          <dt className="text-fg-muted">Generated</dt>
          <dd>{props.generatedOn}</dd>
          <dt className="text-fg-muted">Claims</dt>
          <dd>
            {kept} kept, {props.claimsDropped} dropped, of {props.claimsTotal}
          </dd>
        </dl>
        <Link href={props.href}>Read the full definition</Link>
      </SheetContent>
    </Sheet>
  );
}
