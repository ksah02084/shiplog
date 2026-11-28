import { z } from 'zod';

// `prs` may be empty here on purpose: dropping claims without citations is the citation
// validator's job (METRICS §8.6), which counts them, rather than a schema failure and a retry.
const prs = z.array(z.number().int().positive()).max(20);

const ClaimSchema = z.object({ text: z.string().min(1).max(240), prs });

/** What the model returns for a person's narrative (METRICS §8.6). */
export const PersonNarrativeSchema = z.object({
  headline: ClaimSchema,
  themes: z
    .array(
      z.object({
        title: z.string().min(1).max(80),
        description: z.string().min(1).max(400),
        prs,
      }),
    )
    .max(5),
  notable: z.array(z.object({ claim: z.string().min(1).max(240), prs })).max(5),
});
export type PersonNarrativeDraft = z.infer<typeof PersonNarrativeSchema>;
