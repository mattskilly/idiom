import { z } from "zod";
import { repeatedContainerSchema } from "../checks/artifact-schema.js";
import { interactionInventorySchema } from "../interaction-contract/schema.js";
import { findingCategories } from "../schemas/finding.js";
import { findingSeveritySchema } from "../schemas/severity.js";

const fingerprint = z.string().regex(/^[0-9a-f]+$/);
export const baselineFindingSchema = z
  .object({
    fingerprint,
    aliases: z.array(fingerprint),
    category: z.enum(findingCategories),
    rule: z.string(),
    severity: findingSeveritySchema,
    selector: z.string(),
    /** Inventoried interactions whose subtree held the finding's element. */
    within: z.array(z.string()).optional(),
  })
  .strict();
export const baselineTupleSchema = z
  .object({
    state: z.string().min(1),
    viewport: z.string().min(1),
    colorScheme: z.enum(["light", "dark"]).optional(),
    combination: z.string().min(1).optional(),
    findings: z.array(baselineFindingSchema),
    interactionContract: interactionInventorySchema.optional(),
    receiptEvidence: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    /** Repeated containers with per-item signatures; absent in older records. */
    repeatedContainers: z.array(repeatedContainerSchema).max(30).optional(),
    /** Retained full-resolution crops of those containers (common state dir). */
    repeatedEvidence: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    /** Retained accessibility tree (common state dir); absent in older records. */
    a11yTree: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  })
  .strict();
export const baselineRecordSchema = z
  .object({
    commit: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
    /** The commit's git tree id: lets `baseline rebase` re-anchor after a history move. */
    tree: z
      .string()
      .regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/)
      .optional(),
    recordedAt: z.iso.datetime(),
    idiomVersion: z.string().min(1),
    configHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    tuples: z.array(baselineTupleSchema),
  })
  .strict();
export const baselineFileSchema = z
  .object({
    version: z.literal(1),
    flow: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
    records: z.array(baselineRecordSchema),
  })
  .strict();
export type BaselineFinding = z.infer<typeof baselineFindingSchema>;
export type BaselineTuple = z.infer<typeof baselineTupleSchema>;
export type BaselineRecord = z.infer<typeof baselineRecordSchema>;
export type BaselineFile = z.infer<typeof baselineFileSchema>;
