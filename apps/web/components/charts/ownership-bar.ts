import { formatInteger, formatShare } from '../../lib/format';

// The ownership bar (UI 2.4): one 100% horizontal bar of an area's source and test lines, split
// between the people who hold them. Pure: it turns the DTO's rows into segments (and a text
// summary for the accessible name); the view draws them, and the owners table is the table
// alternative.

export interface OwnershipBarOwner {
  personId: number;
  name: string;
  /** The person's colour slot (1-7), or null: they are one of the Others. */
  slot: number | null;
  /** Surviving lines at HEAD. */
  lines: number;
}

export interface OwnershipBarInput {
  /** All source and test lines of the area at HEAD: the denominator of every share. */
  totalLines: number;
  /** People (bots left out), most lines first. */
  owners: readonly OwnershipBarOwner[];
  /** People beyond `owners`, summed. */
  otherPeople: { count: number; lines: number } | null;
  /** Automated contributors, summed. */
  bots: { count: number; lines: number } | null;
  /** Lines nobody is credited with. */
  unattributedLines: number;
}

export interface OwnershipSegment {
  /** Stable key for React lists. */
  key: string;
  kind: 'person' | 'others' | 'unattributed';
  /** Plain text; the view escapes it as any text node. */
  label: string;
  /** Colour slot of a named person; null for Others and unattributed lines. */
  slot: number | null;
  lines: number;
  /** Share of the bar, in [0, 1]. */
  share: number;
}

export interface OwnershipBar {
  segments: OwnershipSegment[];
  /** The lines the bar stands for: the area's, or the segments' sum when that is more. */
  totalLines: number;
}

/** Slots beyond the seven named colours do not exist; anything else is an Other (UI 2.2). */
const MAX_SLOT = 7;

/**
 * Segments of the bar: each person with a colour slot gets their own, in the order given (most
 * lines first); everyone else, the people beyond the table's limit and the bots are summed into
 * one neutral "Others" segment, and lines nobody holds are "Not attributed". A segment without
 * lines is left out. Shares are of the area's lines, so the segments add up to at most 100%.
 */
export function buildOwnershipBar(input: OwnershipBarInput): OwnershipBar {
  const named = input.owners.filter(
    (owner) => owner.lines > 0 && owner.slot !== null && owner.slot >= 1 && owner.slot <= MAX_SLOT,
  );
  const namedIds = new Set(named.map((owner) => owner.personId));
  const othersLines =
    input.owners
      .filter((owner) => !namedIds.has(owner.personId))
      .reduce((total, owner) => total + owner.lines, 0) +
    (input.otherPeople?.lines ?? 0) +
    (input.bots?.lines ?? 0);
  const unattributed = Math.max(0, input.unattributedLines);

  const parts: Omit<OwnershipSegment, 'share'>[] = [
    ...named.map(
      (owner): Omit<OwnershipSegment, 'share'> => ({
        key: `person-${owner.personId}`,
        kind: 'person',
        label: owner.name,
        slot: owner.slot,
        lines: owner.lines,
      }),
    ),
    ...(othersLines > 0
      ? [
          {
            key: 'others',
            kind: 'others' as const,
            label: 'Others',
            slot: null,
            lines: othersLines,
          },
        ]
      : []),
    ...(unattributed > 0
      ? [
          {
            key: 'unattributed',
            kind: 'unattributed' as const,
            label: 'Not attributed',
            slot: null,
            lines: unattributed,
          },
        ]
      : []),
  ];
  const sum = parts.reduce((total, part) => total + part.lines, 0);
  const totalLines = Math.max(input.totalLines, sum);
  return {
    totalLines,
    segments: parts.map((part) => ({
      ...part,
      share: totalLines > 0 ? part.lines / totalLines : 0,
    })),
  };
}

/** The bar in words, for its accessible name. */
export function summarizeOwnershipBar(bar: OwnershipBar): string {
  if (bar.segments.length === 0) return 'This area has no source or test lines.';
  const parts = bar.segments.map((segment) => `${segment.label} ${formatShare(segment.share)}`);
  return `Ownership of ${formatInteger(bar.totalLines)} lines: ${parts.join(', ')}.`;
}
