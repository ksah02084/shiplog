// Helpers of the pull request page. Pure, so they are unit-tested.

/**
 * Whether the file list adds up to the changed-lines figure the analysis stored. The list is
 * classified now (HEAD classes for files that still exist, names for the rest); the figure was
 * computed with the classification of the run, so they can differ, for example after a
 * `.gitattributes` change. Within half a line they agree.
 */
export function classificationDiffers(countedLines: number, linesEffective: number): boolean {
  return Math.abs(countedLines - linesEffective) >= 0.5;
}
