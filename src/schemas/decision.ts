import { z } from "zod";
import { actorSchema } from "../decisions/actor.js";
import { contractRoleSchema } from "../interaction-contract/schema.js";
import { rulingResolutionSchema } from "./ruling.js";
import { findingSeveritySchema } from "./severity.js";

export const decisionProvenanceSchema = z
  .object({
    build: z.string().trim().min(1),
    escalation: z.string().trim().min(1).optional(),
  })
  .strict();

export const rulingDecisionSchema = z
  .object({
    at: z.iso.datetime(),
    commit: z.string(),
    findingId: z.string(),
    fingerprint: z.string(),
    decision: z.literal("ruling"),
    actor: z.string().default("human"),
    agent: z.string().min(1).optional(),
    reason: z.string().trim().min(1),
    resolution: rulingResolutionSchema,
    provenance: decisionProvenanceSchema.optional(),
  })
  .strict()
  .refine(
    (record) =>
      record.fingerprint === record.resolution.fingerprint &&
      record.findingId === record.resolution.id,
    "ruling identity must match its resolution",
  );
export type RulingDecision = z.infer<typeof rulingDecisionSchema>;

export const decisionSchema = z
  .object({
    at: z.iso.datetime(),
    commit: z.string(),
    findingId: z.string(),
    fingerprint: z.string(),
    decision: z.enum(["accept", "reject"]),
    scope: z.enum(["instance", "rule"]).default("instance"),
    reason: z.string().optional(),
    actor: z.string().default("human"),
    agent: z.string().min(1).optional(),
    provenance: decisionProvenanceSchema.optional(),
    /** `decide --choose`: the reference a person chose where several disagreed. */
    designChoice: z
      .object({
        flow: z.string().min(1),
        state: z.string().min(1),
        colorScheme: z.enum(["light", "dark"]).optional(),
        decisionKey: z.string().min(1),
        reference: z.string().min(1),
      })
      .strict()
      .optional(),
  })
  .strict();

export type Decision = z.infer<typeof decisionSchema>;

const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "expected a YYYY-MM-DD date")
  .refine(
    (value) => new Date(`${value}T00:00:00Z`).toISOString().startsWith(value),
    "expected a real calendar date",
  );

/**
 * `decide --ack`: a real problem tracked elsewhere. Not a judgment, so it
 * never reads as an accept or a reject; it only keeps the finding out of the
 * gate until it lapses.
 */
export const acknowledgementSchema = z
  .object({
    at: z.iso.datetime(),
    commit: z.string(),
    findingId: z.string(),
    fingerprint: z.string(),
    decision: z.enum(["acknowledge", "unacknowledge"]),
    /** A ticket id or URL; `unacknowledge` echoes the one it removed. */
    reference: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .refine((value) => !/[\r\n]/.test(value), "must be a single line"),
    /** Inclusive: the acknowledgement lapses the day after. */
    until: calendarDate.optional(),
    note: z.string().optional(),
    /** What was acknowledged; a later occurrence that differs materially lapses it. */
    evidence: z
      .object({
        severity: findingSeveritySchema,
        rule: z.string().optional(),
        category: z.string(),
      })
      .strict()
      .optional(),
    actor: z.string().default("human"),
    agent: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((record, context) => {
    if (record.decision === "acknowledge" && record.evidence === undefined)
      context.addIssue({
        code: "custom",
        path: ["evidence"],
        message: "an acknowledgement records the evidence it covers",
      });
  });

export type Acknowledgement = z.infer<typeof acknowledgementSchema>;

export const attributionCorrectionSchema = z
  .object({
    at: z.iso.datetime(),
    commit: z.string(),
    findingId: z.string(),
    fingerprint: z.string(),
    decision: z.literal("reattribute"),
    target: z
      .object({
        line: z.number().int().positive(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict(),
    actor: actorSchema,
    agent: z.string().min(1).optional(),
    note: z.string().trim().min(1),
  })
  .strict()
  .refine(
    (record) => record.actor !== "human" || record.agent === undefined,
    "human corrections cannot carry an agent label",
  );
export type AttributionCorrection = z.infer<typeof attributionCorrectionSchema>;
export type OrdinaryDecision = Decision | Acknowledgement | RulingDecision;

/**
 * `decide --ratify`: a person accepts one loosened check setting (a
 * tolerance raised, a rule disabled, ...) so the gate judges it again. Not
 * a finding decision: finding views, listings and reattribution skip it.
 * `findingId` and `fingerprint` key it, so older CLIs skip it as unknown.
 */
export const ratificationSchema = z
  .object({
    at: z.iso.datetime(),
    commit: z.string(),
    /** `config:<file>#<path>` */
    findingId: z.string().min(1),
    /** sha256 of file, path, from and to. */
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    decision: z.literal("ratify"),
    subject: z
      .object({
        file: z.enum([".idiom/project.json", ".idiom/rules.json"]),
        path: z.string().min(1),
        from: z.string(),
        to: z.string(),
      })
      .strict(),
    reason: z.string().trim().min(12),
    actor: actorSchema,
    agent: z.string().min(1).optional(),
  })
  .strict();
export type Ratification = z.infer<typeof ratificationSchema>;

export const contractRemovalDecisionSchema = z
  .object({
    at: z.iso.datetime(),
    commit: z.string(),
    findingId: z.string().min(1),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    decision: z.literal("contract-removal"),
    subject: z
      .object({ role: contractRoleSchema, name: z.string().trim().min(1) })
      .strict(),
    reason: z.string().trim().min(12),
    actor: actorSchema,
    agent: z.string().min(1).optional(),
  })
  .strict();
export type ContractRemovalDecision = z.infer<
  typeof contractRemovalDecisionSchema
>;

/**
 * `idiom start`: one answer to a design-intent question. Not a finding
 * decision: finding views and reattribution skip it. The latest record per
 * question wins; `findingId` and `fingerprint` key it, so older CLIs skip it
 * as unknown.
 */
export const intentDecisionSchema = z
  .object({
    at: z.iso.datetime(),
    commit: z.string(),
    /** `intent:<question id>` */
    findingId: z.string().regex(/^intent:[a-z][a-z-]*$/),
    /** sha256 of "idiom-intent-v1", the question id and the answer. */
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    decision: z.literal("intent"),
    subject: z
      .object({
        question: z.string().min(1),
        prompt: z.string().min(1),
        number: z.number().int().positive(),
        answer: z.string().trim().min(1),
        source: z.enum(["answered", "recommended"]),
      })
      .strict(),
    actor: actorSchema,
    agent: z.string().min(1).optional(),
  })
  .strict();
export type IntentDecision = z.infer<typeof intentDecisionSchema>;

/**
 * `learn --accept-correction` / `--decline-correction`: a person's answer to
 * a proposal learned from their own edit of an agent's verified UI change.
 * Not a finding decision: finding views and reattribution skip it. An accept
 * reads as remembered taste; a decline only stops the same proposal.
 */
export const correctionDecisionSchema = z
  .object({
    at: z.iso.datetime(),
    /** The person's correcting commit. */
    commit: z.string(),
    /** `correction:<proposal id>` */
    findingId: z.string().regex(/^correction:correction-[a-f0-9]{12}$/),
    /** sha256 of the substitution and its commits. */
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    decision: z.literal("correction"),
    outcome: z.enum(["accept", "decline"]),
    subject: z
      .object({
        category: z.enum(["spacing", "color", "type", "copy"]),
        statement: z.string().min(1),
        occurrences: z
          .array(
            z
              .object({
                path: z.string().min(1),
                subject: z.string().min(1),
                before: z.string(),
                after: z.string(),
              })
              .strict(),
          )
          .min(1),
        evidence: z
          .object({
            humanSha: z.string().min(1),
            originSha: z.string().min(1),
            agentSha: z.string().min(1),
            landed: z.boolean(),
            verifiedSha: z.string().min(1),
          })
          .strict(),
      })
      .strict(),
    reason: z.string().trim().min(1),
    actor: actorSchema,
    agent: z.string().min(1).optional(),
  })
  .strict();
export type CorrectionDecision = z.infer<typeof correctionDecisionSchema>;

/**
 * `decide --repeated-change --keep|--revert`: a person's answer to a large
 * change made the same way to most items of a repeated container. Not a
 * finding decision: finding views and reattribution skip it. A keep stops
 * the same question; a revert is recorded for the agent and asks again
 * while the change remains.
 */
export const repeatedChangeDecisionSchema = z
  .object({
    at: z.iso.datetime(),
    commit: z.string(),
    /** `repeated-change:<fingerprint>` */
    findingId: z.string().regex(/^repeated-change:[a-f0-9]{64}$/),
    /** sha256 of the flow, container selector and change kinds. */
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    decision: z.literal("repeated-change"),
    outcome: z.enum(["keep", "revert"]),
    subject: z
      .object({
        flow: z.string(),
        selector: z.string().min(1),
        name: z.string(),
        kinds: z.array(z.string().min(1)).min(1),
      })
      .strict(),
    reason: z.string().trim().min(12),
    actor: actorSchema,
    agent: z.string().min(1).optional(),
    provenance: decisionProvenanceSchema.optional(),
  })
  .strict();
export type RepeatedChangeDecision = z.infer<
  typeof repeatedChangeDecisionSchema
>;

/** Every known physical log record, including attribution corrections. */
export const decisionLogEntrySchema = z.union([
  decisionSchema,
  acknowledgementSchema,
  rulingDecisionSchema,
  attributionCorrectionSchema,
  ratificationSchema,
  contractRemovalDecisionSchema,
  intentDecisionSchema,
  correctionDecisionSchema,
  repeatedChangeDecisionSchema,
]);

export type DecisionLogEntry = z.infer<typeof decisionLogEntrySchema>;

export function isAcknowledgement(
  entry: DecisionLogEntry,
): entry is Acknowledgement {
  return entry.decision === "acknowledge" || entry.decision === "unacknowledge";
}
