import { z } from "zod";
import {
  approvedLookDiscoverySchema,
  approvedLookObservationSchema,
} from "../approved/schema.js";
import { interactionInventorySchema } from "../interaction-contract/schema.js";
import {
  invariantOriginSchema,
  invariantSchema,
  invariantSelectors,
  isGroupInvariant,
} from "../schemas/invariant.js";
import { spacingTargetSchema } from "../schemas/targets.js";
import { loadingStuckSchema, visualBlankSchema } from "./blank-schema.js";
import {
  livenessArtifactSchema,
  touchReachabilityArtifactSchema,
} from "./dynamic-schema.js";
import {
  type ObservationArtifactV2,
  PENDING_MAX_PHASES,
  type PendingPhase,
  type TextSettingObservation,
} from "./types.js";

const finite = z.number().finite();
const dimension = finite.nonnegative();

const rectSchema = z
  .object({ x: finite, y: finite, width: dimension, height: dimension })
  .strict();

const stylesSchema = z
  .object({
    color: z.string(),
    backgroundColor: z.string(),
    borderTopColor: z.string(),
    borderRightColor: z.string(),
    borderBottomColor: z.string(),
    borderLeftColor: z.string(),
    borderTopWidth: z.string(),
    borderRightWidth: z.string(),
    borderBottomWidth: z.string(),
    borderLeftWidth: z.string(),
    outlineColor: z.string(),
    outlineWidth: z.string(),
    outlineStyle: z.string().optional(),
    outlineOffset: z.string().optional(),
    userSelect: z.string().optional(),
    textOverflow: z.string().optional(),
    fill: z.string(),
    stroke: z.string(),
    borderTopLeftRadius: z.string(),
    borderTopRightRadius: z.string(),
    borderBottomRightRadius: z.string(),
    borderBottomLeftRadius: z.string(),
    overflowX: z.string(),
    overflowY: z.string(),
    position: z.string(),
  })
  .strict();

const expandedStylesSchema = stylesSchema.extend({
  borderTopStyle: z.string().optional(),
  borderRightStyle: z.string().optional(),
  borderBottomStyle: z.string().optional(),
  borderLeftStyle: z.string().optional(),
  display: z.string(),
  visibility: z.string(),
  opacity: z.string(),
  fontFamily: z.string(),
  fontSize: z.string(),
  fontWeight: z.string(),
  lineHeight: z.string(),
  letterSpacing: z.string(),
  textAlign: z.string(),
  textDecorationLine: z.string(),
  textTransform: z.string(),
  whiteSpace: z.string(),
  wordBreak: z.string(),
  paddingTop: z.string(),
  paddingRight: z.string(),
  paddingBottom: z.string(),
  paddingLeft: z.string(),
  marginTop: z.string(),
  marginRight: z.string(),
  marginBottom: z.string(),
  marginLeft: z.string(),
  gap: z.string(),
  flexDirection: z.string(),
  justifyContent: z.string(),
  alignItems: z.string(),
  gridTemplateColumns: z.string(),
  boxShadow: z.string(),
  transform: z.string(),
  zIndex: z.string(),
});

const elementSchema = z
  .object({
    selector: z.string().min(1),
    tag: z.string().min(1),
    text: z.string(),
    visible: z.boolean(),
    painted: z
      .discriminatedUnion("value", [
        z.object({ value: z.literal(true) }).strict(),
        z
          .object({
            value: z.literal(false),
            reason: z.string().min(1),
            boundary: z.string().min(1).optional(),
          })
          .strict(),
      ])
      .optional(),
    spacingExcluded: z.string().min(1).optional(),
    adjacentGapExcluded: z.string().min(1).optional(),
    paintedContent: z
      .object({
        selectors: z.array(z.string()),
        width: dimension,
        height: dimension,
        clipped: z
          .object({
            text: z.array(z.string()),
            interactive: z.array(z.string()),
            marquee: z.array(z.string()),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    interactive: z.boolean(),
    enabled: z.boolean(),
    headingLevel: z.number().int().min(1).max(6).optional(),
    rect: rectSchema,
    scrollWidth: dimension,
    scrollHeight: dimension,
    clientWidth: dimension,
    clientHeight: dimension,
    outOfFlow: z.boolean(),
    inlineTextTarget: z.boolean().optional(),
    targetSizeLabels: z
      .array(
        z
          .object({
            selector: z.string().min(1),
            rects: z.array(rectSchema),
          })
          .strict(),
      )
      .optional(),
    ancestorSelectors: z.array(z.string()),
    authoredProperties: z.array(z.string()).optional(),
    tokenContext: z.number().int().min(0).optional(),
    styles: stylesSchema,
    hitTestWith: z.array(z.string()),
  })
  .strict();

export const motionStylesSchema = z
  .object({
    transitionProperty: z.string(),
    transitionDuration: z.string(),
    transitionDelay: z.string(),
    animationName: z.string(),
    animationDuration: z.string(),
    animationDelay: z.string(),
    animationIterationCount: z.string(),
    animationPlayState: z.string(),
  })
  .strict();
const motionSampleSchema = z
  .object({
    rect: rectSchema,
    opacity: finite.min(0).max(1),
    rendered: z.boolean(),
    transform: z.string(),
    state: z.string(),
    transition: z.string(),
    animation: z.string(),
    motion: motionStylesSchema.optional(),
  })
  .strict();
const motionEffectSchema = z
  .object({
    kind: z.enum(["transition", "animation", "web-animation"]),
    property: z.string().min(1),
    name: z.string(),
    durationMs: finite.nonnegative().nullable(),
    timing: z.enum(["finite", "infinite", "unsupported"]),
    delayMs: finite,
    started: z.boolean(),
    canceled: z.boolean(),
  })
  .strict()
  .refine(
    (e) =>
      e.timing === "finite" ? e.durationMs !== null : e.durationMs === null,
    "finite effects require a duration; non-finite effects require null",
  );
export const motionArtifactSchema = z
  .object({
    version: z.literal(1),
    status: z.enum(["ran", "partial", "unavailable"]),
    reason: z.string().min(1).optional(),
    reducedMotion: z.boolean(),
    actions: z.array(
      z
        .object({
          elapsedMs: z.number().finite().nonnegative().optional(),
          source: z.enum(["probe-hover", "probe-click", "web-step"]),
          timelineId: z.string().min(1).optional(),
          selector: z.string().min(1),
          name: z.string(),
          stepIndex: z.number().int().positive().optional(),
          status: z.enum(["ran", "partial", "unavailable"]),
          reason: z.string().min(1).optional(),
          changes: z.array(
            z
              .object({
                selector: z.string().min(1),
                name: z.string(),
                role: z.string(),
                tag: z.string(),
                ownerSelector: z.string().min(1),
                ownerName: z.string(),
                surface: z.boolean(),
                tooltip: z.boolean(),
                before: motionSampleSchema.nullable(),
                after: motionSampleSchema.nullable(),
                changed: z.array(
                  z.enum([
                    "presence",
                    "size",
                    "position",
                    "opacity",
                    "transform",
                  ]),
                ),
                toggled: z.boolean(),
                direction: z.enum(["expand", "collapse", "change"]),
                animated: z.boolean().nullable(),
                reason: z.string().min(1).optional(),
                effects: z.array(motionEffectSchema),
              })
              .strict()
              .refine(
                (change) => change.animated !== null || !!change.reason,
                "unknown animation evidence requires a reason",
              ),
          ),
        })
        .strict()
        .refine(
          (action) => action.status === "ran" || !!action.reason,
          "incomplete action requires a reason",
        ),
    ),
  })
  .strict()
  .refine(
    (artifact) => artifact.status === "ran" || !!artifact.reason,
    "incomplete motion collection requires a reason",
  );

const timelineStatusSchema = z.enum(["ran", "partial", "unavailable"]);
/**
 * One visible change root an action produced, classified in-page where the
 * live DOM (ancestry, ARIA, hidden reveals) is still available. Policy —
 * thresholds, preference, grouping — stays in the motion check.
 */
export const visibleChangeSchema = z
  .object({
    /** The appeared/disappeared root, or the resized region. */
    selector: z.string().min(1),
    /** The grouping surface: a panel slot, list, live region or `main`. */
    container: z.string().min(1),
    containerName: z.string().max(120),
    kind: z.enum([
      "content-swap",
      "expand-collapse",
      "list-item",
      "status",
      "route",
    ]),
    /** `${kind}|${container}`: how the probe and the check group changes. */
    key: z.string().min(1),
    direction: z.enum(["in", "out", "resize"]),
    before: rectSchema.nullable(),
    after: rectSchema.nullable(),
    /** Pixels: the smaller side of an appearing box, or a resize delta. */
    extent: finite.nonnegative(),
    /** Only text changed (counters, echoes); never a snap. */
    textOnly: z.boolean(),
    /** Indices into this action's `animations` covering the change. */
    animations: z.array(z.number().int().nonnegative()),
    /** Inline style changed over 3+ frames: a script-driven tween. */
    progressive: z.boolean(),
  })
  .strict();
const timelinePointSchema = z.object({ x: finite, y: finite }).strict();
/**
 * What the user experienced during one action. Times are milliseconds since
 * the action started: in-page facts on the page clock, request times on the
 * capture process clock. The two clocks differ by one evaluate round trip.
 */
const pendingIndicatorKindSchema = z.enum([
  "progressbar",
  "busy",
  "spinner",
  "status-text",
  "control-text",
  "progress-text",
  "skeleton",
  "trigger-disabled",
  "trigger-busy",
  "trigger-pressed",
]);
const heldChangeSchema = z
  .object({ time: finite, selector: z.string().min(1) })
  .strict();
const heldIndicatorSchema = z
  .object({
    kind: pendingIndicatorKindSchema,
    selector: z.string().min(1),
    time: finite,
    text: z.string().max(80).optional(),
  })
  .strict();
/**
 * What the probe's held replay saw while the action's requests were held.
 * In-page times (indicators, changes, releases) are milliseconds since the
 * action was dispatched, on the page clock; request start times are on the
 * capture process clock, since the action began.
 */
export const heldReplaySchema = z
  .object({
    of: z.enum(["web-step", "probe-click"]),
    delayMs: z.number().int().positive(),
    withinMs: z.number().int().positive(),
    /** False when the action's dispatch was never observed in the page. */
    dispatched: z.boolean(),
    requests: z.array(
      z
        .object({
          method: z.string().min(1),
          path: z.string(),
          resourceType: z.string(),
          startTime: finite,
          releasedAt: finite.nullable(),
          /** The guard let it through after the hold (a safe method). */
          forwarded: z.boolean(),
          /** A main-frame document navigation. */
          navigation: z.boolean(),
        })
        .strict(),
    ),
    releasedAt: finite.nullable(),
    indicator: heldIndicatorSchema.nullable(),
    indicators: z
      .array(
        heldIndicatorSchema
          .extend({ inMain: z.boolean(), progressText: z.boolean() })
          .strict(),
      )
      .max(12),
    firstChange: heldChangeSchema.nullable(),
    firstMainChange: heldChangeSchema.nullable(),
    changedAfterRelease: z.boolean(),
    changeAfterReleaseAt: finite.nullable(),
    mainChangedAfterRelease: z.boolean(),
    mainChangeAfterReleaseAt: finite.nullable(),
    mainSelector: z.string().min(1),
    mainEmpty: z
      .object({ from: finite, to: finite.nullable() })
      .strict()
      .nullable(),
    routeChange: z
      .object({ from: z.string(), to: z.string(), time: finite })
      .strict()
      .nullable(),
    trigger: z
      .object({
        checkedAt: finite.nullable(),
        enabled: z.boolean().nullable(),
      })
      .strict(),
    secondActivation: z
      .object({
        attempted: z.boolean(),
        at: finite.optional(),
        reason: z.string().optional(),
        duplicates: z.array(
          z
            .object({
              method: z.string().min(1),
              path: z.string(),
              time: finite,
            })
            .strict(),
        ),
      })
      .strict(),
    notes: z.array(z.string()),
  })
  .strict();
export type HeldReplay = z.infer<typeof heldReplaySchema>;
export type PendingIndicatorKind = z.infer<typeof pendingIndicatorKindSchema>;

/** Failure facts use page-clock milliseconds since trusted dispatch. Request
 * startTime alone uses the process clock since replay activation. Null is unknown. */
export const failureReplaySchema = z
  .object({
    of: z.enum(["web-step", "probe-click"]),
    sourceAction: z.string(),
    mode: z.enum(["status", "network"]),
    status: z.number().int().min(400).max(599),
    feedbackWithinMs: z.number().int().positive(),
    eligibility: z
      .object({
        basis: z.enum(["response", "release"]),
        responseAt: finite,
        changeAt: finite,
        selector: z.string(),
      })
      .strict(),
    dispatched: z.boolean(),
    navigated: z.boolean(),
    requests: z
      .array(
        z
          .object({
            method: z.string(),
            path: z.string(),
            resourceType: z.enum(["fetch", "xhr"]),
            startTime: finite,
            injectedAt: finite.nullable(),
            delivered: z.boolean(),
          })
          .strict(),
      )
      .max(60),
    observationStart: finite.nullable(),
    observationEnd: finite.nullable(),
    feedback: z
      .array(
        z
          .object({
            time: finite,
            selector: z.string(),
            text: z.string().max(160),
            kind: z.enum(["alert", "status", "live", "invalid", "error"]),
          })
          .strict(),
      )
      .max(40),
    changes: z.array(heldChangeSchema).max(40),
    trigger: z
      .object({
        disabled: z.boolean().nullable(),
        busy: z.boolean().nullable(),
        hidden: z.boolean().nullable(),
        inert: z.boolean().nullable(),
        initiallyEnabled: z.boolean().nullable(),
      })
      .strict(),
    pending: z
      .array(
        z.object({ selector: z.string(), text: z.string().max(160) }).strict(),
      )
      .max(40)
      .nullable(),
    main: z
      .object({
        selector: z.string(),
        initiallyEmpty: z.boolean().nullable(),
        empty: z.boolean().nullable(),
      })
      .strict(),
    retry: z.array(z.string()).max(40).nullable(),
    complete: z.boolean(),
    truncated: z.boolean(),
    notes: z.array(z.string()),
  })
  .strict();
export type FailureReplay = z.infer<typeof failureReplaySchema>;

export const actionTimelineSchema = z
  .object({
    id: z.string().min(1).optional(),
    source: z.enum([
      "load",
      "web-step",
      "probe-click",
      "probe-hover",
      "slow-replay",
      "failure-replay",
    ]),
    kind: z.string().min(1),
    selector: z.string().min(1).optional(),
    name: z.string(),
    stepIndex: z.number().int().positive().optional(),
    /** Document path only; never the query. */
    url: z.string(),
    /** Epoch milliseconds. */
    startedAt: finite,
    /** Epoch origin of the in-page timeline clock. */
    clockOrigin: finite.optional(),
    durationMs: finite.nonnegative(),
    /** False when the window ended at its bound rather than at quiet. */
    settled: z.boolean(),
    status: timelineStatusSchema,
    reason: z.string().min(1).optional(),
    truncated: z.array(
      z.enum([
        "frames",
        "elements",
        "changes",
        "shifts",
        "mutations",
        "animations",
        "requests",
        "visibleChanges",
      ]),
    ),
    /** Document path when the window began (detects client-side routes). */
    fromUrl: z.string().optional(),
    /** The prefers-reduced-motion preference the window was recorded under. */
    reducedMotion: z.boolean().optional(),
    /**
     * A probe replay, under normal motion, of the preceding window with the
     * same source and selector. Evidence for motion snaps only: not a user
     * action of its own.
     */
    confirmation: z.literal(true).optional(),
    /** Every layout-shift entry, including those after recent input. */
    shifts: z.array(
      z
        .object({
          time: finite,
          value: finite.nonnegative(),
          hadRecentInput: z.boolean(),
          sources: z.array(
            z
              .object({
                selector: z.string().min(1),
                previousRect: rectSchema,
                currentRect: rectSchema,
              })
              .strict(),
          ),
        })
        .strict(),
    ),
    /**
     * frames[0] is the baseline of the tracked set; later frames hold only
     * elements whose scroll-compensated position or size changed, or that
     * joined the tracked set after a scroll.
     */
    frames: z.array(
      z
        .object({
          time: finite,
          scroll: timelinePointSchema,
          scrollers: z.array(
            z
              .object({ selector: z.string().min(1), x: finite, y: finite })
              .strict(),
          ),
          elements: z.array(
            z
              .object({
                selector: z.string().min(1),
                /** Viewport-relative. */
                rect: rectSchema,
                /** Cumulative scroll of the element's scroll chain. */
                offset: timelinePointSchema,
              })
              .strict(),
          ),
        })
        .strict(),
    ),
    mutations: z.array(
      z
        .object({
          time: finite,
          type: z.enum(["insert", "remove"]),
          selector: z.string().min(1),
          rect: rectSchema.nullable(),
        })
        .strict(),
    ),
    animations: z.array(
      z
        .object({
          target: z.string().min(1),
          pseudoElement: z.string().min(1).optional(),
          kind: z.enum(["transition", "animation", "web-animation"]),
          properties: z.array(z.string()),
          durationMs: finite.nonnegative().nullable(),
          delayMs: finite,
          iterations: z.union([finite.nonnegative(), z.literal("infinite")]),
          startTime: finite,
          endTime: finite.nullable(),
        })
        .strict(),
    ),
    requests: z.array(
      z
        .object({
          method: z.string().min(1),
          resourceType: z.string(),
          path: z.string(),
          startTime: finite,
          endTime: finite.nullable(),
          status: z.number().int().nullable(),
          outcome: z.enum(["ok", "failed", "blocked", "pending"]),
        })
        .strict(),
    ),
    viewTransition: z
      .object({
        used: z.boolean(),
        kind: z.enum(["same-document", "cross-document"]).optional(),
      })
      .strict(),
    effectRegion: z
      .object({
        control: z.string().min(1).optional(),
        controls: z.array(z.string().min(1)),
        commonAncestor: z.string().min(1).optional(),
        /** The one region the click expanded (aria-expanded, no aria-controls). */
        opened: z.string().min(1).optional(),
        /** Invalid fields in the click's form, their messages and live regions. */
        validated: z.array(z.string().min(1)).optional(),
      })
      .strict(),
    /**
     * Whether the page scrolls: the baseline, then each change (at most 8).
     * `gutter` is the measured innerWidth - clientWidth (0 without layout
     * scrollbars, as in headless capture).
     */
    rootScroll: z
      .array(
        z
          .object({
            time: finite,
            gutter: finite.nonnegative(),
            scrollable: z.boolean(),
            stableGutter: z.boolean(),
            /** What made the page stop scrolling, e.g. `body overflow: hidden`. */
            lockedBy: z.string().min(1).optional(),
            compensation: z.boolean(),
          })
          .strict(),
      )
      .optional(),
    /** Present exactly on `slow-replay` actions. */
    held: heldReplaySchema.optional(),
    failure: failureReplaySchema.optional(),
    visibleChanges: z.array(visibleChangeSchema).optional(),
  })
  .strict()
  .refine(
    (action) => action.status === "ran" || !!action.reason,
    "incomplete timeline requires a reason",
  )
  .refine(
    (action) =>
      (action.source === "slow-replay") === (action.held !== undefined),
    "held facts belong to exactly the slow-replay actions",
  )
  .refine(
    (action) =>
      (action.source === "failure-replay") === (action.failure !== undefined),
    "failure facts belong to exactly the failure-replay actions",
  );
export const actionTimelineArtifactSchema = z
  .object({
    version: z.literal(1),
    status: timelineStatusSchema,
    reason: z.string().min(1).optional(),
    limits: z
      .object({
        frames: z.number().int().positive(),
        elements: z.number().int().positive(),
        changesPerFrame: z.number().int().positive(),
        shifts: z.number().int().positive(),
        mutations: z.number().int().positive(),
        animations: z.number().int().positive(),
        requests: z.number().int().positive(),
        actions: z.number().int().positive(),
        visibleChanges: z.number().int().positive().optional(),
      })
      .strict(),
    /** Actions dropped beyond limits.actions. */
    truncated: z.object({ actions: z.number().int().nonnegative() }).strict(),
    actions: z.array(actionTimelineSchema),
  })
  .strict()
  .refine(
    (artifact) => artifact.status === "ran" || !!artifact.reason,
    "incomplete timeline collection requires a reason",
  )
  .refine(
    (artifact) => artifact.actions.length <= artifact.limits.actions,
    "timeline actions exceed their recorded limit",
  );
export type ActionTimeline = z.infer<typeof actionTimelineSchema>;
export type VisibleChange = z.infer<typeof visibleChangeSchema>;
export type ActionTimelineArtifact = z.infer<
  typeof actionTimelineArtifactSchema
>;

const rgbSchema = z
  .object({
    r: finite.min(0).max(255),
    g: finite.min(0).max(255),
    b: finite.min(0).max(255),
  })
  .strict();
const alphaSchema = finite.min(0).max(1);
const unavailablePaintSchema = z
  .object({ status: z.literal("unavailable"), reason: z.string().min(1) })
  .strict();
const paintColorSchema = z
  .object({ color: rgbSchema, sources: z.array(z.string().min(1)) })
  .strict();
const paintSchema = z
  .object({
    background: z.discriminatedUnion("status", [
      paintColorSchema.extend({ status: z.literal("measured") }),
      unavailablePaintSchema,
    ]),
    surface: z.boolean(),
    primaryAction: z.boolean(),
    text: z
      .discriminatedUnion("status", [
        z
          .object({
            status: z.literal("measured"),
            samples: z
              .array(
                z
                  .object({
                    foreground: rgbSchema,
                    background: rgbSchema,
                    sources: z.array(z.string().min(1)),
                  })
                  .strict(),
              )
              .min(1),
          })
          .strict(),
        z.object({ status: z.literal("none") }).strict(),
        unavailablePaintSchema,
      ])
      .optional(),
  })
  .strict();
const pointSchema = z.object({ x: finite, y: finite }).strict();
const edgeBase = {
  side: z.enum(["top", "right", "bottom", "left"]),
  insidePoint: pointSchema,
  outsidePoint: pointSchema,
};
const frameEdgeSchema = z.discriminatedUnion("status", [
  z.object({ ...edgeBase, status: z.literal("offscreen") }).strict(),
  z
    .object({
      ...edgeBase,
      status: z.literal("unavailable"),
      reason: z.string().min(1),
      occluder: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      ...edgeBase,
      status: z.literal("measured"),
      inside: paintColorSchema,
      surround: paintColorSchema,
      border: z.union([
        z
          .object({
            status: z.literal("measured").optional(),
            width: dimension,
            style: z.string().min(1),
            paint: paintColorSchema.optional(),
            color: rgbSchema,
            alpha: alphaSchema,
          })
          .strict(),
        unavailablePaintSchema
          .extend({ width: dimension, style: z.string().min(1) })
          .strict(),
      ]),
      shadows: z.discriminatedUnion("status", [
        z
          .object({
            status: z.literal("measured"),
            samples: z
              .array(
                paintColorSchema
                  .extend({
                    inset: z.boolean(),
                    distance: dimension,
                    backdrop: rgbSchema,
                  })
                  .strict(),
              )
              .optional(),
            layers: z.array(
              z
                .object({
                  color: rgbSchema,
                  paint: paintColorSchema.optional(),
                  alpha: alphaSchema,
                  extent: finite,
                  inset: z.boolean(),
                  clipped: z.boolean(),
                })
                .strict(),
            ),
          })
          .strict(),
        unavailablePaintSchema,
      ]),
    })
    .strict(),
]);

const explanationTextSchema = z
  .object({
    selector: z.string().min(1),
    text: z.string().trim().min(1),
  })
  .strict();

export const explanationArtifactSchema = z
  .object({
    version: z.literal(1),
    status: z.enum(["ran", "partial"]),
    reason: z.string().min(1).optional(),
    records: z.array(
      z
        .object({
          selector: z.string().min(1),
          elapsedMs: z.number().finite().nonnegative().optional(),
          controlId: z.string().min(1).optional(),
          trigger: z.enum(["hover", "focus"]),
          source: z.enum(["probe", "capture"]),
          status: z.enum(["observed", "absent", "unavailable"]),
          reason: z.string().min(1).optional(),
          tooltips: z.array(explanationTextSchema),
        })
        .strict()
        .refine(
          (record) =>
            record.status === "observed"
              ? record.tooltips.length > 0
              : record.tooltips.length === 0,
          "only observed records have nonempty tooltip evidence",
        )
        .refine(
          (record) =>
            record.status !== "unavailable" || record.reason !== undefined,
          "unavailable evidence requires a reason",
        ),
    ),
  })
  .strict()
  .refine(
    (artifact) =>
      artifact.status !== "partial" || artifact.reason !== undefined,
    "partial evidence requires a reason",
  );

const signalsSchema = z
  .object({
    explanation: z
      .object({
        controlId: z.string().min(1).optional(),
        inViewport: z.boolean().optional(),
        nativeDisabled: z.boolean().optional(),
        visibleText: z.string(),
        descriptions: z.array(explanationTextSchema),
      })
      .strict()
      .optional(),
    paint: paintSchema.optional(),
    frameEdges: z.array(frameEdgeSchema).optional(),
    role: z.string(),
    name: z.string(),
    described: z.boolean(),
    title: z.string().optional(),
    href: z.string().optional(),
    controls: z.string().optional(),
    haspopup: z.string().optional(),
    appearance: z.string(),
    cursor: z.string(),
    hasGraphic: z.boolean(),
    renderedContent: z
      .object({
        text: z.boolean(),
        directText: z.boolean(),
        graphic: z.boolean(),
        textEvidence: z
          .discriminatedUnion("status", [
            z
              .object({
                status: z.literal("available"),
                font: z
                  .object({ fontSize: z.string(), fontWeight: z.string() })
                  .strict()
                  .nullable(),
              })
              .strict(),
            z
              .object({
                status: z.literal("unavailable"),
                reason: z.string().min(1),
              })
              .strict(),
          ])
          .optional(),
      })
      .strict()
      .optional(),
    lineCount: z.number().int().min(0),
    textRect: rectSchema.optional(),
    inkCenterY: finite.optional(),
    labelInk: z
      .object({
        text: z.string(),
        lineCount: z.number().int().min(0),
        textRect: rectSchema.optional(),
        inkCenterY: finite.optional(),
        glyph: z.literal(true).optional(),
      })
      .strict()
      .optional(),
    contentBox: rectSchema,
    transition: z.string(),
    animation: z.string(),
    motion: motionStylesSchema.optional(),
    nodeId: z.string().optional(),
    focused: z.boolean(),
    repeatedItem: z.boolean(),
    viewportIntersection: rectSchema.optional(),
    adornment: z
      .discriminatedUnion("status", [
        z
          .object({
            status: z.literal("measured"),
            source: z.literal("background"),
            rect: rectSchema,
          })
          .strict(),
        z.object({ status: z.literal("none") }).strict(),
        z
          .object({
            status: z.literal("unmeasured"),
            reason: z.string().min(1),
          })
          .strict(),
      ])
      .optional(),
    alarm: z
      .object({ context: z.boolean(), iconHint: z.string().optional() })
      .strict()
      .optional(),
    value: z.string().optional(),
    nativeControl: z
      .object({
        type: z.enum(["file", "date", "color", "range"]),
        defaultStyled: z.boolean(),
      })
      .strict()
      .optional(),
    nativeState: z
      .object({
        name: z.enum(["aria-checked", "aria-selected"]),
        value: z.enum(["true", "false", "mixed"]),
      })
      .strict()
      .optional(),
    disabledPrimary: z.literal(true).optional(),
  })
  .strict();

const probeCollectionSchema = z
  .object({
    elapsedMs: z.number().finite().nonnegative().optional(),
    selector: z.string().min(1),
    item: z.string().min(1).optional(),
    menus: z.array(
      z
        .object({
          trigger: z.enum(["button", "contextmenu"]),
          name: z.string(),
          items: z.array(z.string()),
        })
        .strict(),
    ),
    reason: z.string().optional(),
  })
  .strict();

const countSchema = z.number().int().nonnegative();
const probeSafetySchema = z
  .object({
    policy: z.literal("third-party"),
    origins: z.array(z.string().min(1)),
    requests: z
      .object({
        sent: z.record(z.string().min(1), countSchema),
        blocked: z.record(z.string().min(1), countSchema),
      })
      .strict(),
    blocked: z
      .object({
        crossOriginNavigation: countSchema,
        formSubmission: countSchema,
        download: countSchema,
        popup: countSchema,
        windowOpen: countSchema,
        beforeunload: countSchema,
        permission: countSchema,
      })
      .strict(),
    skipped: z.object({ destructive: countSchema }).strict(),
  })
  .strict();

const probeEffectSchema = z.enum([
  "dom",
  "focus",
  "navigation",
  "dialog",
  "network",
  "popup",
  "clipboard",
  "aria",
  "filechooser",
  "picker",
  "print",
  "download",
]);
const affordanceSchema = z.enum(["button", "link", "pointer"]);
const selectsAncestorSchema = z
  .object({
    ancestor: z.string().min(1),
    ancestorName: z.string(),
    marker: z.string().min(1),
    affordance: affordanceSchema,
  })
  .strict();
const rowColorsSchema = z
  .object({ backgroundColor: z.string(), color: z.string() })
  .strict();
const probeMenuSchema = z
  .object({
    trigger: rectSchema,
    group: z.string().min(1),
    root: z.string().min(1),
    items: z.array(
      z
        .object({
          name: z.string(),
          disabled: z.boolean(),
          selector: z.string().min(1),
          href: z.string().min(1).optional(),
        })
        .strict(),
    ),
    hover: z
      .array(
        z
          .object({
            selector: z.string().min(1),
            disabled: z.boolean(),
            rest: rowColorsSchema,
            hovered: rowColorsSchema,
          })
          .strict(),
      )
      .optional(),
  })
  .strict();
const dismissalTestSchema = z
  .object({
    method: z.enum(["escape", "outside", "iframe"]),
    outcome: z.enum([
      "closed",
      "stayed-open",
      "not-tested",
      "not-reached",
      "inconclusive",
    ]),
    reason: z.string().optional(),
    point: z.object({ x: finite, y: finite }).strict().optional(),
    iframe: z
      .object({ selector: z.string().min(1), name: z.string() })
      .strict()
      .optional(),
    focus: z
      .object({
        returned: z.boolean(),
        active: z.string().min(1),
        activeSelector: z.string().min(1).optional(),
        focusedTrigger: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
const probeDismissalSchema = z
  .object({
    trigger: z.string().min(1),
    root: z.string().min(1),
    kind: z.enum(["popup", "expanded", "dialog", "popover"]),
    role: z.string().min(1).optional(),
    status: z.enum(["tested", "partial", "not-reached", "not-applicable"]),
    reason: z.string().optional(),
    explicit: z.string().min(1).optional(),
    tests: z.array(dismissalTestSchema),
  })
  .strict();
const indicatorSnapshotSchema = z
  .object({
    expanded: z.string().nullable(),
    marker: z.boolean(),
    text: z.string(),
    graphics: z
      .array(
        z
          .object({
            where: z.enum(["inside", "before", "after", "sibling"]),
            signature: z.string(),
            visible: z.boolean(),
          })
          .strict(),
      )
      .max(12),
  })
  .strict();
const probeReclickSchema = z
  .object({
    trigger: z.string().min(1),
    root: z.string().min(1),
    outcome: z.enum([
      "closed",
      "stayed-open",
      "not-tested",
      "not-reached",
      "inconclusive",
    ]),
    reason: z.string().optional(),
    closeNearby: z
      .object({ selector: z.string().min(1), name: z.string() })
      .strict()
      .optional(),
  })
  .strict();
const selectionTrialsSchema = z
  .object({
    status: z.enum(["ran", "partial"]),
    reason: z.string().optional(),
    limit: countSchema,
    candidates: countSchema,
    trials: z.array(
      z
        .object({
          selector: z.string().min(1),
          name: z.string(),
          affordance: affordanceSchema,
          status: z.enum(["completed", "skipped", "timed-out"]),
          skipped: z.string().optional(),
          effects: z.array(probeEffectSchema),
          selectsAncestor: selectsAncestorSchema.optional(),
          elapsedMs: finite.nonnegative().optional(),
        })
        .strict(),
    ),
  })
  .strict();

const probeSchema = z
  .object({
    stateReachTimeout: z
      .object({
        kind: z.enum(["navigation", "readiness"]),
        timeoutMs: z.number().finite().positive(),
      })
      .strict()
      .optional(),
    safety: probeSafetySchema.optional(),
    slowdown: z.number().finite().min(1).max(4).optional(),
    attribution: z
      .object({ byInitiator: countSchema, byWindow: countSchema })
      .strict()
      .optional(),
    failureReplay: z
      .object({
        mode: z.enum(["status", "network"]),
        status: z.number().int().min(400).max(599),
        feedbackWithinMs: z.number().int().positive(),
        queued: countSchema,
        ran: countSchema,
        /** Web-step failure replays copied from the state that ran them. */
        reused: countSchema.optional(),
        completed: z.array(z.string()),
        notes: z.array(z.string()),
      })
      .strict()
      .optional(),
    selectionTrials: selectionTrialsSchema.optional(),
    dismissal: z
      .object({
        tested: countSchema,
        notReached: countSchema,
        limit: countSchema,
      })
      .strict()
      .optional(),
    reclick: z
      .object({
        tested: countSchema,
        notReached: countSchema,
        limit: countSchema,
      })
      .strict()
      .optional(),
    indicators: z.object({ recorded: countSchema }).strict().optional(),
    palette: z
      .object({
        shortcut: z.string().min(1),
        status: z.enum(["opened", "nothing-opened", "not-reached", "failed"]),
        reason: z.string().optional(),
        root: z.string().min(1).optional(),
        entries: z
          .array(
            z
              .object({
                name: z.string(),
                selector: z.string().min(1),
                href: z.string().min(1).optional(),
              })
              .strict(),
          )
          .max(60),
        closed: z.boolean().optional(),
      })
      .strict()
      .optional(),
    fingerprints: z.record(z.string(), z.string()).optional(),
    surfaceScope: z
      .object({
        label: z.string(),
        matched: z.number().int().min(0),
        outside: z.number().int().min(0),
      })
      .strict()
      .optional(),
    heldReplay: z
      .object({
        delayMs: z.number().int().positive(),
        queued: countSchema,
        ran: countSchema,
        /** Web-step held replays copied from the state that ran them. */
        reused: countSchema.optional(),
        notes: z.array(z.string()),
      })
      .strict()
      .optional(),
    status: z.enum(["ran", "partial", "timed-out"]),
    selector: z.string().min(1).optional(),
    step: z.string().min(1).optional(),
    reason: z.string().optional(),
    explanations: explanationArtifactSchema.optional(),
    motion: motionArtifactSchema.optional(),
    collections: z.array(probeCollectionSchema).optional(),
    results: z.array(
      z
        .object({
          selector: z.string().min(1),
          name: z.string(),
          effects: z.array(probeEffectSchema),
          signature: z.string().optional(),
          destination: z.string().min(1).optional(),
          persistent: z.boolean(),
          repeated: z.boolean().optional(),
          region: z.string().optional(),
          primary: z.boolean().optional(),
          backgroundRequests: z.array(z.string().min(1)).max(5).optional(),
          skipped: z.string().optional(),
          elapsedMs: finite.nonnegative().optional(),
          status: z.enum(["completed", "timed-out", "not-reached"]).optional(),
          timeoutScope: z.enum(["control", "state"]).optional(),
          reusedFrom: z.string().min(1).optional(),
          replayRequired: z.boolean().optional(),
          timings: z
            .object({
              clickMs: finite.nonnegative(),
              effectWindowMs: finite.nonnegative(),
              restoreCheckMs: finite.nonnegative(),
              escapeMs: finite.nonnegative(),
              replayMs: finite.nonnegative(),
            })
            .strict()
            .optional(),
          revealed: z
            .object({
              // Released versions wrote "" for an unnamed trigger.
              name: z.string(),
              kind: z.enum(["details", "popup", "expanded", "mode"]),
              trigger: z.string().min(1),
              root: z.string().min(1).optional(),
              status: z.enum(["observed", "unavailable"]),
              reason: z.string().optional(),
              // A revealed observation never carries its own probe.
              observations: z
                .lazy(
                  (): z.ZodType<ObservationArtifactV2> =>
                    revealedObservationSchema,
                )
                .optional(),
            })
            .strict()
            .optional(),
          openedDisclosure: z
            .object({
              root: z.string().min(1),
              kind: z.enum(["details", "popup", "expanded"]),
              trigger: rectSchema,
              panel: rectSchema,
            })
            .strict()
            .optional(),
          selectsAncestor: selectsAncestorSchema.optional(),
          menu: probeMenuSchema.optional(),
          dismissal: probeDismissalSchema.optional(),
          indicator: z
            .object({
              before: indicatorSnapshotSchema,
              after: indicatorSnapshotSchema,
            })
            .strict()
            .optional(),
          reclick: probeReclickSchema.optional(),
        })
        .strict(),
    ),
  })
  .strict();

const componentSchema = z
  .object({
    name: z.string().min(1),
    selector: z.string(),
    width: finite.positive().optional(),
    height: finite.positive().optional(),
    tolerance: z
      .object({
        ratio: finite.min(0),
        px: finite.min(0),
        mode: z.enum(["tighter", "looser"]).optional(),
      })
      .strict(),
    rects: z.array(rectSchema.extend({ selector: z.string().min(1) })),
    inferred: z
      .object({
        source: z.string().min(1),
        words: z.array(z.string().min(1)).min(1),
        axis: z.enum(["width", "height"]).optional(),
        matchedBy: z.literal("modifier").optional(),
      })
      .strict()
      .optional(),
    unresolved: z.literal(true).optional(),
  })
  .strict()
  .refine(
    (component) =>
      component.width !== undefined || component.height !== undefined,
    "declare at least one component dimension",
  )
  .refine(
    (component) => component.selector !== "" || component.unresolved === true,
    { message: "selector is required unless the component is unresolved" },
  );

const spacingTargetObservationSchema = z
  .object({
    target: spacingTargetSchema,
    pairs: z.array(
      z
        .object({
          first: rectSchema.extend({ selector: z.string().min(1) }),
          second: rectSchema.extend({ selector: z.string().min(1) }),
          container: z.string().min(1).optional(),
        })
        .strict(),
    ),
    status: z.enum(["measured", "unmeasurable"]),
    reasons: z.array(z.string().min(1)),
  })
  .strict();

const invariantObservationSchema = z
  .object({
    declaration: invariantSchema,
    origin: invariantOriginSchema,
    selectors: z.array(
      z
        .object({
          selector: z.string().trim().min(1),
          matches: z.array(
            z
              .object({ selector: z.string().min(1), rect: rectSchema })
              .strict(),
          ),
        })
        .strict(),
    ),
    groups: z
      .array(
        z
          .object({
            list: z.string().min(1),
            owner: z
              .object({
                selector: z.string().min(1),
                value: z.string().nullable(),
              })
              .strict()
              .nullable(),
            items: z.array(
              z
                .object({
                  selector: z.string().min(1),
                  label: z.string(),
                  value: z.string().nullable(),
                })
                .strict(),
            ),
          })
          .strict(),
      )
      .optional(),
  })
  .strict()
  .refine(
    ({ declaration, groups }) =>
      isGroupInvariant(declaration) === (groups !== undefined),
    "group evidence must be present exactly for group declarations",
  )
  .refine(({ declaration, selectors }) => {
    const required = invariantSelectors(declaration);
    return (
      selectors.length === required.length &&
      new Set(selectors.map((entry) => entry.selector)).size ===
        required.length &&
      required.every((selector) =>
        selectors.some((entry) => entry.selector === selector),
      )
    );
  }, "selector evidence must cover each authored selector exactly once");

const selectionGroupSchema = z
  .object({
    container: z.string().min(1),
    role: z.string(),
    memberRole: z.string(),
    single: z.boolean(),
    members: z.array(
      z
        .object({
          selector: z.string().min(1),
          control: z.string().min(1),
          selected: z.boolean(),
          source: z.enum([
            "aria-selected",
            "aria-checked",
            "aria-pressed",
            "checked",
          ]),
          nativeIndicator: z.boolean(),
          decoration: z.record(z.string(), z.string()),
          paintedDecoration: z.record(z.string(), z.string()).optional(),
          decorationOwners: z.array(z.string()).optional(),
        })
        .strict(),
    ),
  })
  .strict();

const dialogSchema = z
  .object({
    selector: z.string().min(1),
    modal: z.boolean(),
    labelledBy: z.array(z.string().min(1)),
    submit: z.array(z.string().min(1)),
  })
  .strict();

const overlapKind = z.enum(["interactive", "text"]);

const overlapSchema = z
  .object({
    cardAction: z
      .object({
        card: z.string().min(1),
        group: z.string().min(1),
        status: z.enum(["intentional", "ambiguous"]),
      })
      .strict()
      .optional(),
    a: z.string().min(1),
    b: z.string().min(1),
    kinds: z.tuple([overlapKind, overlapKind]),
    rect: rectSchema,
    partial: z.array(z.string().min(1)),
    samples: z.number().int().min(0),
    hits: z.number().int().min(0),
  })
  .strict();

const iconControlSchema = z
  .object({
    selector: z.string().min(1),
    path: z.string().min(1),
    id: z.string().min(1).optional(),
    name: z.string(),
    role: z.string(),
    fingerprint: z.string().min(1),
    placement: z.enum(["only", "leading", "trailing"]),
    disclosure: z.boolean(),
  })
  .strict();
const disclosureSchema = z
  .object({
    selector: z.string().min(1),
    path: z.string().min(1),
    id: z.string().min(1).optional(),
    name: z.string(),
    kind: z.enum(["details", "popup", "expanded"]),
    open: z.boolean(),
  })
  .strict();

const interactiveSurfaceSchema = z
  .object({
    kind: z.enum([
      "menu",
      "popover",
      "disclosure",
      "toolbar",
      "editable",
      "selectable",
      "multiselect",
    ]),
    selector: z.string().min(1),
    path: z.string().min(1),
    name: z.string(),
    role: z.string(),
    active: z.boolean(),
    target: z.string().min(1).optional(),
    reveals: z.number().int().nonnegative(),
    members: z.array(z.string().min(1)).max(2).optional(),
  })
  .strict();

const popoverCoverSchema = z
  .object({
    overlay: z.string().min(1),
    target: z.string().min(1),
    targetRole: z.enum(["field", "trigger"]),
    rect: rectSchema,
    samples: z.number().int().min(0),
    hits: z.number().int().min(0),
    partial: z.array(z.string().min(1)),
  })
  .strict();

const clippedTextSchema = z
  .object({
    selector: z.string().min(1),
    owner: z.string().min(1),
    axis: z.enum(["x", "y", "both"]),
    overflow: z.object({ x: dimension, y: dimension }).strict(),
    lines: z.number().int().min(0),
    visibleLines: z.number().int().min(0),
    cut: z.enum(["mid-word", "word-boundary", "sliced-line", "hidden-lines"]),
    visibleText: z.string().max(80),
    text: z.string().max(160),
  })
  .strict();

const fieldGroupSchema = z
  .object({
    container: z.string().min(1),
    region: z.string().min(1),
    members: z.array(
      z
        .object({
          selector: z.string().min(1),
          role: z.enum(["label", "control", "helper"]),
          rect: rectSchema,
          textRect: rectSchema.optional(),
        })
        .strict(),
    ),
  })
  .strict();

export const repeatedItemSignatureSchema = z
  .object({
    rect: rectSchema,
    descendants: z.number().int().min(0),
    types: z.array(z.string().min(1)).max(32),
  })
  .strict();

export const repeatedContainerSchema = z
  .object({
    selector: z.string().min(1),
    kind: z.enum(["list", "table", "grid", "feed", "editor", "configured"]),
    name: z.string().max(80),
    items: z.number().int().min(0),
    rect: rectSchema.optional(),
    itemSignatures: z.array(repeatedItemSignatureSchema).max(50).optional(),
  })
  .strict();

const hiddenAtRestSchema = z
  .object({
    status: z.enum(["ran", "partial"]),
    reason: z.string().trim().min(1).optional(),
    total: z.number().int().min(0),
    hidden: z.number().int().min(0),
    area: dimension,
    hiddenArea: dimension,
    inFlight: z.number().int().min(0),
    records: z
      .array(
        z
          .object({
            selector: z.string().min(1),
            root: z.string().min(1),
            cause: z.enum(["opacity", "visibility"]),
            opacity: z.number().min(0).max(1),
            rect: rectSchema,
            text: z.string().max(80),
          })
          .strict(),
      )
      .max(20),
  })
  .strict();

const automationReadSchema = z
  .object({
    marker: z.enum(["webdriver", "headless-user-agent", "idiom-global"]),
    url: z.string(),
    line: z.number().int().positive().optional(),
    column: z.number().int().positive().optional(),
    inline: z.literal(true).optional(),
    name: z.string().max(120).optional(),
    count: z.number().int().positive(),
  })
  .strict();

const boundedScan = <T extends z.ZodType>(record: T, max: number) =>
  z.discriminatedUnion("status", [
    z
      .object({ status: z.literal("ran"), records: z.array(record).max(max) })
      .strict(),
    z
      .object({
        status: z.enum(["partial", "unavailable"]),
        reason: z.string().trim().min(1),
        records: z.array(record).max(max),
      })
      .strict(),
  ]);

const edgeTextSchema = z
  .object({
    selector: z.string().min(1),
    side: z.enum(["left", "right"]),
    distance: dimension,
    threshold: dimension,
    rect: rectSchema,
    text: z.string().max(80),
  })
  .strict();

const crampedPaddingSchema = z
  .object({
    container: z.string().min(1),
    selector: z.string().min(1),
    side: z.enum(["top", "right", "bottom", "left"]),
    distance: dimension,
    rect: rectSchema,
    text: z.string().max(80),
  })
  .strict();

const controlGapPartKind = z.enum(["text", "icon", "control"]);

const controlGapSchema = z
  .object({
    control: z.string().min(1),
    first: z.string().min(1),
    second: z.string().min(1),
    firstKind: controlGapPartKind,
    secondKind: controlGapPartKind,
    gap: dimension,
    rect: rectSchema,
    text: z.string().max(80),
    scopes: z.array(z.string().min(1)).min(1).optional(),
  })
  .strict();

export const a11yTreeNodeSchema = z
  .object({
    role: z.string().min(1).max(40),
    name: z.string().max(120),
    level: z.number().int().min(1).max(6).optional(),
    checked: z.enum(["true", "false", "mixed"]).optional(),
    expanded: z.boolean().optional(),
    selected: z.boolean().optional(),
    disabled: z.boolean().optional(),
    landmark: z.string().max(400),
    selector: z.string(),
    labelled: z.boolean().optional(),
    iconOnly: z.boolean().optional(),
    clickable: z.boolean().optional(),
  })
  .strict();

export const a11yTreeSchema = z
  .object({
    version: z.literal(1),
    nodes: z.array(a11yTreeNodeSchema).max(2000),
    truncated: z.boolean(),
  })
  .strict();

const contentKindSchema = z.enum(["text", "icon", "image", "control", "media"]);

const componentContentSchema = z
  .object({
    scope: z.string().min(1),
    item: z.string().min(1),
    rect: rectSchema,
    atRest: z.boolean(),
    kinds: z.array(contentKindSchema).max(5),
    parts: z
      .array(
        z
          .object({
            selector: z.string().min(1),
            tag: z.string().min(1),
            kind: contentKindSchema,
            rect: rectSchema,
          })
          .strict(),
      )
      .max(12),
  })
  .strict();

const toolbarLayoutSchema = z
  .object({
    toolbar: z.string().min(1),
    rect: rectSchema,
    vertical: z.boolean(),
    height: dimension,
    singleRowHeight: dimension,
    rows: z.number().int().min(0),
    items: z
      .array(
        z
          .object({
            selector: z.string().min(1),
            row: z.number().int().min(0),
            centre: finite,
            top: finite,
            height: dimension,
            text: z.string().max(40),
          })
          .strict(),
      )
      .max(40),
    controls: z
      .array(
        z
          .object({
            selector: z.string().min(1),
            border: z.string().min(1),
            radius: dimension.optional(),
            height: dimension.optional(),
            text: z.string().max(40),
          })
          .strict(),
      )
      .max(40),
    scopes: z.array(z.string().min(1)).min(1).optional(),
    fill: z.number().finite().nonnegative().optional(),
  })
  .strict();

const negativeSpacingSchema = z
  .object({
    selector: z.string().min(1),
    property: z.enum(["letter-spacing", "word-spacing"]),
    value: finite,
    em: finite,
    text: z.string().max(80),
    rect: rectSchema,
  })
  .strict();

const headingRhythmSchema = z
  .object({
    selector: z.string().min(1),
    level: z.number().int().min(1).max(6),
    text: z.string().max(80),
    gapAbove: dimension,
    gapBelow: dimension,
    above: z.string().min(1),
    below: z.string().min(1),
  })
  .strict();

const typeLegibilitySchema = z
  .object({
    selector: z.string().min(1),
    reason: z.enum([
      "small-body",
      "small-ui",
      "tight-leading",
      "justified",
      "all-caps",
      "letter-spacing",
    ]),
    value: finite,
    text: z.string().max(80),
    rect: rectSchema,
  })
  .strict();

const numericColumnSchema = z
  .object({
    container: z.string().min(1),
    kind: z.enum(["table", "list"]),
    column: z.number().int().min(0),
    header: z.string().max(80),
    cells: z.number().int().min(0),
    numeric: z.number().int().min(0),
    problems: z
      .array(z.enum(["left-aligned", "proportional-figures"]))
      .min(1)
      .max(2),
    example: z.string().max(80),
  })
  .strict();

const raggedRowSchema = z
  .object({
    collection: z.string().min(1),
    row: z.number().int().min(0),
    items: z.number().int().min(2),
    spread: dimension,
    heights: z.array(dimension).max(50),
    tallest: z.string().min(1),
    shortest: z.string().min(1),
  })
  .strict();

const rowAlignSchema = z
  .object({
    parent: z.string().min(1),
    rows: z
      .array(
        z
          .object({
            selector: z.string().min(1),
            index: z.number().int().min(0),
            height: dimension,
            lines: z.number().int().min(1),
          })
          .strict(),
      )
      .min(1)
      .max(40),
    slots: z
      .array(
        z
          .object({
            kind: z.enum([
              "text",
              "select",
              "switch",
              "checkbox",
              "button",
              "swatch",
            ]),
            ordinal: z.number().int().min(0),
            starts: z
              .array(
                z
                  .object({
                    row: z.number().int().min(0),
                    control: z.string().min(1),
                    start: z.number().finite(),
                  })
                  .strict(),
              )
              .max(40),
          })
          .strict(),
      )
      .max(12),
  })
  .strict();

const siblingAffordanceSchema = z
  .object({
    parent: z.string().min(1),
    siblings: z
      .array(
        z
          .object({
            selector: z.string().min(1),
            index: z.number().int().min(0),
            label: z.string().max(80),
            actions: z
              .array(
                z
                  .object({
                    name: z.string().min(1).max(40),
                    kind: z.enum(["link", "button", "field", "toggle"]),
                  })
                  .strict(),
              )
              .max(12),
          })
          .strict(),
      )
      .min(4)
      .max(40),
  })
  .strict();

const oversizedControlSchema = z
  .object({
    selector: z.string().min(1),
    kind: z.enum(["switch", "checkbox", "radio"]),
    width: dimension,
    height: dimension,
    measured: z.enum(["self", "part", "pseudo", "content", "glyph"]),
    boxHeight: dimension,
    container: z.string().min(1).optional(),
    siblingMedian: dimension.optional(),
  })
  .strict();

const textOcclusionSchema = z
  .object({
    text: z.string().min(1),
    cover: z.string().min(1),
    ratio: z.number().min(0).max(1),
    samples: z.number().int().min(1),
    covered: z.number().int().min(0),
    rect: rectSchema,
  })
  .strict();

const emptyFrameSchema = z
  .object({
    selector: z.string().min(1),
    rect: rectSchema,
    paint: z.enum(["border", "background", "both"]),
    borderSides: z.array(z.enum(["top", "right", "bottom", "left"])).max(4),
    hiddenChildren: z.number().int().min(0),
  })
  .strict();

const underfilledFrameSchema = z
  .object({
    selector: z.string().min(1),
    rect: rectSchema,
    media: z.string().min(1),
    mediaRect: rectSchema,
    emptyShare: z.number().min(0).max(1),
    side: z.enum(["left", "right", "top", "bottom"]),
    group: z.string().min(1).optional(),
  })
  .strict();

const rowOrnamentSchema = z
  .object({
    collection: z.string().min(1),
    collectionKind: z.enum([
      "list",
      "table",
      "grid",
      "feed",
      "tablist",
      "menu",
      "rail",
    ]),
    items: z.number().int().min(0),
    count: z.number().int().min(0),
    kind: z.enum(["icon", "chip", "mark"]),
    text: z.string().max(80),
    example: z.string().min(1),
    name: z.string().max(80),
    width: dimension,
    height: dimension,
  })
  .strict();

const glyphOverlapSchema = z
  .object({
    control: z.string().min(1),
    glyph: z.string().min(1),
    icon: z.string().min(1),
    controlRect: rectSchema,
    glyphRect: rectSchema,
    iconRect: rectSchema,
    overlap: z.object({ width: dimension, height: dimension }).strict(),
    ratio: z.number().min(0).max(1),
  })
  .strict();

const nativeScrollbarSchema = z
  .object({
    selector: z.string().min(1),
    kind: z.enum(["scroller", "textarea"]),
    axes: z
      .array(z.enum(["vertical", "horizontal"]))
      .min(1)
      .max(2),
    gutter: dimension,
    rect: rectSchema,
    box: z.string().min(1),
    boxReason: z.enum(["radius", "background"]),
    radius: dimension,
    filled: z.boolean(),
  })
  .strict();

const browserDefaultLinkSchema = z
  .object({
    selector: z.string().min(1),
    color: z.string().min(1),
    text: z.string().max(80),
  })
  .strict();

const browserDefaultLegendSchema = z
  .object({
    selector: z.string().min(1),
    fieldset: z.string().min(1),
    text: z.string().max(80),
  })
  .strict();

const chromeTokenUseSchema = z
  .object({
    candidates: z.array(z.string().min(1)).max(200),
    used: z.array(z.string().min(1)).max(200),
    complete: z.boolean(),
  })
  .strict();

const emptyRegionsSchema = z
  .object({
    configured: z.array(
      z
        .object({
          selector: z.string().min(1),
          matched: z.number().int().min(0),
        })
        .strict(),
    ),
    auto: z.boolean(),
    regions: z.array(
      z
        .object({
          selector: z.string().min(1),
          source: z.enum(["configured", "list", "table", "feed"]),
          configured: z.string().min(1).optional(),
          rect: rectSchema,
          scope: z.enum(["region", "adjacent"]),
          cta: z.array(z.string().min(1)).max(5),
          text: z.string().max(160),
        })
        .strict(),
    ),
  })
  .strict();

const mediaBandSchema = z
  .object({ depth: finite.min(0).max(1), color: rgbSchema })
  .strict()
  .nullable();
const mediaFrameSchema = z
  .object({
    selector: z.string().min(1),
    kind: z.enum(["img", "iframe", "video", "canvas"]),
    frame: rectSchema,
    group: z.string().min(1),
    backdrop: z.array(rgbSchema).min(1).max(2),
    loaded: z.boolean(),
    bands: z
      .discriminatedUnion("status", [
        z
          .object({
            status: z.literal("measured"),
            top: mediaBandSchema,
            bottom: mediaBandSchema,
            left: mediaBandSchema,
            right: mediaBandSchema,
            blank: z.boolean(),
          })
          .strict(),
        z
          .object({ status: z.literal("unavailable"), reason: z.string() })
          .strict(),
      ])
      .optional(),
  })
  .strict();
const collectionSchema = z
  .object({
    selector: z.string().min(1),
    matched: z.number().int().min(0),
    invalid: z.literal(true).optional(),
    items: z.array(
      z
        .object({
          selector: z.string().min(1),
          rect: rectSchema,
          open: z.boolean(),
          controls: z.array(z.string()).max(30),
          menuTriggers: z.array(
            z
              .object({ selector: z.string().min(1), name: z.string() })
              .strict(),
          ),
        })
        .strict(),
    ),
  })
  .strict();

const progressArtifactSchema = z
  .object({
    version: z.literal(1),
    withinMs: z.number().int().positive(),
    steps: z.array(
      z
        .object({
          stepIndex: z.number().int().positive(),
          action: z.enum(["click", "fill", "press", "select"]),
          selector: z.string().min(1),
          status: z.enum(["ran", "unavailable"]),
          reason: z.string().optional(),
          firstMs: dimension.nullable(),
          affordance: z
            .object({
              kind: z.enum([
                "progressbar",
                "busy",
                "spinner",
                "status-text",
                "control-text",
                "progress-text",
              ]),
              selector: z.string().min(1),
              text: z.string().max(80).optional(),
            })
            .strict()
            .optional(),
          observedMs: dimension,
          settledMs: dimension.optional(),
        })
        .strict(),
    ),
  })
  .strict();

const styleSourceSchema = z
  .object({
    sheet: z.string(),
    selector: z.string(),
    tokens: z.array(z.string()).optional(),
    unresolved: z.array(z.string()).optional(),
    auto: z.literal(true).optional(),
  })
  .strict();

const elementV2Schema = elementSchema.extend({
  styleSources: z.record(z.string(), styleSourceSchema).optional(),
  signals: signalsSchema.optional(),
  structuralPath: z.string().min(1),
  legacyRenderedPath: z.string().min(1).optional(),
  directText: z.string(),
  copyTextSegments: z
    .array(z.object({ text: z.string(), quoted: z.boolean() }).strict())
    .optional(),
  attributes: z.record(z.string(), z.string()),
  temporal: z.boolean(),
  stableIslandPath: z.string().min(1),
  relativeRect: rectSchema,
  styles: expandedStylesSchema,
  components: z
    .array(
      z
        .object({
          name: z.string().min(1),
          variant: z.string().optional(),
          size: z.string().optional(),
        })
        .strict(),
    )
    .optional(),
  control: z
    .object({
      name: z.string(),
      tooltip: z.string().optional(),
      icon: z.string().optional(),
      iconSize: z
        .object({ width: z.number(), height: z.number() })
        .strict()
        .optional(),
      graphics: z.number().int().min(0).optional(),
    })
    .strict()
    .optional(),
});

const headingSchema = z
  .object({
    selector: z.string().min(1),
    level: z.number().int().min(1).max(6),
    text: z.string(),
    axeTargets: z.array(z.string()).optional(),
  })
  .strict();

const typedTokenSchema = z
  .object({
    kind: z.enum(["color", "radius", "spacing", "control-height", "other"]),
    value: z.string(),
    name: z.string().optional(),
    theme: z.string().optional(),
  })
  .strict();

const tokenSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("not-configured") }).strict(),
  z
    .object({
      status: z.literal("configured"),
      source: z.string().min(1),
      declarations: z
        .record(z.string(), z.string())
        .refine((value) => Object.keys(value).length > 0),
      normalizedValues: z.array(z.string()),
      typedValues: z.array(typedTokenSchema).optional(),
      contextProperties: z.array(z.string().startsWith("--")).optional(),
      contexts: z
        .array(
          z
            .object({
              colorScheme: z.string(),
              usedScheme: z.enum(["light", "dark"]),
              environment: z.record(z.string(), z.string()),
              normalizedValues: z.array(z.string()),
              typedValues: z.array(typedTokenSchema).optional(),
            })
            .strict(),
        )
        .max(16)
        .optional(),
    })
    .strict(),
]);

const observationCommon = {
  interactionContract: interactionInventorySchema.optional(),
  viewport: z
    .object({ width: finite.positive(), height: finite.positive() })
    .strict(),
  document: z
    .object({
      contentType: z.string().trim().min(1).optional(),
      scrollWidth: dimension,
      scrollHeight: dimension,
      clientWidth: dimension,
      clientHeight: dimension,
      scrollX: finite.optional(),
      scrollY: finite.optional(),
    })
    .strict(),
  headings: z.array(headingSchema),
  tokens: tokenSchema,
};

const observationArtifactV1Schema = z
  .object({
    version: z.literal(1),
    ...observationCommon,
    elements: z.array(elementSchema),
  })
  .strict();

const identifier = z.string().trim().min(1);
const offset = z.number().int().nonnegative();
const bandEdgeSchema = z
  .object({
    selector: identifier,
    rect: rectSchema,
    fullBleedMedia: z.boolean(),
    content: z
      .object({
        left: finite,
        right: finite,
        selectors: z.array(identifier).min(1),
      })
      .strict()
      .refine((v) => v.right >= v.left, "content edges must be ordered")
      .nullable(),
  })
  .strict();
const wordFragmentSchema = z
  .object({
    selector: identifier,
    node: offset,
    start: offset,
    end: offset,
    text: z.string().min(1).max(160),
    rect: rectSchema,
  })
  .strict()
  .refine(
    (v) => v.end > v.start && v.end - v.start === v.text.length,
    "fragment offsets must match text",
  );
const wordBreakSchema = z
  .object({
    selector: identifier,
    word: z.string().min(1).max(160),
    text: z.string().max(160),
    start: offset,
    end: offset,
    before: wordFragmentSchema,
    after: wordFragmentSchema,
  })
  .strict()
  .refine(
    (v) => v.end > v.start && v.end - v.start === v.word.length,
    "word offsets must match text",
  );
const geometryScan = <T extends z.ZodType>(record: T) =>
  z.discriminatedUnion("status", [
    z.object({ status: z.literal("ran"), records: z.array(record) }).strict(),
    z
      .object({
        status: z.enum(["partial", "unavailable"]),
        reason: identifier,
        records: z.array(record),
      })
      .strict(),
  ]);
const failedRequestSchema = z
  .object({ url: z.string(), reason: z.string() })
  .strict();
const fontObservationSchema = z
  .object({
    status: z.enum(["ran", "unavailable"]),
    reason: z.string().optional(),
    faces: z.array(
      z
        .object({
          family: z.string(),
          status: z.enum(["unloaded", "loading", "loaded", "error"]),
          weight: z.string(),
          style: z.string(),
          urls: z.array(z.string()),
        })
        .strict(),
    ),
    used: z.array(
      z
        .object({
          family: z.string(),
          selectors: z.array(identifier).max(5),
          fallback: z.boolean(),
        })
        .strict(),
    ),
    failedRequests: z.array(failedRequestSchema),
  })
  .strict();
const linkResultSchema = z.discriminatedUnion("status", [
  z
    .object({ status: z.literal("ok"), code: z.number().int().nonnegative() })
    .strict(),
  z
    .object({
      status: z.literal("broken"),
      code: z.number().int().nonnegative().nullable(),
      reason: z.string(),
    })
    .strict(),
  z.object({ status: z.literal("unchecked"), reason: z.string() }).strict(),
]);
const linkSchema = z
  .object({
    selector: identifier,
    text: z.string().max(80),
    href: z.string().min(1),
    sameOrigin: z.boolean(),
    result: linkResultSchema.optional(),
  })
  .strict();
const focusVisibleSchema = z
  .object({
    elapsedMs: z.number().finite().nonnegative().optional(),
    selector: identifier,
    name: z.string(),
    rect: rectSchema,
    changed: z.array(z.string()),
    proxy: identifier.optional(),
  })
  .strict();
const namedSelectorSchema = z
  .object({ selector: identifier, name: z.string() })
  .strict();
const keyboardTrapSchema = z
  .object({
    elapsedMs: z.number().finite().nonnegative().optional(),
    container: identifier,
    name: z.string(),
    rect: rectSchema,
    members: z.array(namedSelectorSchema).max(10),
    size: z.number().int().min(1),
    outside: z.number().int().min(1),
    entryTabs: z.number().int().nonnegative(),
    entryKeys: z.string().min(1).optional(),
    presses: z.number().int().min(1),
    escape: z.enum(["no-effect", "stays-inside"]),
  })
  .strict();
const focusFrameNotJudgedSchema = z
  .object({ selector: identifier, name: z.string(), origin: z.string() })
  .strict();
const focusObscuredSchema = z
  .object({
    elapsedMs: z.number().finite().nonnegative().optional(),
    selector: identifier,
    name: z.string(),
    rect: rectSchema,
    tabs: z.number().int().min(1),
    keys: z.string().min(1).optional(),
    scroll: z
      .object({ x: z.number().finite(), y: z.number().finite() })
      .strict(),
    coveredBy: z
      .object({
        selector: identifier,
        name: z.string(),
        position: z.enum(["fixed", "sticky", "absolute"]),
      })
      .strict(),
    samples: z.number().int().min(1),
  })
  .strict();
const selectionOutlineSchema = z
  .object({
    owner: identifier,
    ownerName: z.string(),
    ownerState: z.enum(["selected", "focused", "framed"]),
    painter: identifier,
    kind: z.enum(["outline", "box-shadow", "border"]),
    ring: rectSchema,
    popover: identifier,
    popoverRole: z.string(),
    popoverRect: rectSchema,
    crossing: rectSchema,
    stacking: z.enum(["hit-test", "stack-order", "top-layer"]),
  })
  .strict();
const lineLengthSchema = z
  .object({
    selector: identifier,
    chars: z.number().nonnegative(),
    width: z.number().nonnegative(),
    charWidth: z.number().positive(),
    lines: z.number().int().nonnegative(),
    text: z.string().max(160),
  })
  .strict();
const orphanWordSchema = z
  .object({
    selector: identifier,
    word: z.string().min(1),
    lines: z.number().int().min(2),
    text: z.string().max(160),
    rect: rectSchema.optional(),
    lastLine: rectSchema.optional(),
    ink: z
      .discriminatedUnion("status", [
        z
          .object({
            status: z.literal("measured"),
            share: z.number().min(0).max(1),
          })
          .strict(),
        z
          .object({ status: z.literal("unavailable"), reason: z.string() })
          .strict(),
      ])
      .optional(),
  })
  .strict();
const imageRenderSchema = z
  .object({
    selector: identifier,
    src: z.string().max(200),
    naturalWidth: z.number().nonnegative(),
    naturalHeight: z.number().nonnegative(),
    rendered: rectSchema,
    objectFit: z.string(),
    distortion: z.number().nonnegative(),
    broken: z.boolean(),
  })
  .strict();
const layoutShiftSchema = z
  .object({
    elapsedMs: z.number().finite().nonnegative().optional(),
    status: z.enum(["ran", "unavailable"]),
    reason: z.string().optional(),
    score: z.number().nonnegative(),
    entries: z
      .array(
        z
          .object({
            value: z.number().nonnegative(),
            startTime: z.number(),
            sources: z.array(identifier),
          })
          .strict(),
      )
      .max(150),
  })
  .strict();
const visibilityGeometrySchema = z
  .object({
    rect: rectSchema,
    client: rectSchema,
    visible: rectSchema,
    rendered: z.boolean(),
    reason: z.string().optional(),
    boundary: z.string().optional(),
  })
  .strict();
const shellVisibilitySchema = z
  .object({
    shell: z.discriminatedUnion("status", [
      z.object({ status: z.literal("not-configured") }).strict(),
      z
        .object({
          status: z.enum(["missing", "ambiguous", "invalid"]),
          selector: z.string().min(1),
          count: z.number().int().nonnegative(),
        })
        .strict(),
      z
        .object({
          status: z.literal("measured"),
          selector: z.string().min(1),
          rect: rectSchema,
          client: rectSchema,
          viewport: rectSchema,
          scrollHeight: dimension,
          clientHeight: dimension,
          extending: z.array(
            z
              .object({
                selector: z.string().min(1),
                rect: rectSchema,
                description: z.string().optional(),
              })
              .strict(),
          ),
        })
        .strict(),
    ]),
    overlays: z.array(
      z
        .object({
          selector: z.string().min(1),
          status: z.enum(["measured", "invalid"]),
          matches: z.array(
            visibilityGeometrySchema.extend({
              selector: z.string().min(1),
              ancestors: z.array(z.string()),
            }),
          ),
        })
        .strict(),
    ),
  })
  .strict();

const sizeSchema = z.object({ width: dimension, height: dimension }).strict();

export const screenshotGeometrySchema = z
  .object({
    croppedFromHeight: dimension.optional(),
    strategy: z.enum(["viewport", "full-page", "tiled", "component"]),
    scale: finite.positive(),
    width: dimension,
    height: dimension,
    tiles: z.number().int().positive().optional(),
    drift: z
      .object({ observed: sizeSchema, captured: sizeSchema })
      .strict()
      .optional(),
    rects: z.record(z.string().min(1), rectSchema).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.croppedFromHeight === undefined ||
      (value.croppedFromHeight > value.height && value.strategy !== "viewport"),
    "cropped screenshot must retain original height",
  )
  .refine(
    (value) => value.tiles === undefined || value.strategy === "tiled",
    "tiles are recorded only for tiled screenshots",
  )
  .refine(
    (value) => value.rects === undefined || value.drift !== undefined,
    "screenshot rects are recorded only when layout drifted",
  );

const observationArtifactV2Schema = z
  .object({
    version: z.literal(2),
    rootFontSize: finite.positive().optional(),
    theme: z.string().optional(),
    ...observationCommon,
    input: z
      .object({
        pointer: z.enum(["fine", "coarse", "none"]),
        hover: z.enum(["hover", "none"]),
        maxTouchPoints: z.number().int().min(0),
      })
      .strict()
      .optional(),
    elements: z.array(elementV2Schema),
    componentSignatures: z.array(z.string().min(1)).optional(),
    controlFacts: z.literal(true).optional(),
    maskMembership: z.array(
      z
        .object({
          selector: z.string(),
          paths: z.array(z.string().min(1)),
        })
        .strict(),
    ),
    rendered: z
      .object({
        version: z.literal(1),
        classes: z.array(z.string()),
        ids: z.array(z.string()),
        testIds: z.array(z.string()),
        components: z.array(z.string()),
        sheets: z.array(z.string()),
        truncated: z.boolean().optional(),
      })
      .strict()
      .optional(),
    components: z.array(componentSchema).optional(),
    spacingTargets: z.array(spacingTargetObservationSchema).optional(),
    invariants: z.array(invariantObservationSchema).optional(),
    shellVisibility: shellVisibilitySchema.optional(),
    probe: probeSchema.optional(),
    pendingPhases: z
      .array(z.lazy((): z.ZodType<PendingPhase> => pendingPhaseSchema))
      .max(PENDING_MAX_PHASES)
      .optional(),
    pendingPhase: z
      .lazy((): z.ZodType<PendingPhase> => pendingPhaseSchema)
      .optional(),
    textSettings: z
      .array(z.lazy((): z.ZodType<TextSettingObservation> => textSettingSchema))
      .max(2)
      .optional(),
    explanations: explanationArtifactSchema.optional(),
    motion: motionArtifactSchema.optional(),
    selectionGroups: z.array(selectionGroupSchema).optional(),
    dialogs: z.array(dialogSchema).optional(),
    fresh: z.boolean().optional(),
    selectorMarks: z
      .array(
        z
          .object({
            purpose: z.enum([
              "history",
              "unsaved",
              "disguised-ignore",
              "mirrored",
              "primary-action",
              "luminance-ignore",
              "frame",
              "scale-control",
              "scale-card",
              "scale-panel",
              "scale-chip",
              "scale-divider",
              "primary-region",
              "alarm-ignore",
              "naming",
              "cta",
              "adjacent-region",
              "sibling-region",
              "brief",
              "empty-ok",
              "hidden-ok",
              "jump-ok",
              "spacing-include",
              "spacing-ignore",
              "gap-scope",
              "centering-scope",
              "toolbar-scope",
              "content-scope",
            ]),
            selector: z.string().min(1),
            matches: z.array(z.string().min(1)),
            invalid: z.literal(true).optional(),
          })
          .strict(),
      )
      .optional(),
    overlaps: z.array(overlapSchema).optional(),
    disclosures: z.array(disclosureSchema).optional(),
    interactiveSurfaces: z.array(interactiveSurfaceSchema).max(300).optional(),
    iconControls: z.array(iconControlSchema).max(400).optional(),
    popoverCovers: z.array(popoverCoverSchema).optional(),
    clippedText: z.array(clippedTextSchema).optional(),
    bandEdges: geometryScan(bandEdgeSchema).optional(),
    wordBreaks: geometryScan(wordBreakSchema).optional(),
    fieldGroups: z.array(fieldGroupSchema).optional(),
    images: z
      .array(
        z
          .object({
            selector: z.string().min(1),
            src: z.string(),
            currentSrc: z.string(),
            complete: z.boolean(),
            naturalWidth: z.number().nonnegative(),
            naturalHeight: z.number().nonnegative(),
            visible: z.boolean(),
          })
          .strict(),
      )
      .optional(),
    failedImageRequests: z
      .array(z.object({ url: z.string(), reason: z.string() }).strict())
      .optional(),
    emptyRegions: emptyRegionsSchema.optional(),
    repeatedContainers: z.array(repeatedContainerSchema).max(100).optional(),
    emptyFrames: z.array(emptyFrameSchema).max(50).optional(),
    underfilledFrames: z.array(underfilledFrameSchema).max(50).optional(),
    hiddenAtRest: hiddenAtRestSchema.optional(),
    edgeTexts: boundedScan(edgeTextSchema, 50).optional(),
    crampedPaddings: boundedScan(crampedPaddingSchema, 50).optional(),
    controlGaps: boundedScan(controlGapSchema, 50).optional(),
    negativeSpacings: boundedScan(negativeSpacingSchema, 50).optional(),
    assumedContent: z
      .array(z.object({ selector: z.string(), text: z.string() }).strict())
      .max(100)
      .optional(),
    toolbarLayouts: boundedScan(toolbarLayoutSchema, 30).optional(),
    componentContents: boundedScan(componentContentSchema, 100).optional(),
    a11yTree: a11yTreeSchema.optional(),
    approvedLooks: z.array(approvedLookObservationSchema).max(200).optional(),
    approvedLookDiscovery: approvedLookDiscoverySchema.optional(),
    headingRhythms: boundedScan(headingRhythmSchema, 50).optional(),
    typeLegibility: boundedScan(typeLegibilitySchema, 100).optional(),
    numericColumns: boundedScan(numericColumnSchema, 50).optional(),
    raggedRows: boundedScan(raggedRowSchema, 50).optional(),
    rowAligns: boundedScan(rowAlignSchema, 50).optional(),
    oversizedControls: boundedScan(oversizedControlSchema, 100).optional(),
    siblingAffordances: boundedScan(siblingAffordanceSchema, 50).optional(),
    textOcclusions: z.array(textOcclusionSchema).max(50).optional(),
    rowOrnaments: z.array(rowOrnamentSchema).max(100).optional(),
    glyphOverlaps: z.array(glyphOverlapSchema).max(50).optional(),
    automationReads: boundedScan(automationReadSchema, 50).optional(),
    nativeScrollbars: z
      .discriminatedUnion("status", [
        z
          .object({
            status: z.literal("ran"),
            records: z.array(nativeScrollbarSchema).max(50),
          })
          .strict(),
        z
          .object({
            status: z.enum(["partial", "unavailable"]),
            reason: identifier,
            records: z.array(nativeScrollbarSchema).max(50),
          })
          .strict(),
      ])
      .optional(),
    browserDefaultLinks: z
      .object({
        count: z.number().int().min(0),
        records: z.array(browserDefaultLinkSchema).max(50),
      })
      .strict()
      .optional(),
    browserDefaultLegends: z
      .object({
        count: z.number().int().min(0),
        records: z.array(browserDefaultLegendSchema).max(50),
      })
      .strict()
      .optional(),
    chromeTokenUse: chromeTokenUseSchema.optional(),
    progress: progressArtifactSchema.optional(),
    touchReachability: touchReachabilityArtifactSchema.optional(),
    liveness: livenessArtifactSchema.optional(),
    visualBlank: visualBlankSchema.optional(),
    loadingStuck: loadingStuckSchema.optional(),
    mediaFrames: z.array(mediaFrameSchema).optional(),
    mediaFill: z
      .object({ tolerance: z.number().int().min(0).max(64) })
      .strict()
      .optional(),
    collections: z.array(collectionSchema).optional(),
    fonts: fontObservationSchema.optional(),
    links: geometryScan(linkSchema).optional(),
    focusVisible: geometryScan(focusVisibleSchema).optional(),
    keyboardTrap: geometryScan(keyboardTrapSchema).optional(),
    focusObscured: geometryScan(focusObscuredSchema).optional(),
    focusFramesNotJudged: z.array(focusFrameNotJudgedSchema).optional(),
    selectionOutlines: geometryScan(selectionOutlineSchema).optional(),
    lineLengths: geometryScan(lineLengthSchema).optional(),
    orphanWords: geometryScan(orphanWordSchema).optional(),
    imageRenders: geometryScan(imageRenderSchema).optional(),
    layoutShift: layoutShiftSchema.optional(),
    screenshot: screenshotGeometrySchema.optional(),
  })
  .strict();

/** A nested observation (revealed or pending): no probe, no pending phase. */
const revealedObservationSchema: z.ZodType<ObservationArtifactV2> =
  observationArtifactV2Schema.omit({
    probe: true,
    pendingPhases: true,
    pendingPhase: true,
    textSettings: true,
  });

const textSettingSchema: z.ZodType<TextSettingObservation> =
  z.discriminatedUnion("status", [
    z
      .object({
        setting: z.enum(["spacing", "resize"]),
        status: z.literal("observed"),
        elapsedMs: z.number().finite().nonnegative(),
        observation: z.lazy(
          (): z.ZodType<ObservationArtifactV2> => revealedObservationSchema,
        ),
        screenshot: z
          .string()
          .regex(/^text-(spacing|resize)\.png$/)
          .optional(),
        screenshotReason: z.string().min(1).optional(),
      })
      .strict(),
    z
      .object({
        setting: z.enum(["spacing", "resize"]),
        status: z.literal("unavailable"),
        elapsedMs: z.number().finite().nonnegative(),
        reason: z.string().min(1),
      })
      .strict(),
  ]);

const pendingRequestsSchema = z
  .array(z.object({ method: z.string().min(1), path: z.string() }).strict())
  .max(60);

const pendingStepFields = {
  stepIndex: z.number().int().min(1),
  requests: pendingRequestsSchema,
  action: z.enum(["click", "press", "fill", "select"]).optional(),
  selector: z.string().optional(),
  primary: z.boolean().optional(),
};

const pendingPhaseSchema: z.ZodType<PendingPhase> = z.discriminatedUnion(
  "status",
  [
    z
      .object({
        status: z.literal("observed"),
        ...pendingStepFields,
        screenshot: z
          .string()
          .regex(/^pending-\d+\.png$/)
          .optional(),
        screenshotReason: z.string().min(1).optional(),
        observation: z.lazy(
          (): z.ZodType<ObservationArtifactV2> => revealedObservationSchema,
        ),
        rest: z
          .lazy(
            (): z.ZodType<ObservationArtifactV2> => revealedObservationSchema,
          )
          .optional(),
        restReason: z.string().min(1).optional(),
        restScreenshot: z
          .string()
          .regex(/^pending-\d+-rest\.png$/)
          .optional(),
        restScreenshotReason: z.string().min(1).optional(),
      })
      .strict(),
    z
      .object({
        status: z.literal("unavailable"),
        ...pendingStepFields,
        reason: z.string().min(1),
      })
      .strict(),
  ],
);

export const observationArtifactSchema = z.discriminatedUnion("version", [
  observationArtifactV1Schema,
  observationArtifactV2Schema,
]);
