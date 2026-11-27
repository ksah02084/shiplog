import { Download } from 'lucide-react';
import { cn } from '../../lib/cn';
import { CopyLinkButton } from '../person/copy-link-button';
import { buttonVariants } from '../ui/button';

interface ProofActionsProps {
  /** The absolute canonical URL that "Copy link" puts on the clipboard. */
  canonicalUrl: string;
  /** The image's path (`.../opengraph-image`), or null for a private repository, which has none. */
  imageHref: string | null;
  /** The name the downloaded file is saved under. */
  imageFilename: string;
  /** A private repository's card: says who can see it. */
  isPrivate?: boolean;
}

/**
 * Copy link and Download image (UI 4.9). The download is a plain link to the image route with a
 * `download` name, so it works without JavaScript; it is left out for a private repository, whose
 * image is the generic one and tells nothing about the card, and the line says who can see it
 * instead. Hidden in print.
 */
export function ProofActions({
  canonicalUrl,
  imageHref,
  imageFilename,
  isPrivate = false,
}: ProofActionsProps) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-2 print:hidden">
      <CopyLinkButton url={canonicalUrl} />
      {imageHref ? (
        <a
          href={imageHref}
          download={imageFilename}
          className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }))}
        >
          <Download aria-hidden="true" />
          Download image
        </a>
      ) : null}
      {isPrivate ? (
        <p className="text-xs text-fg-muted">Visible to anyone who can reach this deployment.</p>
      ) : null}
    </div>
  );
}
