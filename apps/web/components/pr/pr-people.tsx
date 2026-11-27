import type { PrPerson } from '@shiplog/db/read';
import { PersonLink } from '../data/entity-links';
import { BotBadge, UnlinkedBadge } from '../ui/badge';

/**
 * A person on the PR page: a link to their page in the run, or their name alone when the run has
 * no page for them (so no link on the page ever leads to a 404), with the bot and unlinked badges.
 */
export function PrPersonLabel({
  owner,
  name,
  person,
}: {
  owner: string;
  name: string;
  person: PrPerson;
}) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {person.hasPage ? (
        <PersonLink owner={owner} name={name} identity={person.identity}>
          {person.displayName}
        </PersonLink>
      ) : (
        <span>{person.displayName}</span>
      )}
      {person.isBot ? <BotBadge /> : null}
      {person.isUnlinked ? <UnlinkedBadge /> : null}
    </span>
  );
}
