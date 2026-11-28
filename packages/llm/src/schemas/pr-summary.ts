import { PR_KINDS } from '@shiplog/core';
import { z } from 'zod';

/** Per-PR summary (METRICS §8.6). Stored as `pr_summaries.output`. */
export const PrSummarySchema = z.object({
  one_line: z.string().min(1).max(120),
  kind: z.enum(PR_KINDS as [(typeof PR_KINDS)[number], ...(typeof PR_KINDS)[number][]]),
  areas: z.array(z.string().min(1).max(40)).max(5),
});
export type PrSummary = z.infer<typeof PrSummarySchema>;
