import { z } from "zod";

export const ratingAnswers = ["real", "wrong", "unsure"] as const;
export type RatingAnswer = (typeof ratingAnswers)[number];

/**
 * One person's judgment of one finding, a line of `.idiom/ratings.jsonl`.
 * Plain `z.object`, so a later additive field never breaks an older reader.
 */
export const ratingSchema = z.object({
  version: z.literal(1),
  /** The finding's identity: the fingerprint across runs, else its id. */
  finding: z.object({ id: z.string().min(1), fingerprint: z.string() }),
  /** The finding's rule; absent for model critique. */
  rule: z.string().optional(),
  runId: z.string().min(1),
  answer: z.enum(ratingAnswers),
  at: z.iso.datetime(),
  /** Only a person at a terminal records ratings. */
  rater: z.literal("person"),
});
export type Rating = z.infer<typeof ratingSchema>;
