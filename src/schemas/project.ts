import { z } from "zod";
import { validGlob } from "../../plugins/claude/hooks/lib.mjs";
import { isValidPattern } from "../attribution/tickets.js";
import { filmstripConfigSchema } from "../checks/filmstrip-schema.js";
import type { LegibilityToggles } from "../checks/legibility-dom.js";
import { parseCssColor } from "../checks/shared.js";
import { designTokensSchema } from "../system/learn/schema.js";
import {
  appComponentsSchema,
  componentMarkersSchema,
  componentToleranceDefault,
  designDriftConfigSchema,
} from "./design.js";
import { invariantSchema, isGroupInvariant } from "./invariant.js";
import {
  type ContentStressProfile,
  contentStressProfileSchema,
  contentStressProfiles,
  type StressProfile,
  stressProfileSchema,
  stressProfiles,
} from "./stress.js";

import {
  normalizeTargetTolerance,
  spacingTargetSchema,
  targetToleranceSchema,
} from "./targets.js";

export const colorSchemeSchema = z.enum(["light", "dark"]);

export const critiqueProviderSchema = z.enum([
  "claude-code",
  "anthropic",
  "codex",
]);
export type CritiqueProvider = z.infer<typeof critiqueProviderSchema>;

const colorSchemesSchema = z
  .array(colorSchemeSchema)
  .min(1, "must contain at least one color scheme")
  .superRefine((schemes, context) => {
    const seen = new Set<string>();
    for (const [index, scheme] of schemes.entries()) {
      if (seen.has(scheme)) {
        context.addIssue({
          code: "custom",
          path: [index],
          message: `duplicate color scheme ${JSON.stringify(scheme)}`,
        });
      }
      seen.add(scheme);
    }
  });

const htmlAttributeNameSchema = z
  .string()
  .regex(/^[A-Za-z_:][A-Za-z0-9_.:-]*$/, "must be a valid HTML attribute name");

const viewportSchema = z
  .object({
    name: z.string(),
    width: z.number(),
    height: z.number(),
    touch: z.boolean().optional(),
  })
  .strict();

const surfaceSchema = z
  .object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1),
  })
  .strict();

const surfacesSchema = z
  .array(surfaceSchema)
  .default([])
  .superRefine((surfaces, context) => {
    const seen = new Map<string, number>();
    for (const [index, surface] of surfaces.entries()) {
      const prior = seen.get(surface.id);
      if (prior !== undefined) {
        context.addIssue({
          code: "custom",
          path: [index, "id"],
          message: `duplicates surfaces[${prior}].id`,
        });
      }
      seen.set(surface.id, index);
    }
  });

const componentSizeSchema = z
  .object({
    name: z.string().trim().min(1).optional(),
    selector: z.string().trim().min(1),
    width: z.number().finite().positive().optional(),
    height: z.number().finite().positive().optional(),
    tolerance: targetToleranceSchema.optional(),
  })
  .strict()
  .refine(
    (value) => value.width !== undefined || value.height !== undefined,
    "declare at least one component dimension",
  )
  .transform((value) => {
    const legacy =
      (value.width !== undefined && value.height !== undefined) ||
      (value.tolerance !== undefined &&
        value.tolerance.px === undefined &&
        value.tolerance.ratio === undefined);
    const tolerance =
      value.tolerance === undefined
        ? componentToleranceDefault
        : legacy
          ? {
              ratio: value.tolerance.ratio ?? 0.25,
              px: value.tolerance.px ?? 4,
              mode: value.tolerance.mode ?? ("looser" as const),
            }
          : normalizeTargetTolerance(
              value.width ?? value.height ?? 0,
              value.tolerance,
            );
    return { ...value, name: value.name ?? value.selector, tolerance };
  });

const isValidRegex = (pattern: string): boolean => {
  try {
    new RegExp(pattern, "i");
    return true;
  } catch {
    return false;
  }
};

const regexList = z
  .array(
    z
      .string()
      .min(1)
      .refine(isValidRegex, "must be a valid regular expression"),
  )
  .default([]);

const selectorList = z.array(z.string().trim().min(1)).default([]);

const mirroredPairSchema = z
  .object({
    name: z.string().trim().min(1),
    a: z.string().trim().min(1),
    b: z.string().trim().min(1),
    axis: z.enum(["vertical", "horizontal"]).default("vertical"),
  })
  .strict()
  .refine((pair) => pair.a !== pair.b, {
    message: "a and b must be different selectors",
    path: ["b"],
  });

const radiusList = z
  .array(z.union([z.number().min(0), z.literal("full")]))
  .default([]);

const colorList = z
  .array(
    z
      .string()
      .trim()
      .refine(
        (value) => parseCssColor(value) !== undefined,
        "must be #rgb, #rrggbb, #rrggbbaa, rgb() or rgba()",
      ),
  )
  .default([]);

const scaleRoles = ["control", "card", "panel", "chip", "divider"] as const;

const shareSchema = z.number().gt(0).max(1);

const primaryRegionSchema = z
  .object({
    selector: z.string().trim().min(1),
    minShare: z.union([
      shareSchema,
      z
        .record(z.string().trim().min(1), shareSchema)
        .refine(
          (record) => Object.keys(record).length > 0,
          "must name at least one viewport",
        ),
    ]),
  })
  .strict();

const alarmSchema = z
  .object({ colors: colorList, brand: colorList, ignore: selectorList })
  .strict()
  .default({ colors: [], brand: [], ignore: [] });

const namingSchema = z
  .object({
    surfaces: z
      .record(z.string().trim().min(1), z.string().trim().min(1))
      .default({})
      .refine(
        (surfaces) => Object.keys(surfaces).length !== 1,
        "declare at least two surfaces to compare",
      ),
  })
  .strict()
  .default({ surfaces: {} });

const emptyStateSchema = z
  .object({
    regions: z
      .array(
        z
          .object({
            selector: z.string().trim().min(1),
            items: z.string().trim().min(1),
          })
          .strict(),
      )
      .default([]),
    auto: z.boolean().default(true),
    ignore: selectorList,
  })
  .strict()
  .default({ regions: [], auto: true, ignore: [] });

const pageSchema = z
  .object({
    ctaSelectors: selectorList,
    placeholderPatterns: regexList,
    claimsAllow: z.array(z.string().trim().min(1)).default([]),
  })
  .strict();

const scalesSchema = z
  .object({
    spacing: z
      .array(
        z.union([
          z.number().finite().nonnegative(),
          z.object({ multipleOf: z.number().finite().positive() }).strict(),
        ]),
      )
      .default([]),
    controlHeights: z.array(z.number().positive()).default([]),
    radius: z
      .object({
        control: radiusList,
        card: radiusList,
        panel: radiusList,
        chip: radiusList,
      })
      .strict()
      .default({ control: [], card: [], panel: [], chip: [] }),
    border: z
      .object({ divider: colorList, control: colorList })
      .strict()
      .default({ divider: [], control: [] }),
    roles: z
      .object({
        control: selectorList,
        card: selectorList,
        panel: selectorList,
        chip: selectorList,
        divider: selectorList,
      })
      .strict()
      .default({ control: [], card: [], panel: [], chip: [], divider: [] }),
    /** Off-scale repeats in one context that become a design-system question. */
    suggestAfter: z.number().int().min(2).default(5),
  })
  .strict()
  .default({
    spacing: [],
    controlHeights: [],
    radius: { control: [], card: [], panel: [], chip: [] },
    border: { divider: [], control: [] },
    roles: { control: [], card: [], panel: [], chip: [], divider: [] },
    suggestAfter: 5,
  });

const diagnosticSelectors = z
  .array(z.string().trim().min(1))
  .refine(
    (values) => new Set(values).size === values.length,
    "selectors must be unique",
  )
  .default([]);
export const touchReachabilityConfigSchema = z
  .object({ ignore: diagnosticSelectors })
  .strict();
export const livenessConfigSchema = z
  .object({
    selectors: diagnosticSelectors,
    auto: z.boolean().default(true),
    ignore: diagnosticSelectors,
  })
  .strict();

export const mediaFillConfigSchema = z
  .object({
    auto: z.boolean().default(true),
    bandThreshold: z.number().finite().gt(0).lt(1).default(0.2),
    tolerance: z.number().int().min(0).max(64).default(8),
    ignore: selectorList,
  })
  .strict()
  .prefault({});
/** The kinds of content a component-content law allows or keeps to hover. */
export const contentKinds = [
  "text",
  "icon",
  "image",
  "control",
  "media",
] as const;
export type ContentKind = (typeof contentKinds)[number];

export const collectionActions = ["open", "rename", "delete"] as const;
export const collectionsConfigSchema = z
  .array(
    z
      .object({
        selector: z.string().trim().min(1),
        name: z.string().trim().min(1).optional(),
        actions: z
          .array(z.enum(collectionActions))
          .min(1)
          .refine(
            (values) => new Set(values).size === values.length,
            "actions must be unique",
          )
          .default([...collectionActions]),
      })
      .strict(),
  )
  .refine(
    (values) =>
      new Set(values.map(({ selector }) => selector)).size === values.length,
    "collection selectors must be unique",
  )
  .default([]);

const copyEntrySchema = z
  .object({
    term: z.string().trim().min(1),
    preferred: z.string().trim().min(1),
  })
  .strict();

const copyPolicyFields = {
  locale: z.enum(["en-US", "en-GB", "en-CA", "en-AU"]),
  glossary: z.array(
    copyEntrySchema.extend({
      preferred: z.string().trim().min(1).optional(),
    }),
  ),
  retired: z.array(copyEntrySchema),
  jargon: z.array(copyEntrySchema),
  schemaWords: z.array(z.string().trim().min(1)),
  properNouns: z.array(z.string().trim().min(1)),
};

/** A file policy has no defaults until it is merged with project settings. */
export const copyPolicySchema = z.object(copyPolicyFields).strict().partial();
export const copyConfigSchema = z
  .object({
    ...copyPolicyFields,
    locale: copyPolicyFields.locale.optional(),
    glossary: copyPolicyFields.glossary.default([]),
    retired: copyPolicyFields.retired.default([]),
    jargon: copyPolicyFields.jargon.default([]),
    schemaWords: copyPolicyFields.schemaWords.default([]),
    properNouns: copyPolicyFields.properNouns.default([]),
  })
  .strict();
export type CopyConfig = z.infer<typeof copyConfigSchema>;
export type CopyPolicy = z.infer<typeof copyPolicySchema>;

export {
  type ContentStressProfile,
  contentStressProfileSchema,
  contentStressProfiles,
  type StressProfile,
  stressProfileSchema,
  stressProfiles,
} from "./stress.js";

function uniqueArray<T extends z.ZodType<string>>(item: T) {
  return z
    .array(item)
    .min(1)
    .superRefine((values, context) => {
      const seen = new Set<string>();
      for (const [index, value] of values.entries()) {
        if (seen.has(value))
          context.addIssue({
            code: "custom",
            path: [index],
            message: `duplicate entry ${JSON.stringify(value)}`,
          });
        seen.add(value);
      }
    });
}

export const checksConfigSchema = z
  .object({
    shellVisibility: z
      .object({
        floatingOverlays: z
          .array(z.string().trim().min(1))
          .refine(
            (values) => new Set(values).size === values.length,
            "floatingOverlays must be unique",
          )
          .default([]),
      })
      .strict()
      .optional(),
    compoundControls: z
      .object({
        tokenMax: z.number().int().min(1).max(8).default(4),
        minInset: z.number().finite().min(0).default(2),
      })
      .strict()
      .optional(),
    siblingChrome: z.object({ regions: selectorList }).strict().prefault({}),
    explanation: z.enum(["default", "visible"]).default("default"),
    minGap: z.number().min(0).default(3),
    adjacentGap: z
      .object({
        regions: selectorList,
        indicatorMax: z.number().min(0).default(16),
      })
      .strict()
      .prefault({}),
    centeringTolerance: z.number().positive().default(1.5),
    components: z.array(componentSizeSchema).default([]),
    spacingTargets: z.array(spacingTargetSchema).default([]),
    copy: copyConfigSchema.prefault({}),
    glyphAllow: z.array(z.string().min(1)).default([]),
    errorPatterns: z.array(z.string().min(1)).default([]),
    selectedState: z
      .object({
        minColorDelta: z.number().min(1).max(255).default(24),
      })
      .strict()
      .default({ minColorDelta: 24 }),
    probe: z
      .object({
        enabled: z.boolean().default(true),
        everywhere: z.boolean().default(false),
        respectControlIntent: z.boolean().default(false),
        skip: z.array(z.string().trim().min(1)).default([]),
        maxControls: z.number().int().positive().default(80),
        waitMs: z.number().int().min(0).default(350),
        controlTimeoutMs: z.number().int().positive().default(5000),
        stateTimeoutMs: z.number().int().positive().default(60000),
        /** Run target for the whole probe in ms (resolved default 400000); 0 = no target. No zod default: keeps config hashes stable. */
        flowBudgetMs: z.number().int().min(0).optional(),
        /** Longest wait in ms for an idle host before re-probing a flow whose probe reached nothing (resolved default 60000); 0 = no wait and no retry. No zod default. */
        idleWaitMs: z.number().int().min(0).optional(),
        /** Open disclosures and check what they reveal (resolved default true). No zod default. */
        disclosures: z.boolean().optional(),
        /** Revealed-state observations per state (resolved default 12); 0 = none. No zod default. */
        maxRevealed: z.number().int().min(0).optional(),
        /** A command palette shortcut in Playwright key syntax ("Meta+K"), pressed once per state. No zod default. */
        commandPalette: z.string().trim().min(1).optional(),
      })
      .strict()
      .default({
        enabled: true,
        everywhere: false,
        respectControlIntent: false,
        skip: [],
        maxControls: 80,
        waitMs: 350,
        controlTimeoutMs: 5000,
        stateTimeoutMs: 60000,
      }),
    /**
     * `idiom check --gate`: the build gate's wall-clock budget (resolved
     * default 180000) and globs of changed files that never affect the UI.
     * No zod default: keeps config hashes stable.
     */
    gate: z
      .object({
        budgetMs: z.number().int().min(1).optional(),
        nonUi: z
          .array(
            z
              .string()
              .refine(
                validGlob,
                "must be a project-relative glob using *, ? or **; braces, negation and extglobs are unsupported",
              ),
          )
          .optional(),
        /**
         * A large change made the same way to most items of a repeated
         * container asks a decision question (defaults: enabled, 0.1).
         */
        repeatedChange: z
          .object({
            enabled: z.boolean().optional(),
            minAreaRatio: z.number().gt(0).max(1).optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    /**
     * `idiom check --stress`: worst-case content and viewport profiles. The
     * profiles a configured run uses (default all six), whether `check` and
     * `check --gate` run them on every capture (`gate`), and the project's
     * fixture hook for content profiles. No zod default: keeps config hashes
     * stable for projects without it.
     */
    stress: z
      .object({
        profiles: uniqueArray(stressProfileSchema).optional(),
        gate: z.boolean().optional(),
        fixture: z
          .object({
            param: z
              .string()
              .regex(
                /^[A-Za-z][A-Za-z0-9_-]*$/,
                "must be a query parameter name: a letter, then letters, digits, - or _",
              ),
            flows: uniqueArray(z.string().min(1)).optional(),
            profiles: uniqueArray(contentStressProfileSchema).optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    /**
     * The Claude Code plugin's Stop hook (`idiom turn-end`): whether it runs a
     * check at all, its run budget (resolved default 90000; capped below the
     * hook's 120 s provider timeout), the severity that blocks (resolved
     * default major) and how many blocking rounds a session epoch allows
     * (resolved default 3). No zod default: keeps config hashes stable.
     */
    turnEnd: z
      .object({
        enabled: z.boolean().optional(),
        budgetMs: z.number().int().min(1000).max(100_000).optional(),
        failOn: z.enum(["blocker", "major", "minor"]).optional(),
        rounds: z.number().int().min(1).max(8).optional(),
      })
      .strict()
      .optional(),
    /**
     * Development-server signs on a captured page (Vite or webpack client
     * scripts, React or Next.js development builds, framework error
     * overlays): `"warn"` (the behaviour when unset) prints one warning and
     * records it in run.json; `"allow"` skips detection. No zod default:
     * keeps normalized settings and config hashes stable.
     */
    devServer: z.enum(["warn", "allow"]).optional(),
    /**
     * Navigation entry points group by destination: the pathname (resolved
     * default), plus the query, or plus the query and hash. No zod default.
     */
    duplicateEntry: z
      .object({ navigation: z.enum(["pathname", "query", "full"]).optional() })
      .strict()
      .optional(),
    disguisedControl: z
      .object({ placeholderPatterns: regexList, ignore: selectorList })
      .strict()
      .default({ placeholderPatterns: [], ignore: [] }),
    freshState: z
      .object({
        historyNames: regexList,
        historySelectors: selectorList,
        unsavedPatterns: regexList,
        unsavedSelectors: selectorList,
      })
      .strict()
      .default({
        historyNames: [],
        historySelectors: [],
        unsavedPatterns: [],
        unsavedSelectors: [],
      }),
    mirrored: z.array(mirroredPairSchema).default([]),
    motion: z
      .object({
        maxMs: z.number().finite().positive().default(150),
        durations: z
          .array(z.number().finite().positive())
          .refine(
            (values) => new Set(values).size === values.length,
            "durations must be unique",
          )
          .default([]),
        selectors: z.array(z.string().trim().min(1)).default([]),
        /** Smallest visible change (px) a content snap must reach. */
        minExtentPx: z.number().finite().positive().default(24),
      })
      .strict()
      .default({ maxMs: 150, durations: [], selectors: [], minExtentPx: 24 }),
    fieldGroups: z
      .object({
        inner: z.number().min(0).default(4),
        between: z.number().min(0).default(12),
      })
      .strict()
      .refine((value) => value.between >= value.inner, {
        message: "between must be at least inner",
        path: ["between"],
      })
      .default({ inner: 4, between: 12 }),
    scales: scalesSchema,
    designDrift: designDriftConfigSchema.optional(),
    luminanceParity: z
      .object({ primarySelectors: selectorList, ignore: selectorList })
      .strict()
      .prefault({}),
    frame: z
      .object({
        selector: z.string().trim().min(1).optional(),
        minLuminanceDelta: z.number().finite().min(0).max(1).default(0.05),
      })
      .strict()
      .prefault({}),
    targetSize: z
      .object({
        fine: z.number().finite().positive().default(24),
        coarse: z.number().finite().positive().default(44),
        narrowBelow: z.number().finite().positive().default(768),
      })
      .strict()
      .refine((value) => value.coarse >= value.fine, {
        message: "coarse must be at least fine",
        path: ["coarse"],
      })
      .optional(),
    primaryRegion: primaryRegionSchema.optional(),
    alarm: alarmSchema,
    naming: namingSchema,
    progressWithinMs: z.number().int().positive().default(1000),
    /** The probe's held replay: how long the action's responses are held. */
    loading: z
      .object({ delayMs: z.number().int().positive().default(1500) })
      .strict()
      .prefault({}),
    failure: z
      .object({
        mode: z.enum(["status", "network"]).default("status"),
        status: z.number().int().min(400).max(599).default(500),
        feedbackWithinMs: z.number().int().positive().default(2000),
      })
      .strict()
      .prefault({}),
    emptyState: emptyStateSchema,
    page: pageSchema.optional(),
    bandEdges: z
      .object({
        enabled: z.boolean().default(true),
        tolerance: z.number().finite().nonnegative().default(8),
      })
      .strict()
      .optional(),
    wordBreak: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .optional(),
    touchReachability: touchReachabilityConfigSchema.optional(),
    liveness: livenessConfigSchema.optional(),
    visualBlank: z
      .object({
        enabled: z.boolean().default(true),
        swatchSelectors: selectorList,
      })
      .strict()
      .prefault({}),
    loadingStuck: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    mediaFill: mediaFillConfigSchema,
    collections: collectionsConfigSchema,
    fonts: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    links: z
      .object({
        enabled: z.boolean().default(true),
        external: z.boolean().default(false),
        timeoutMs: z.number().int().positive().default(5000),
        budgetMs: z.number().int().positive().default(30000),
        concurrency: z.number().int().min(1).max(32).default(4),
        /** Absolute-URL or path prefixes that are never requested. */
        ignore: z.array(z.string().trim().min(1)).default([]),
      })
      .strict()
      .prefault({}),
    focusVisible: z
      .object({ enabled: z.boolean().default(true), ignore: selectorList })
      .strict()
      .prefault({}),
    keyboardTrap: z
      .object({ enabled: z.boolean().default(true), ignore: selectorList })
      .strict()
      .prefault({}),
    focusObscured: z
      .object({ enabled: z.boolean().default(true), ignore: selectorList })
      .strict()
      .prefault({}),
    lineLength: z
      .object({
        enabled: z.boolean().default(true),
        max: z.number().int().min(20).default(90),
      })
      .strict()
      .prefault({}),
    orphanWord: z
      .object({
        enabled: z.boolean().default(true),
        maxChars: z.number().int().min(1).default(7),
      })
      .strict()
      .prefault({}),
    nestedBorder: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    emptyFrame: z
      .object({
        enabled: z.boolean().default(true),
        ignore: z.array(z.string().trim().min(1)).default([]),
      })
      .strict()
      .prefault({}),
    repeatedRowOrnament: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    glyphOverIcon: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    nativeScrollbar: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    /**
     * Report page scripts that read navigator.webdriver or name the
     * HeadlessChrome token or Idiom's globals, and capture as a person sees
     * the page (webdriver reads false, the UA has no headless token).
     */
    automationSniffing: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    browserDefaultStyle: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    unusedToken: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    hiddenAtRest: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    edgeText: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    crampedPadding: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    headingRhythm: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    typeLegibility: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    numericAlign: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    raggedRow: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    /** row-align: the same control drifting across repeated sibling rows, or a row that wraps. */
    rowAlign: z
      .object({
        enabled: z.boolean().default(true),
        /** CSS px a control's start edge may differ from the edge most rows share. */
        tolerance: z.number().finite().min(0).max(16).default(1),
      })
      .strict()
      .prefault({}),
    /** oversized-control: a switch, checkbox or radio drawn taller than this or than its siblings. */
    oversizedControl: z
      .object({
        enabled: z.boolean().default(true),
        /** CSS px: a drawn switch, checkbox or radio taller than this is reported. */
        maxHeight: z.number().finite().min(12).max(96).default(28),
      })
      .strict()
      .prefault({}),
    /** sibling-affordance: a few siblings missing the action most of their siblings carry. */
    siblingAffordance: z
      .object({
        enabled: z.boolean().default(true),
        /** Share of a group's siblings that must carry an action before the rest are reported. */
        minShare: z.number().finite().min(0.5).max(1).default(0.6),
      })
      .strict()
      .prefault({}),
    /** approved-look: an approved control's look departing from its approval. */
    approvedLook: z
      .object({
        enabled: z.boolean().default(true),
        /** How far each property may move before it is a change. */
        tolerances: z
          .object({
            /** CSS px: the control's width and height, and each part's size. */
            size: z.number().finite().min(0).max(64).default(1),
            fontSize: z.number().finite().min(0).max(64).default(1),
            padding: z.number().finite().min(0).max(64).default(1),
            /** CSS px between consecutive parts. */
            gap: z.number().finite().min(0).max(64).default(1),
            radius: z.number().finite().min(0).max(64).default(1),
            /** CSS px of border width. */
            border: z.number().finite().min(0).max(64).default(1),
            /** CSS px each part may move inside the control. */
            position: z.number().finite().min(0).max(64).default(1),
            /** Font-weight units; 0 = exact. */
            fontWeight: z.number().finite().min(0).max(900).default(0),
          })
          .strict()
          .prefault({}),
      })
      .strict()
      .prefault({}),
    textOcclusion: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    /** a11y-tree-change: compare each state's accessibility tree with its baseline. */
    a11yTree: z
      .object({
        enabled: z.boolean().default(true),
        ignore: z
          .array(
            z.union([
              /** A CSS selector: its subtree is skipped at capture. */
              z.string().trim().min(1),
              /** A role/name pair: dropped at check time. */
              z
                .object({
                  role: z.string().trim().min(1),
                  name: z.string().optional(),
                })
                .strict(),
            ]),
          )
          .default([]),
      })
      .strict()
      .prefault({}),
    controlGap: z
      .object({
        enabled: z.boolean().default(true),
        min: z.number().finite().min(0).max(12).default(4),
        /**
         * Stricter minimums inside named surfaces (a learned law). No zod
         * default: configs without scopes hash as before.
         */
        scopes: z
          .array(
            z
              .object({
                name: z.string().trim().min(1),
                selector: z.string().trim().min(1),
                min: z.number().finite().min(0).max(12),
              })
              .strict(),
          )
          .refine(
            (scopes) =>
              new Set(scopes.map((scope) => scope.selector)).size ===
              scopes.length,
            "controlGap.scopes selectors must be unique",
          )
          .optional(),
      })
      .strict()
      .prefault({}),
    /** Tolerances for text-centering inside named surfaces (a learned law). */
    textCentering: z
      .object({
        scopes: z
          .array(
            z
              .object({
                name: z.string().trim().min(1),
                selector: z.string().trim().min(1),
                tolerance: z.number().positive(),
              })
              .strict(),
          )
          .refine(
            (scopes) =>
              new Set(scopes.map((scope) => scope.selector)).size ===
              scopes.length,
            "textCentering.scopes selectors must be unique",
          )
          .optional(),
      })
      .strict()
      .optional(),
    /**
     * Layout invariants every state of every flow is measured against
     * (learned laws). Group invariants stay on flows and states.
     */
    invariants: z
      .array(
        invariantSchema.refine(
          (invariant) => !isGroupInvariant(invariant),
          "group invariants belong on a flow or state",
        ),
      )
      .optional(),
    negativeSpacing: z
      .object({
        enabled: z.boolean().default(true),
        scope: z.enum(["interface", "all"]).default("interface"),
        include: selectorList,
        ignore: selectorList,
        /** Computed font size (px) at and above which tight letter-spacing is display tracking. */
        displaySize: z.number().finite().positive().default(20),
        /** Tightest letter-spacing (em) exempt on display-size text; 0 turns the exemption off. */
        displayTracking: z.number().finite().min(-1).max(0).default(-0.03),
      })
      .strict()
      .prefault({}),
    inventedContent: z
      .object({ enabled: z.boolean().default(true) })
      .strict()
      .prefault({}),
    toolbarLayout: z
      .object({
        enabled: z.boolean().default(true),
        /** Toolbars measured besides every `[role="toolbar"]`. */
        selectors: selectorList,
        centreTolerance: z.number().finite().min(0).max(8).default(1),
        /**
         * Laws learned for named toolbars (one row; controls centred). No zod
         * default: configs without scopes hash as before.
         */
        scopes: z
          .array(
            z
              .object({
                name: z.string().trim().min(1),
                selector: z.string().trim().min(1),
                law: z.enum(["one-row", "centred"]),
                tolerance: z.number().finite().min(0).max(8).optional(),
              })
              .strict()
              .refine(
                (scope) =>
                  scope.law === "centred" || scope.tolerance === undefined,
                "toolbarLayout.scopes tolerance applies to a centred law only",
              ),
          )
          .refine(
            (scopes) =>
              new Set(
                scopes.map((scope) => `${scope.selector}\u0000${scope.law}`),
              ).size === scopes.length,
            "toolbarLayout.scopes must not repeat a law for one selector",
          )
          .optional(),
      })
      .strict()
      .prefault({}),
    /**
     * Content laws: which kinds of content a component's items show at rest
     * (a learned law). No zod default: configs without it hash as before.
     */
    componentContent: z
      .object({
        scopes: z
          .array(
            z
              .object({
                name: z.string().trim().min(1),
                selector: z.string().trim().min(1),
                allow: z.array(z.enum(contentKinds)),
                hoverOnly: z.array(z.enum(contentKinds)).optional(),
                /** The ruling the law cites, for example `ruling 3`. */
                source: z.string().trim().min(1).optional(),
              })
              .strict()
              .refine(
                (scope) =>
                  new Set(scope.allow).size === scope.allow.length &&
                  new Set(scope.hoverOnly ?? []).size ===
                    (scope.hoverOnly ?? []).length,
                "componentContent.scopes allow and hoverOnly must not repeat a kind",
              )
              .refine(
                (scope) =>
                  !(scope.hoverOnly ?? []).some((kind) =>
                    scope.allow.includes(kind),
                  ),
                "componentContent.scopes allow and hoverOnly must not share a kind",
              ),
          )
          .refine(
            (scopes) =>
              new Set(scopes.map((scope) => scope.selector)).size ===
              scopes.length,
            "componentContent.scopes selectors must be unique",
          )
          .optional(),
      })
      .strict()
      .optional(),
    images: z
      .object({
        enabled: z.boolean().default(true),
        distortionTolerance: z.number().finite().gt(0).lt(1).default(0.03),
      })
      .strict()
      .prefault({}),
    layoutShift: z
      .object({
        enabled: z.boolean().default(true),
        max: z.number().finite().min(0).default(0.1),
      })
      .strict()
      .prefault({}),
    interactionShift: z
      .object({
        enabled: z.boolean().default(true),
        minDistance: z.number().finite().min(0).default(4),
      })
      .strict()
      .prefault({}),
  })
  .strict();

export type ChecksSettings = z.infer<typeof checksConfigSchema>;

export const defaultChecksSettings: ChecksSettings = checksConfigSchema.parse(
  {},
);

export type CheckMark = {
  purpose:
    | "history"
    | "unsaved"
    | "disguised-ignore"
    | "mirrored"
    | "primary-action"
    | "luminance-ignore"
    | "frame"
    | `scale-${(typeof scaleRoles)[number]}`
    | "primary-region"
    | "alarm-ignore"
    | "naming"
    | "cta"
    | "adjacent-region"
    | "sibling-region"
    | "brief"
    | "empty-ok"
    | "hidden-ok"
    | "jump-ok"
    | "spacing-include"
    | "spacing-ignore"
    | "gap-scope"
    | "centering-scope"
    | "toolbar-scope"
    | "content-scope";
  selector: string;
};

/** A decided brief's assertion selectors, resolved like configured marks. */
export function briefMarks(selectors: readonly string[] = []): CheckMark[] {
  return selectors.map((selector) => ({ purpose: "brief" as const, selector }));
}

/** The chrome-default scans observe runs, from the three rule toggles. */
export function chromeDefaultsOptions(checks: ChecksSettings) {
  return {
    nativeScrollbar: checks.nativeScrollbar.enabled,
    browserDefaultStyle: checks.browserDefaultStyle.enabled,
    unusedToken: checks.unusedToken.enabled,
  };
}

/** The accessibility-tree capture: its selector ignores, or undefined when off. */
export function a11yTreeCaptureOptions(checks: ChecksSettings) {
  return checks.a11yTree.enabled
    ? {
        ignore: checks.a11yTree.ignore.filter(
          (entry): entry is string => typeof entry === "string",
        ),
      }
    : undefined;
}

/** The in-page legibility and layout scans observe runs, from their rule toggles. */
export function legibilityOptions(checks: ChecksSettings) {
  return {
    hiddenAtRest: checks.hiddenAtRest.enabled,
    edgeText: checks.edgeText.enabled,
    crampedPadding: checks.crampedPadding.enabled,
    headingRhythm: checks.headingRhythm.enabled,
    typeLegibility: checks.typeLegibility.enabled,
    numericAlign: checks.numericAlign.enabled,
    raggedRow: checks.raggedRow.enabled,
    rowAlign: checks.rowAlign.enabled,
    oversizedControl: checks.oversizedControl.enabled,
    siblingAffordance: checks.siblingAffordance.enabled,
    controlGap: checks.controlGap.enabled,
    negativeSpacing: checks.negativeSpacing.enabled,
    negativeSpacingScope: checks.negativeSpacing.scope,
    negativeSpacingDisplaySize: checks.negativeSpacing.displaySize,
    negativeSpacingDisplayTracking: checks.negativeSpacing.displayTracking,
    toolbarLayout: checks.toolbarLayout.enabled,
    componentContent: (checks.componentContent?.scopes?.length ?? 0) > 0,
  };
}

/**
 * The legibility scans a revealed-state observation records: only row-align,
 * oversized-control and sibling-affordance (the revealed-state checks that
 * read in-page scans).
 */
export function revealedLegibilityOptions(
  checks: ChecksSettings,
): LegibilityToggles {
  return {
    hiddenAtRest: false,
    edgeText: false,
    crampedPadding: false,
    headingRhythm: false,
    typeLegibility: false,
    numericAlign: false,
    raggedRow: false,
    controlGap: false,
    negativeSpacing: false,
    toolbarLayout: false,
    componentContent: false,
    rowAlign: checks.rowAlign.enabled,
    oversizedControl: checks.oversizedControl.enabled,
    siblingAffordance: checks.siblingAffordance.enabled,
  };
}

/**
 * The legibility scans an HTML design reference records: only
 * sibling-affordance, so a section the design also leaves without an action
 * reads as an intended exception. Undefined when the check is off.
 */
export function designLegibilityOptions(
  checks: ChecksSettings,
): LegibilityToggles | undefined {
  if (!checks.siblingAffordance.enabled) return undefined;
  return {
    hiddenAtRest: false,
    edgeText: false,
    crampedPadding: false,
    headingRhythm: false,
    typeLegibility: false,
    numericAlign: false,
    raggedRow: false,
    controlGap: false,
    negativeSpacing: false,
    toolbarLayout: false,
    componentContent: false,
    rowAlign: false,
    oversizedControl: false,
    siblingAffordance: true,
  };
}

/**
 * Content a state declares hidden on purpose: its `intentionallyHidden`
 * selectors and the selectors its steps wait to become hidden. The
 * hidden-at-rest scan skips them and their descendants.
 */
export function hiddenOkMarks(state: {
  intentionallyHidden?: readonly string[] | undefined;
  steps?: ReadonlyArray<object> | undefined;
}): CheckMark[] {
  const waited = (state.steps ?? []).flatMap((step) =>
    "action" in step &&
    step.action === "waitFor" &&
    "state" in step &&
    step.state === "hidden" &&
    "selector" in step &&
    typeof step.selector === "string"
      ? [step.selector]
      : [],
  );
  return [...new Set([...(state.intentionallyHidden ?? []), ...waited])].map(
    (selector) => ({ purpose: "hidden-ok" as const, selector }),
  );
}

/** Boxes declared intentionally empty; the empty-frame scan skips them. */
export function emptyOkMarks(selectors: readonly string[] = []): CheckMark[] {
  return [...new Set(selectors)].map((selector) => ({
    purpose: "empty-ok" as const,
    selector,
  }));
}

/** Elements a state moves or resizes on purpose; state-jump skips them. */
export function jumpOkMarks(selectors: readonly string[] = []): CheckMark[] {
  return [...new Set(selectors)].map((selector) => ({
    purpose: "jump-ok" as const,
    selector,
  }));
}

/**
 * Configured selectors the capture resolves into the observation artifact,
 * so review-time checks can honour them without evaluating CSS.
 */
export function checkMarks(checks: ChecksSettings): CheckMark[] {
  return [
    ...checks.luminanceParity.primarySelectors.map((selector) => ({
      purpose: "primary-action" as const,
      selector,
    })),
    ...checks.luminanceParity.ignore.map((selector) => ({
      purpose: "luminance-ignore" as const,
      selector,
    })),
    ...(checks.frame.selector === undefined
      ? []
      : [{ purpose: "frame" as const, selector: checks.frame.selector }]),
    ...checks.freshState.historySelectors.map((selector) => ({
      purpose: "history" as const,
      selector,
    })),
    ...checks.freshState.unsavedSelectors.map((selector) => ({
      purpose: "unsaved" as const,
      selector,
    })),
    ...checks.disguisedControl.ignore.map((selector) => ({
      purpose: "disguised-ignore" as const,
      selector,
    })),
    ...[...new Set(checks.mirrored.flatMap((pair) => [pair.a, pair.b]))].map(
      (selector) => ({ purpose: "mirrored" as const, selector }),
    ),
    ...scaleRoles.flatMap((role) =>
      [...new Set(checks.scales.roles[role])].map((selector) => ({
        purpose: `scale-${role}` as const,
        selector,
      })),
    ),
    ...(checks.primaryRegion === undefined
      ? []
      : [
          {
            purpose: "primary-region" as const,
            selector: checks.primaryRegion.selector,
          },
        ]),
    ...[...new Set(checks.alarm.ignore)].map((selector) => ({
      purpose: "alarm-ignore" as const,
      selector,
    })),
    ...[...new Set(Object.values(checks.naming.surfaces))].map((selector) => ({
      purpose: "naming" as const,
      selector,
    })),
    ...[...new Set(checks.page?.ctaSelectors ?? [])].map((selector) => ({
      purpose: "cta" as const,
      selector,
    })),
    ...[...new Set(checks.adjacentGap.regions)].map((selector) => ({
      purpose: "adjacent-region" as const,
      selector,
    })),
    ...[...new Set(checks.siblingChrome.regions)].map((selector) => ({
      purpose: "sibling-region" as const,
      selector,
    })),
    ...emptyOkMarks(checks.emptyFrame.ignore),
    ...[...new Set(checks.negativeSpacing.include)].map((selector) => ({
      purpose: "spacing-include" as const,
      selector,
    })),
    ...[...new Set(checks.negativeSpacing.ignore)].map((selector) => ({
      purpose: "spacing-ignore" as const,
      selector,
    })),
    ...[
      ...new Set(
        (checks.controlGap.scopes ?? []).map(({ selector }) => selector),
      ),
    ].map((selector) => ({ purpose: "gap-scope" as const, selector })),
    ...[
      ...new Set(
        (checks.textCentering?.scopes ?? []).map(({ selector }) => selector),
      ),
    ].map((selector) => ({ purpose: "centering-scope" as const, selector })),
    ...[
      ...new Set([
        ...checks.toolbarLayout.selectors,
        ...(checks.toolbarLayout.scopes ?? []).map(({ selector }) => selector),
      ]),
    ].map((selector) => ({ purpose: "toolbar-scope" as const, selector })),
    ...[
      ...new Set(
        (checks.componentContent?.scopes ?? []).map(({ selector }) => selector),
      ),
    ].map((selector) => ({ purpose: "content-scope" as const, selector })),
  ];
}

export const productionConfigExample = `add server.production to .idiom/project.json, for example:
{"server":{"production":{"build":"npm run build","start":"npm run start -- --port 3000","distDir":".next","env":{"PORT":"3000","DATA_DIR":"\${dataDir}"}}}}`;

export const productionSchema = z
  .object({
    reuseBuild: z.boolean().default(false),
    build: z.string().trim().min(1),
    start: z.string().trim().min(1),
    distDir: z
      .string()
      .trim()
      .min(1)
      .refine(
        (path) =>
          !path.startsWith("/") &&
          !path.includes("\\") &&
          !/^[A-Za-z]:/.test(path) &&
          path
            .split("/")
            .every((part) => part !== ".." && part !== "." && part !== "") &&
          ![".git", ".idiom", ".ab"].includes(path.split("/")[0] ?? ""),
        "must be a contained project-relative output directory (without . or .. segments)",
      )
      .optional(),
    env: z.record(z.string(), z.string()).default({}),
  })
  .strict();

/** Routes `idiom coverage` leaves out of the uncaptured list. */
const coverageSchema = z
  .object({ exclude: z.array(z.string().trim().min(1)).default([]) })
  .strict();

const briefSectionContents = [
  "decision",
  "options",
  "criteria",
  "outOfScope",
  "evidence",
  "references",
  "text",
] as const;
export type BriefSectionContent = (typeof briefSectionContents)[number];

const briefSectionSchema = z
  .object({
    heading: z.string().trim().min(1).max(80),
    content: z.enum(briefSectionContents),
    /** Fixed Markdown for a `text` section; required there and nowhere else. */
    body: z.string().trim().min(1).optional(),
  })
  .strict();
export type BriefSection = z.infer<typeof briefSectionSchema>;

const briefReferenceSchema = z
  .object({
    name: z.string().trim().min(1),
    /** Documented tiers: bar, always, floor. */
    tier: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9-]*$/, "must be a lowercase tier such as bar"),
    note: z.string().trim().min(1),
    url: z.string().url().optional(),
    /** The product's equivalent public screens, read by `idiom brief research`. */
    pages: z
      .array(
        z
          .object({
            surface: z.string().trim().min(1),
            url: z.string().url(),
          })
          .strict(),
      )
      .max(20)
      .optional(),
  })
  .strict();
export type BriefReference = z.infer<typeof briefReferenceSchema>;

/** Sections the rendered brief must carry exactly once. */
const requiredBriefSections = ["decision", "criteria", "evidence"] as const;

/** `idiom brief`: the bar-setting products and the brief's ticket headings. */
export const briefConfigSchema = z
  .object({
    $comment: z.string().optional(),
    ticketTemplate: z
      .object({ sections: z.array(briefSectionSchema).min(1) })
      .strict()
      .optional(),
    references: z.array(briefReferenceSchema).default([]),
    /** `idiom brief "<request>" --research`: the run's wall-clock budget. */
    researchBudgetMs: z.number().int().min(60_000).max(3_600_000).optional(),
    /** Web searches allowed per research question. */
    researchMaxSearches: z.number().int().min(1).max(20).optional(),
  })
  .strict()
  .superRefine((brief, context) => {
    const sections = brief.ticketTemplate?.sections;
    if (sections === undefined) return;
    const seen = new Map<string, number>();
    for (const [index, section] of sections.entries()) {
      const path = ["ticketTemplate", "sections", index];
      if (section.content === "text" && section.body === undefined)
        context.addIssue({
          code: "custom",
          path: [...path, "body"],
          message: "a text section needs a body",
        });
      if (section.content !== "text" && section.body !== undefined)
        context.addIssue({
          code: "custom",
          path: [...path, "body"],
          message: "only a text section takes a body",
        });
      if (section.content === "text") continue;
      const prior = seen.get(section.content);
      if (prior !== undefined)
        context.addIssue({
          code: "custom",
          path: [...path, "content"],
          message: `${JSON.stringify(section.content)} already appears at sections[${prior}]`,
        });
      else seen.set(section.content, index);
    }
    for (const content of requiredBriefSections)
      if (!seen.has(content))
        context.addIssue({
          code: "custom",
          path: ["ticketTemplate", "sections"],
          message: `must include a ${JSON.stringify(content)} section`,
        });
  });
export type BriefConfig = z.infer<typeof briefConfigSchema>;

/** Autobuild's spec standard. */
export const DEFAULT_BRIEF_TICKET_TEMPLATE: BriefSection[] = [
  { heading: "What and why", content: "decision" },
  { heading: "Acceptance criteria", content: "criteria" },
  { heading: "Out of scope", content: "outOfScope" },
  { heading: "Evidence", content: "evidence" },
];

export const DEFAULT_BRIEF_RESEARCH_BUDGET_MS = 900_000;
export const DEFAULT_BRIEF_RESEARCH_MAX_SEARCHES = 5;

/** `checks.gate.budgetMs` when unset: three minutes. */
export const DEFAULT_GATE_BUDGET_MS = 180_000;

export type GateSettings = { budgetMs: number; nonUi: string[] };

export function resolveGateConfig(project: {
  checks: {
    gate?:
      | { budgetMs?: number | undefined; nonUi?: string[] | undefined }
      | undefined;
  };
}): GateSettings {
  return {
    budgetMs: project.checks.gate?.budgetMs ?? DEFAULT_GATE_BUDGET_MS,
    nonUi: project.checks.gate?.nonUi ?? [],
  };
}

/** `checks.gate.repeatedChange.minAreaRatio` when unset: 10% of the container. */
export const DEFAULT_REPEATED_CHANGE_MIN_AREA_RATIO = 0.1;

export type RepeatedChangeSettings = { enabled: boolean; minAreaRatio: number };

/** `checks.gate.repeatedChange` with its defaults applied. */
export function repeatedChangeSettings(project: {
  checks: {
    gate?:
      | {
          repeatedChange?:
            | {
                enabled?: boolean | undefined;
                minAreaRatio?: number | undefined;
              }
            | undefined;
        }
      | undefined;
  };
}): RepeatedChangeSettings {
  const config = project.checks.gate?.repeatedChange;
  return {
    enabled: config?.enabled ?? true,
    minAreaRatio:
      config?.minAreaRatio ?? DEFAULT_REPEATED_CHANGE_MIN_AREA_RATIO,
  };
}

export type StressSettings = {
  /** The profiles a configured run uses; every profile when unset. */
  profiles: StressProfile[];
  /** `check` and `check --gate` run the profiles on every capture. */
  gate: boolean;
  fixture?:
    | { param: string; flows?: string[]; profiles: ContentStressProfile[] }
    | undefined;
};

/** `checks.stress` with its defaults applied. */
export function resolveStressConfig(project: {
  checks: { stress?: z.infer<typeof checksConfigSchema>["stress"] };
}): StressSettings {
  const stress = project.checks.stress;
  const fixture = stress?.fixture;
  return {
    profiles: [...(stress?.profiles ?? stressProfiles)],
    gate: stress?.gate === true,
    ...(fixture === undefined
      ? {}
      : {
          fixture: {
            param: fixture.param,
            ...(fixture.flows === undefined ? {} : { flows: fixture.flows }),
            profiles: [...(fixture.profiles ?? contentStressProfiles)],
          },
        }),
  };
}

export type TurnEndSettings = {
  enabled: boolean;
  budgetMs: number;
  failOn: "blocker" | "major" | "minor";
  rounds: number;
};

/** `checks.turnEnd` when unset: on, 90 s, major, three rounds. */
export const DEFAULT_TURN_END: TurnEndSettings = {
  enabled: true,
  budgetMs: 90_000,
  failOn: "major",
  rounds: 3,
};

/** The turn-end check's settings; `undefined` (no project) is every default. */
export function resolveTurnEndConfig(
  project:
    | {
        checks: {
          turnEnd?:
            | {
                enabled?: boolean | undefined;
                budgetMs?: number | undefined;
                failOn?: TurnEndSettings["failOn"] | undefined;
                rounds?: number | undefined;
              }
            | undefined;
        };
      }
    | undefined,
): TurnEndSettings {
  const block = project?.checks.turnEnd;
  return {
    enabled: block?.enabled ?? DEFAULT_TURN_END.enabled,
    budgetMs: block?.budgetMs ?? DEFAULT_TURN_END.budgetMs,
    failOn: block?.failOn ?? DEFAULT_TURN_END.failOn,
    rounds: block?.rounds ?? DEFAULT_TURN_END.rounds,
  };
}

export type BriefSettings = {
  sections: BriefSection[];
  references: BriefReference[];
  researchBudgetMs: number;
  researchMaxSearches: number;
};

export function briefSettings(
  project: { brief?: BriefConfig | undefined } | undefined,
): BriefSettings {
  return {
    sections:
      project?.brief?.ticketTemplate?.sections ?? DEFAULT_BRIEF_TICKET_TEMPLATE,
    references: project?.brief?.references ?? [],
    researchBudgetMs:
      project?.brief?.researchBudgetMs ?? DEFAULT_BRIEF_RESEARCH_BUDGET_MS,
    researchMaxSearches:
      project?.brief?.researchMaxSearches ??
      DEFAULT_BRIEF_RESEARCH_MAX_SEARCHES,
  };
}

/** Where a text-setting pass runs: on, off, or named viewports. */
const textSettingScopeSchema = z.union([
  z.boolean(),
  z.array(z.string().min(1)).min(1),
]);

const projectInputSchema = z
  .object({
    version: z.literal(1),
    app: z
      .object({
        name: z.string(),
        framework: z.enum(["nextjs", "other"]),
      })
      .strict(),
    server: z
      .object({
        build: z.string(),
        start: z.string(),
        readyUrl: z.string(),
        port: z.number(),
        fixedPort: z.boolean().optional(),
        env: z.record(z.string(), z.string()),
        production: productionSchema.optional(),
        startupTimeoutMs: z.number().default(60_000),
        /** Reuse a server already answering at readyUrl instead of starting one. No default. */
        reuse: z.boolean().optional(),
      })
      .strict(),
    viewports: z.array(viewportSchema).default([
      { name: "desktop", width: 1440, height: 900 },
      { name: "mobile", width: 390, height: 844 },
    ]),
    surfaces: surfacesSchema,
    colorSchemes: colorSchemesSchema.optional(),
    capture: z
      .object({
        filmstrips: filmstripConfigSchema.default(() =>
          filmstripConfigSchema.parse({}),
        ),
        timezoneId: z.string().default("America/New_York"),
        locale: z.string().default("en-US"),
        colorScheme: colorSchemeSchema.default("light"),
        colorSchemeAttribute: htmlAttributeNameSchema.optional(),
        reducedMotion: z.boolean().default(true),
        /**
         * Make navigator.webdriver read false, for apps that turn motion off
         * under automation. No default: keeps existing config hashes stable.
         * Unset, it follows `checks.automationSniffing.enabled` (masked when
         * on); set, it wins (`false` shows the real value).
         */
        hideWebdriver: z.boolean().optional(),
        /**
         * Re-check each state under WCAG 1.4.12 text spacing. No default:
         * keeps existing config hashes stable. Unset, the widest declared
         * viewport only; `true` every viewport; `false` off; names, those
         * viewports.
         */
        textSpacing: textSettingScopeSchema.optional(),
        /** Re-check each state at 200% text size (WCAG 1.4.4); scoped like `textSpacing`. */
        textResize: textSettingScopeSchema.optional(),
        fullPage: z.boolean().default(true),
        settleMs: z.number().default(250),
        hostPressureThreshold: z.number().finite().positive().optional(),
        maxFullPageHeight: z.number().int().positive().optional(),
        animationSettleMs: z.number().finite().nonnegative().default(1500),
        maxMinutes: z.number().finite().positive().default(30),
        /**
         * Optional per-state limit: a state whose own work (time with any of
         * its tuples in flight) exceeds it fails alone, as `state-budget`
         * tuple failures normalized as errored/unjudged (exit 3, unwaivable),
         * and the rest of the run continues. Baselines exclude it; resume
         * recaptures it. Off by default; automatic heap protection is separate.
         */
        stateMaxMinutes: z.number().finite().positive().optional(),
        /**
         * Capture lanes (one per viewport and colour scheme) run at once.
         * Each tuple keeps its own fresh context; only tuples overlap.
         */
        concurrency: z.number().int().min(1).max(8).default(4),
      })
      .strict(),
    design: z
      .object({
        tokensFile: z.string().optional(),
        tokens: designTokensSchema.optional(),
        productFile: z.string().default("PRODUCT.md"),
        designFile: z.string().default("DESIGN.md"),
        /** A written spec `idiom sweep` compares each surface against. */
        specFile: z.string().optional(),
        /** How an HTML board's source names its components. */
        componentMarkers: componentMarkersSchema.optional(),
        /** How the app marks the components that boards name. */
        appComponents: appComponentsSchema.optional(),
        /**
         * Where learned tokens came from; shown by `idiom doctor`. A Figma
         * entry pins the learned version and a digest of its tokens, so
         * `idiom nightly` and `idiom doctor` can report that Figma changed.
         */
        sources: z
          .array(
            z.discriminatedUnion("kind", [
              z
                .object({
                  kind: z.literal("claude-design"),
                  source: z.string().trim().min(1),
                })
                .strict(),
              z
                .object({
                  kind: z.literal("figma"),
                  source: z.string().trim().min(1),
                  fileKey: z.string().min(1),
                  version: z.string().min(1),
                  digest: z.string().regex(/^[0-9a-f]{64}$/),
                })
                .strict(),
            ]),
          )
          .optional(),
      })
      .strict(),
    baselines: z
      .object({
        directory: z.string().min(1).optional(),
        ignoreDirty: z
          .array(
            z.string().refine((pattern) => {
              const segments = pattern
                .replaceAll("\\", "/")
                .split("/")
                .filter((part) => part !== "." && part !== "");
              const last = segments.at(-1) ?? "";
              const anyFilename =
                /^[*?]+$/.test(last) &&
                last.includes("*") &&
                (last.match(/\?/g)?.length ?? 0) <= 1;
              const universal =
                segments.every((part) => part === "**" || part === "*") ||
                (anyFilename &&
                  segments.slice(0, -1).every((part) => part === "**"));
              return validGlob(pattern) && segments.length > 0 && !universal;
            }, "must be a repository-relative glob using *, ? or **; root aliases, repository-wide **, absolute paths, parent traversal, braces, negation and extglobs are unsupported"),
          )
          .optional(),
      })
      .strict()
      .optional(),
    agent: z
      .object({
        hooks: z.boolean().optional(),
        uiGlobs: z
          .array(
            z
              .string()
              .refine(
                validGlob,
                "must be a project-relative glob using *, ? or **; braces, negation and extglobs are unsupported",
              ),
          )
          .optional(),
      })
      .strict()
      .optional(),
    checks: checksConfigSchema.default(defaultChecksSettings),
    coverage: coverageSchema.optional(),
    brief: briefConfigSchema.optional(),
    findingNames: z
      .object({
        /** Skip the primary checkout's finding-name memory; for throwaway worktrees. */
        isolatedRegistry: z.boolean().optional(),
      })
      .strict()
      .optional(),
    /** Check runs from linked worktrees kept in the primary checkout. */
    buildRuns: z
      .object({
        /** Newest runs kept; 0 keeps none. Default 30. */
        keep: z.number().int().min(0).optional(),
        /** Runs older than this many days are pruned. Default 14. */
        days: z.number().int().min(1).optional(),
        /** Total size of kept runs, in GB; the oldest are pruned past it. Default 4. */
        maxGB: z.number().positive().optional(),
      })
      .strict()
      .optional(),
    /** false turns off the once-a-day check for a newer Idiom release. */
    updateCheck: z.boolean().optional(),
    /** Consent to send anonymous usage reports to the Idiom maintainers. Absent = never asked, nothing sent. */
    report: z.boolean().optional(),
    /** Anonymous project id for those reports; a random UUID written on consent. */
    reportId: z.uuid().optional(),
    /** How `check` names the ticket a new finding's likely commit refers to. */
    attribution: z
      .object({
        ticketPattern: z
          .string()
          .min(1)
          .refine(isValidPattern, "must be a valid regular expression"),
      })
      .strict()
      .optional(),
    /** `idiom nightly`: which new findings it files, and how. */
    nightly: z
      .object({
        severity: z.enum(["blocker", "major", "minor"]).optional(),
        labels: z
          .array(
            z
              .string()
              .regex(
                /^[A-Za-z0-9][A-Za-z0-9:._-]*$/,
                "must start with a letter or digit and use only letters, digits, :, ., _ or -",
              ),
          )
          .min(1)
          .optional(),
        /** Proposal directory without autobuild; default .idiom/reports/nightly. */
        out: z.string().min(1).optional(),
        /** The state nightly creates tickets in when `ab ticket states` is unavailable; must be a triage-role state when discovery works. */
        triageState: z.string().min(1).optional(),
        /** The ref nightly compares HEAD with; default the remote HEAD (origin/HEAD). */
        base: z.string().min(1).optional(),
        /** Refuse to check or file when HEAD is behind the base. */
        requireCurrent: z.boolean().optional(),
      })
      .strict()
      .optional(),
    /** `idiom learn --corrections`: learn from a person's edits of verified agent UI changes. */
    learn: z
      .object({
        corrections: z
          .object({
            /** Off by default; on records verified origins and proposes. */
            enabled: z.boolean().optional(),
            /** Author or committer names or emails whose commits are an agent's. */
            agentAuthors: z
              .array(z.string().trim().min(1, "must not be blank"))
              .optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    /** `idiom escalations`: whether `idiom watch` answers settled escalations each pass. */
    escalations: z
      .object({
        /** Off by default. */
        watch: z.boolean().optional(),
      })
      .strict()
      .optional(),
    /** Unattended runs (nightly, gate, verify): where their setup breaks are filed. */
    unattended: z
      .object({
        /** auto files when autobuild and ab resolve; off never files. */
        tracker: z.enum(["auto", "autobuild", "off"]).optional(),
        labels: z
          .array(
            z
              .string()
              .regex(
                /^[A-Za-z0-9][A-Za-z0-9:._-]*$/,
                "must start with a letter or digit and use only letters, digits, :, ., _ or -",
              ),
          )
          .min(1)
          .optional(),
      })
      .strict()
      .optional(),
    model: z
      .object({
        provider: critiqueProviderSchema,
        model: z.string(),
        maxFindings: z.number().int().min(1).max(5).default(5),
        /** Used, visibly, only when the primary provider fails. */
        fallback: z
          .object({
            provider: critiqueProviderSchema,
            model: z.string().trim().min(1),
          })
          .strict()
          .optional(),
      })
      .strict()
      .superRefine((model, context) => {
        if (model.fallback?.provider === model.provider)
          context.addIssue({
            code: "custom",
            path: ["fallback", "provider"],
            message: "must differ from model.provider",
          });
      }),
  })
  .strict();

export const projectSchema = projectInputSchema
  .superRefine((project, context) => {
    if (
      project.colorSchemes !== undefined &&
      !project.colorSchemes.includes(project.capture.colorScheme)
    ) {
      context.addIssue({
        code: "custom",
        path: ["colorSchemes"],
        message: `must include capture.colorScheme ${JSON.stringify(project.capture.colorScheme)}`,
      });
    }
    const viewportNames = new Set(project.viewports.map(({ name }) => name));
    for (const key of ["textSpacing", "textResize"] as const) {
      const scope = project.capture[key];
      if (!Array.isArray(scope)) continue;
      for (const [index, name] of scope.entries())
        if (!viewportNames.has(name))
          context.addIssue({
            code: "custom",
            path: ["capture", key, index],
            message: `unknown project viewport ${JSON.stringify(name)}`,
          });
    }
  })
  .transform((project) => ({
    ...project,
    colorSchemes: project.colorSchemes ?? [project.capture.colorScheme],
  }));

export type Project = z.infer<typeof projectSchema>;
export type ColorScheme = z.infer<typeof colorSchemeSchema>;
