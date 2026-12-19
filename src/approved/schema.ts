import { z } from "zod";

/**
 * The approved-look contract shared by capture (what the in-page walk
 * records), the committed store (what `idiom approve` writes) and the
 * `approved-look` check (what it compares).
 */

/** Approved controls measured per tuple. */
export const APPROVED_LOOK_CAP = 200;
/**
 * Copies of a repeated-group approval measured per tuple: every copy up to
 * this bound, an evenly spaced sample across the whole group above it.
 */
export const COPIES_CAP = 200;

const px = z.number().finite();
const sides = z.tuple([px, px, px, px]);

const rectSchema = z.object({ x: px, y: px, width: px, height: px }).strict();

const borderSchema = z
  .object({
    /** top, right, bottom, left (CSS px). */
    width: sides,
    /** Style and colour of the widest side. */
    style: z.string().max(40),
    color: z.string().max(80),
  })
  .strict();

/** A text element's own frame: its border box and what it draws. */
const textFrameSchema = z
  .object({
    /** Relative to the control's border box. */
    rect: rectSchema,
    radius: sides,
    border: borderSchema,
    fill: z.string().max(200),
    /** top, right, bottom, left (CSS px). */
    padding: sides,
  })
  .strict();
export type ApprovedTextFrame = z.infer<typeof textFrameSchema>;

export const approvedPartKinds = [
  "text",
  "image",
  "icon",
  "control",
  "frame",
] as const;
export type ApprovedPartKind = (typeof approvedPartKinds)[number];

export const approvedLookPartSchema = z
  .object({
    kind: z.enum(approvedPartKinds),
    /** Text parts: whitespace-collapsed, at most 60 characters. */
    text: z.string().max(60).optional(),
    /** Text parts: first family, lower-cased and unquoted. */
    font: z
      .object({
        family: z.string().max(120),
        weight: z.number().finite(),
        size: px,
      })
      .strict()
      .optional(),
    /** Relative to the control's border box. */
    rect: rectSchema,
    /** Frame parts only. */
    radius: sides.optional(),
    border: borderSchema.optional(),
    fill: z.string().max(200).optional(),
    /**
     * Text parts: the text element's own frame, when it draws a border,
     * fill, shadow, radius or padding (fingerprint version 2+).
     */
    frame: textFrameSchema.optional(),
  })
  .strict();
export type ApprovedLookPart = z.infer<typeof approvedLookPartSchema>;

export const approvedLookFingerprintSchema = z
  .object({
    /** 1: before label frames were recorded; 2: text parts carry `frame`. */
    version: z.union([z.literal(1), z.literal(2)]),
    box: z.object({ width: px, height: px }).strict(),
    /** top-left, top-right, bottom-right, bottom-left (CSS px). */
    radius: sides,
    border: borderSchema,
    /** Normalised background colour, plus `+image` with a background image. */
    fill: z.string().max(200),
    /** top, right, bottom, left (CSS px). */
    padding: sides,
    /** At most 16, in visual reading order. */
    parts: z.array(approvedLookPartSchema).max(16),
    /** Between consecutive parts, along the axis that separates them. */
    gaps: z.array(px).max(15),
  })
  .strict();
export type ApprovedLookFingerprint = z.infer<
  typeof approvedLookFingerprintSchema
>;

export const approvedLookObservationSchema = z.discriminatedUnion("status", [
  z
    .object({
      target: z.string().min(1).max(400),
      status: z.literal("found"),
      match: z.enum(["selector", "name"]),
      selector: z.string(),
      name: z.string().max(120),
      /** Document coordinates, CSS px. */
      rect: rectSchema,
      fingerprint: approvedLookFingerprintSchema,
      /**
       * Grouped approvals only: every other visible element matching the
       * group's selector and state attributes, or an evenly spaced sample of
       * `COPIES_CAP` of them when there are more.
       */
      copies: z
        .array(
          z
            .object({
              selector: z.string(),
              rect: rectSchema,
              fingerprint: approvedLookFingerprintSchema,
            })
            .strict(),
        )
        .max(COPIES_CAP)
        .optional(),
      /** Grouped approvals only: every visible copy, measured or not. */
      copiesSeen: z.number().int().min(0).optional(),
    })
    .strict(),
  z
    .object({
      target: z.string().min(1).max(400),
      status: z.enum(["missing", "ambiguous"]),
      reason: z.string().max(400),
      /** At most 5 selectors of the elements the target matched. */
      candidates: z.array(z.string()).max(5).optional(),
    })
    .strict(),
]);
export type ApprovedLookObservation = z.infer<
  typeof approvedLookObservationSchema
>;

/**
 * Every approvable control in a state, recorded by `idiom approve --all`'s
 * capture: a target that resolves back to exactly this control (absent with
 * `skipped`), its look, and the key that groups repeated copies.
 */
export const approvedLookDiscoverySchema = z
  .object({
    controls: z
      .array(
        z
          .object({
            target: z.string().min(1).max(400).optional(),
            match: z.enum(["selector", "name"]).optional(),
            selector: z.string(),
            name: z.string().max(120),
            /** Document coordinates, CSS px. */
            rect: rectSchema,
            fingerprint: approvedLookFingerprintSchema.optional(),
            /**
             * `tag.class…`, `tag[data-testid="…"]` or `tag[role="…"]`; empty
             * when the control never groups (a form field, or no signature).
             */
            groupSelector: z.string().max(2000),
            /** State attributes (`aria-selected`, `disabled`, …) present on it. */
            attributes: z.record(z.string(), z.string().max(200)),
            /** Visible elements matching `groupSelector` with equal attributes. */
            groupMatches: z.number().int().min(0),
            skipped: z.string().max(400).optional(),
          })
          .strict(),
      )
      .max(600),
    /** More candidates than the 600 recorded. */
    truncated: z.boolean(),
  })
  .strict();
export type ApprovedLookDiscovery = z.infer<typeof approvedLookDiscoverySchema>;

/** What capture measures for one approved control. */
export type ApprovedLookTarget = {
  target: string;
  /** Repeated-group approvals: also measure every copy. */
  group?: { selector: string; attributes: Record<string, string> } | undefined;
};

const segment = z
  .string()
  .min(1)
  .refine(
    (value) =>
      !value.includes("/") && !value.includes("\\") && !value.includes(".."),
    "must not contain path separators or ..",
  );

export const approvedGroupSchema = z
  .object({
    selector: z.string().min(1).max(400),
    attributes: z.record(z.string(), z.string()),
    /** The group's size when approved; informational. */
    copies: z.number().int().min(1),
  })
  .strict();

export const approvedLookEntrySchema = z
  .object({
    viewport: segment,
    colorScheme: z.enum(["light", "dark"]),
    fingerprint: approvedLookFingerprintSchema,
    /** Store-relative crop path: `<flow>/<id>--<viewport>--<scheme>.png`. */
    crop: z.string().min(1),
    /**
     * A repeated-group approval at this viewport and scheme: the control is
     * the representative, and every visible element matching `selector`
     * with these state `attributes` is compared with it on style. Absent:
     * the control is approved on its own here.
     */
    group: approvedGroupSchema.optional(),
  })
  .strict();

export const approvedControlSchema = z
  .object({
    id: segment,
    state: z.string().min(1),
    target: z.string().min(1).max(400),
    match: z.enum(["selector", "name"]),
    selector: z.string(),
    name: z.string().max(120),
    approvedAt: z.iso.datetime(),
    commit: z.string(),
    runId: z.string(),
    /**
     * Legacy: a repeated group applying to every look, as the first
     * `idiom approve --all` wrote it. Read, never written; a look's own
     * `group` wins.
     */
    group: approvedGroupSchema.optional(),
    /** `all`: written by `idiom approve --all`, which replaces its own set. */
    source: z.literal("all").optional(),
    /**
     * The person's words approving this look, verbatim; written when given
     * (`--reason`, MCP `reason`).
     */
    reason: z.string().min(1).optional(),
    looks: z.array(approvedLookEntrySchema).min(1),
  })
  .strict();
export type ApprovedControl = z.infer<typeof approvedControlSchema>;
export type ApprovedLookEntry = ApprovedControl["looks"][number];
export type ApprovedGroup = z.infer<typeof approvedGroupSchema>;

/** The group a control answers to at one look: the look's, else the legacy one. */
export function effectiveGroup(
  control: ApprovedControl,
  look: ApprovedLookEntry,
): ApprovedGroup | undefined {
  return look.group ?? control.group;
}

export const approvedFileSchema = z
  .object({
    version: z.literal(1),
    flow: z.string().min(1),
    controls: z.array(approvedControlSchema),
  })
  .strict();
export type ApprovedFile = z.infer<typeof approvedFileSchema>;

export type ApprovedLookTolerances = {
  size: number;
  fontSize: number;
  padding: number;
  gap: number;
  radius: number;
  border: number;
  position: number;
  fontWeight: number;
};

export type ApprovedLookConfig = {
  enabled: boolean;
  tolerances: ApprovedLookTolerances;
};
