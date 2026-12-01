import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * Correction learning's own state: verified origins (anchors), the pending
 * proposal queue and the daily delivery record. It lives in the Git common
 * directory, shared by every worktree; answers live in the decision log.
 */

export const correctionCategorySchema = z.enum([
  "spacing",
  "color",
  "type",
  "copy",
]);
export type CorrectionCategory = z.infer<typeof correctionCategorySchema>;

const sha = z.string().regex(/^[a-f0-9]{40,64}$/);

export const anchoredValueSchema = z
  .object({
    /** Repository-relative. */
    path: z.string().min(1),
    subject: z.string().min(1),
    category: correctionCategorySchema,
    value: z.string(),
    agentSha: sha,
    /** Committer time of the agent commit, unix seconds. */
    agentCommittedAt: z.number().int().nonnegative(),
    /** Legacy branch-independent flag; ignored when scanning. */
    spent: z.boolean().optional(),
    /** Commit that ended ownership without a proposal, on its history only. */
    spentAt: sha.optional(),
    /** Where the value entered history, once found; rechecked each scan. */
    originSha: sha.optional(),
    landed: z.boolean().optional(),
  })
  .strict();
export type AnchoredValue = z.infer<typeof anchoredValueSchema>;

export const anchorSchema = z
  .object({
    verifiedSha: sha,
    recordedAt: z.iso.datetime(),
    source: z.enum(["gate", "verify"]),
    agentShas: z.array(sha),
    values: z.array(anchoredValueSchema),
  })
  .strict();
export type Anchor = z.infer<typeof anchorSchema>;

export const anchorsFileSchema = z
  .object({ version: z.literal(1), anchors: z.array(anchorSchema) })
  .strict();

export const occurrenceSchema = z
  .object({
    path: z.string().min(1),
    subject: z.string().min(1),
    before: z.string(),
    after: z.string(),
  })
  .strict();
export type Occurrence = z.infer<typeof occurrenceSchema>;

export const proposalSchema = z
  .object({
    id: z.string().regex(/^correction-[a-f0-9]{12}$/),
    /** sha256 the id is cut from. */
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    category: correctionCategorySchema,
    statement: z.string().min(1),
    occurrences: z.array(occurrenceSchema).min(1),
    humanSha: sha,
    /** Where the agent's value entered HEAD's history. */
    originSha: sha,
    agentSha: sha,
    /** True when the origin is a landed (squashed or rebased) commit. */
    landed: z.boolean(),
    verifiedSha: sha,
  })
  .strict();
export type CorrectionProposal = z.infer<typeof proposalSchema>;

/** What the last scan read: unchanged, the queue stands without a rescan. */
export const scanMarkerSchema = z
  .object({
    head: sha,
    /** sha256 of anchors.json as the scan left it. */
    anchors: z.string().regex(/^[a-f0-9]{64}$/),
    /** The configured agent authors, normalised. */
    agentAuthors: z.array(z.string()),
  })
  .strict();
export type ScanMarker = z.infer<typeof scanMarkerSchema>;

export const queueFileSchema = z
  .object({
    version: z.literal(1),
    proposals: z.array(proposalSchema),
    scanned: scanMarkerSchema.optional(),
    diagnostics: z.array(z.string()).optional(),
  })
  .strict();
export type QueueFile = z.infer<typeof queueFileSchema>;

export const deliveryFileSchema = z
  .object({
    version: z.literal(1),
    lastBatchAt: z.iso.datetime().optional(),
    shownAt: z.record(z.string(), z.iso.datetime()),
  })
  .strict();
export type Delivery = z.infer<typeof deliveryFileSchema>;

/** Stable over the substitution and its commits; no time, no line numbers. */
export function proposalIdentity(options: {
  category: CorrectionCategory;
  occurrences: readonly Occurrence[];
  humanSha: string;
  originSha: string;
}): { id: string; fingerprint: string } {
  const occurrences = sortOccurrences(options.occurrences).map((item) => [
    item.path,
    item.subject,
    item.before,
    item.after,
  ]);
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        "idiom-correction-v1",
        options.category,
        occurrences,
        options.humanSha,
        options.originSha,
      ]),
    )
    .digest("hex");
  return { id: `correction-${fingerprint.slice(0, 12)}`, fingerprint };
}

export function sortOccurrences(
  occurrences: readonly Occurrence[],
): Occurrence[] {
  const key = (item: Occurrence) =>
    [item.path, item.subject, item.before, item.after].join("\0");
  return [...occurrences].sort((a, b) => key(a).localeCompare(key(b)));
}

/** Literal and scoped: the file, the substitution and how many places. */
export function correctionStatement(
  occurrences: readonly Occurrence[],
): string {
  const [first] = occurrences;
  if (first === undefined) return "";
  const places =
    occurrences.length === 1 ? "" : ` (${occurrences.length} places)`;
  return `${first.path}: ${quoted(first.after)} instead of ${quoted(first.before)}${places}`;
}

function quoted(value: string): string {
  return /^[\w:./#%()-]+$/.test(value) ? value : JSON.stringify(value);
}
