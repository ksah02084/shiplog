import { z } from 'zod';

const MAX_WORDS = 6;

/** A feature cluster name of at most six words (METRICS §8.5). */
export const ClusterNameSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(60)
    .refine((name) => name.trim().split(/\s+/).length <= MAX_WORDS, {
      message: `at most ${MAX_WORDS} words`,
    }),
});
export type ClusterName = z.infer<typeof ClusterNameSchema>;
