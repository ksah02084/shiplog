import type { PersonRow } from '@shiplog/db/read';
import { slotClass } from '../charts/palette';
import { BotBadge, UnlinkedBadge } from '../ui/badge';
import { Avatar } from './avatar';
import { PersonLink } from './entity-links';

interface PersonCellProps {
  owner: string;
  name: string;
  person: Pick<PersonRow, 'identity' | 'displayName' | 'avatarUrl' | 'isUnlinked'>;
  /** Colour slot (1-7) of the person on this page's charts; null for everyone else. */
  slot: number | null;
  range: string;
  isBot?: boolean;
}

/**
 * Person name cell: avatar, the colour the person has on the charts (identity key, never the only
 * carrier), the name as a link and the unlinked / bot badge.
 */
export function PersonCell({ owner, name, person, slot, range, isBot = false }: PersonCellProps) {
  return (
    <span className="inline-flex max-w-full items-center gap-2">
      <Avatar name={person.displayName} url={person.avatarUrl} />
      {slot === null ? null : (
        <span aria-hidden="true" data-slot={slot} className={`person-swatch ${slotClass(slot)}`} />
      )}
      {/* Truncated on a phone, where the sticky name column must leave room for the figures. */}
      <span className="min-w-0 max-w-[7rem] truncate sm:max-w-none" title={person.displayName}>
        <PersonLink owner={owner} name={name} identity={person.identity} range={range}>
          {person.displayName}
        </PersonLink>
      </span>
      {person.isUnlinked ? <UnlinkedBadge /> : null}
      {isBot ? <BotBadge /> : null}
    </span>
  );
}
