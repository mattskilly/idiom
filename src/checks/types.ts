import type {
  ApprovedFile,
  ApprovedLookConfig,
  ApprovedLookObservation,
} from "../approved/schema.js";
import type { ServerLogLine } from "../capture/server-log.js";
import type { ConsoleRecord, ExpectationMismatch } from "../capture/types.js";
import type { LoadedDesign } from "../design/types.js";
import type { InteractionInventory } from "../interaction-contract/schema.js";
import type { DesignDriftConfig } from "../schemas/design.js";
import type {
  ApprovedLookEvidence,
  DesignDriftEvidence,
} from "../schemas/finding.js";
import type { EffectiveInvariant } from "../schemas/invariant.js";
import type { ColorScheme, ContentKind } from "../schemas/project.js";
import type { FindingSeverity } from "../schemas/severity.js";
import type { SpacingTarget } from "../schemas/targets.js";
import type {
  ActionTimeline,
  ActionTimelineArtifact,
  FailureReplay,
  HeldReplay,
  PendingIndicatorKind,
  VisibleChange,
} from "./artifact-schema.js";
import type {
  LivenessArtifact,
  TouchReachabilityArtifact,
} from "./dynamic-schema.js";

export const deterministicCheckIds = [
  "overflow-clip",
  "responsive-break",
  "contrast",
  "a11y-label",
  "target-size",
  "heading-structure",
  "token-drift",
  "console-error",
  "automation-sniffing",
  "missing-state",
  "spacing-rhythm",
  "unexplained-control",
  "text-centering",
  "adjacent-gap",
  "dead-affordance",
  "dead-control",
  "duplicate-entry",
  "component-size",
  "copy-lint",
  "glyph-icon",
  "error-text",
  "native-control",
  "layout-invariants",
  "group-invariants",
  "selected-state",
  "dialog-shell",
  "disguised-control",
  "fresh-state",
  "mirrored-control",
  "motion",
  "element-overlap",
  "clipped-text",
  "field-group",
  "scale-conformance",
  "control-anatomy",
  "luminance-parity",
  "frame",
  "primary-region",
  "alarm-at-rest",
  "cross-surface-naming",
  "published-budget",
  "empty-state",
  "progress-affordance",
  "page-content",
  "band-edges",
  "word-break",
  "shell-visibility",
  "compound-control",
  "sibling-chrome",
  "touch-reachability",
  "liveness",
  "media-fill",
  "visual-blank",
  "loading-stuck",
  "collection-actions",
  "font-loading",
  "broken-link",
  "focus-visible",
  "line-length",
  "orphan-word",
  "image-distortion",
  "broken-image",
  "layout-shift",
  "interaction-shift",
  "design-drift",
  "loading-state-missing",
  "double-submit",
  "error-state-missing",
  "retry-blocked",
  "nested-border",
  "parent-selection",
  "selection-outline",
  "disabled-highlight",
  "brief-mismatch",
  "popover-dismissal",
  "focus-return",
  "spacing-target",
  "detached-flyout",
  "disclosure-affordance",
  "opener-cannot-close",
  "icon-meaning",
  "empty-frame",
  "repeated-row-ornament",
  "glyph-over-icon",
  "native-scrollbar",
  "browser-default-style",
  "unused-token",
  "hidden-at-rest",
  "edge-text",
  "cramped-padding",
  "heading-rhythm",
  "type-legibility",
  "numeric-align",
  "ragged-row",
  "text-occlusion",
  "state-jump",
  "control-gap",
  "negative-spacing",
  "toolbar-layout",
  "invented-content",
  "component-content",
  "a11y-tree-change",
  "keyboard-trap",
  "focus-obscured",
  "row-align",
  "oversized-control",
  "approved-look",
  "sibling-affordance",
] as const;

export type DeterministicCheckId = (typeof deterministicCheckIds)[number];

/** One recorded node of the compact accessibility tree. */
export type A11yTreeNode = {
  /** Computed role, or "generic" for a clickable generic. */
  role: string;
  /** Whitespace-collapsed accessible name, at most 120 chars. */
  name: string;
  /** Headings 1–6. */
  level?: number | undefined;
  checked?: "true" | "false" | "mixed" | undefined;
  expanded?: boolean | undefined;
  selected?: boolean | undefined;
  disabled?: boolean | undefined;
  /** Ancestor landmark/dialog path, "" at top level, e.g. `main > region "Billing"`. */
  landmark: string;
  /** Observe-parity selector. */
  selector: string;
  /** Form fields: named by a label, aria-label, aria-labelledby or title (false when only a placeholder or nothing). */
  labelled?: boolean | undefined;
  /** The name has no letter or digit, or its text is set in an icon font. */
  iconOnly?: boolean | undefined;
  /** A generic element recorded because it looks clickable. */
  clickable?: boolean | undefined;
};

export type A11yTreeObservation = {
  version: 1;
  nodes: A11yTreeNode[];
  truncated: boolean;
};

/** The before tree a tuple is compared with, or why there is none. */
export type A11yTreeBase = { tree: A11yTreeObservation } | { reason: string };

/** A CSS selector (skipped at capture) or a role/name pair (dropped at check time). */
export type A11yTreeIgnore =
  | string
  | { role: string; name?: string | undefined };

export type Rect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ObservedStyles = {
  color: string;
  backgroundColor: string;
  borderTopColor: string;
  borderRightColor: string;
  borderBottomColor: string;
  borderLeftColor: string;
  borderTopWidth: string;
  borderRightWidth: string;
  borderBottomWidth: string;
  borderLeftWidth: string;
  outlineColor: string;
  outlineWidth: string;
  outlineStyle?: string | undefined;
  /** Absent in captures that predate ring-offset measurement. */
  outlineOffset?: string | undefined;
  /** Absent in captures that predate mock-up detection. */
  userSelect?: string | undefined;
  textOverflow?: string | undefined;
  fill: string;
  stroke: string;
  borderTopLeftRadius: string;
  borderTopRightRadius: string;
  borderBottomRightRadius: string;
  borderBottomLeftRadius: string;
  overflowX: string;
  overflowY: string;
  position: string;
};

export type ExpandedObservedStyles = ObservedStyles & {
  borderTopStyle?: string | undefined;
  borderRightStyle?: string | undefined;
  borderBottomStyle?: string | undefined;
  borderLeftStyle?: string | undefined;
  display: string;
  visibility: string;
  opacity: string;
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  lineHeight: string;
  letterSpacing: string;
  textAlign: string;
  textDecorationLine: string;
  textTransform: string;
  whiteSpace: string;
  wordBreak: string;
  paddingTop: string;
  paddingRight: string;
  paddingBottom: string;
  paddingLeft: string;
  marginTop: string;
  marginRight: string;
  marginBottom: string;
  marginLeft: string;
  gap: string;
  flexDirection: string;
  justifyContent: string;
  alignItems: string;
  gridTemplateColumns: string;
  boxShadow: string;
  transform: string;
  zIndex: string;
};

export type PaintedFact =
  | { value: true }
  | { value: false; reason: string; boundary?: string | undefined };

export type ObservedElement = {
  selector: string;
  tag: string;
  text: string;
  visible: boolean;
  painted?: PaintedFact | undefined;
  /**
   * Set when the element sits in a closed `<details>` (outside its summary),
   * or a `hidden`, `inert` or `content-visibility: hidden` subtree: spacing
   * rules do not measure it. Absent in older artifacts.
   */
  spacingExcluded?: string | undefined;
  /** Rule-specific hidden-state evidence; does not change generic visibility. */
  adjacentGapExcluded?: string | undefined;
  /** Contributors and scroll extent excluding wholly unpainted content. */
  paintedContent?:
    | {
        selectors: string[];
        width: number;
        height: number;
        /**
         * Painted text/control contributors partly cut off by this box;
         * marquee tracks excluded. Absent on captures that predate it.
         */
        clipped?:
          | { text: string[]; interactive: string[]; marquee: string[] }
          | undefined;
      }
    | undefined;
  interactive: boolean;
  enabled: boolean;
  headingLevel?: number | undefined;
  rect: Rect;
  scrollWidth: number;
  scrollHeight: number;
  clientWidth: number;
  clientHeight: number;
  outOfFlow: boolean;
  /** Unpadded inline anchor whose rendered text, not an icon or atomic child, sets its size. */
  inlineTextTarget?: boolean | undefined;
  /** Clickable fragments of associated native checkbox/radio labels; absent in legacy captures. */
  targetSizeLabels?: Array<{ selector: string; rects: Rect[] }> | undefined;
  ancestorSelectors: string[];
  authoredProperties?: string[] | undefined;
  /** Index into `tokens.contexts`; absent when the body's context applies. */
  tokenContext?: number | undefined;
  styles: ObservedStyles;
  hitTestWith: string[];
};

export type TypedTokenValue = {
  kind: "color" | "radius" | "spacing" | "control-height" | "other";
  value: string;
  name?: string | undefined;
  theme?: string | undefined;
};

/**
 * A subtree whose colour scheme or referenced custom properties differ from
 * the body's, with the colour token values that apply inside it.
 */
export type TokenContext = {
  colorScheme: string;
  usedScheme: "light" | "dark";
  environment: Record<string, string>;
  normalizedValues: string[];
  typedValues?: TypedTokenValue[] | undefined;
};

export type TokenObservation =
  | { status: "not-configured" }
  | {
      status: "configured";
      source: string;
      declarations: Record<string, string>;
      normalizedValues: string[];
      typedValues?: TypedTokenValue[] | undefined;
      /** App custom properties token values reference, in fingerprint order. */
      contextProperties?: string[] | undefined;
      contexts?: TokenContext[] | undefined;
    };

export type ObservationArtifactV1 = {
  interactionContract?: InteractionInventory | undefined;
  version: 1;
  viewport: { width: number; height: number };
  document: {
    contentType?: string | undefined;
    scrollWidth: number;
    scrollHeight: number;
    clientWidth: number;
    clientHeight: number;
    /**
     * The document's scroll offset when observed, in CSS px; element rects
     * are viewport coordinates at this offset. Absent in older artifacts.
     */
    scrollX?: number | undefined;
    scrollY?: number | undefined;
  };
  elements: ObservedElement[];
  headings: Array<{
    selector: string;
    level: number;
    text: string;
    axeTargets?: string[] | undefined;
  }>;
  tokens: TokenObservation;
};

export type RGB = { r: number; g: number; b: number };

export type PaintUnavailable = { status: "unavailable"; reason: string };

/** A solid colour and the elements whose paint composited to it. */
export type PaintColor = { color: RGB; sources: string[] };

export type SolidPaint =
  | ({ status: "measured" } & PaintColor)
  | PaintUnavailable;

export type TextPaintSample = {
  foreground: RGB;
  background: RGB;
  sources: string[];
};

export type PaintSignals = {
  /** The opaque colour painted behind the element's content. */
  background: SolidPaint;
  /** The element paints its own fill (not a transparent wrapper). */
  surface: boolean;
  primaryAction: boolean;
  /** Rendered label paint; present only on primary actions. */
  text?:
    | { status: "measured"; samples: TextPaintSample[] }
    | { status: "none" }
    | PaintUnavailable
    | undefined;
};

export type FrameShadow = {
  /** Decoration composited within its actual opacity groups. */
  paint?: PaintColor | undefined;
  color: RGB;
  alpha: number;
  /** How far the shadow paints past (outer) or into (inset) this edge, px. */
  extent: number;
  inset: boolean;
  /** An ancestor's overflow clip removes an outer shadow at this edge. */
  clipped: boolean;
};

/** Legacy measured borders omit status; unsupported border paint records its reason. */
export type FrameBorder = { width: number; style: string } & (
  | {
      status?: "measured" | undefined;
      color: RGB;
      alpha: number;
      paint?: PaintColor | undefined;
    }
  | PaintUnavailable
);

export type FrameEdgeSample = {
  side: "top" | "right" | "bottom" | "left";
  insidePoint: { x: number; y: number };
  outsidePoint: { x: number; y: number };
} & (
  | { status: "offscreen" }
  | { status: "unavailable"; reason: string; occluder?: string | undefined }
  | {
      status: "measured";
      inside: PaintColor;
      surround: PaintColor;
      border: FrameBorder;
      shadows:
        | {
            status: "measured";
            layers: FrameShadow[];
            /** Composited visible shadow bands, in CSS paint order. */
            samples?:
              | Array<
                  PaintColor & {
                    inset: boolean;
                    distance: number;
                    backdrop: RGB;
                  }
                >
              | undefined;
          }
        | PaintUnavailable;
    }
);

/**
 * Optional per-element signals added in idiom 0.3. Artifacts captured by
 * earlier versions omit them, and the checks that need them report coverage
 * "unavailable" instead of guessing.
 */
export type ElementSignals = {
  explanation?:
    | {
        controlId?: string | undefined;
        inViewport?: boolean | undefined;
        nativeDisabled?: boolean | undefined;
        visibleText: string;
        descriptions: Array<{ selector: string; text: string }>;
      }
    | undefined;
  paint?: PaintSignals | undefined;
  frameEdges?: FrameEdgeSample[] | undefined;
  role: string;
  name: string;
  described: boolean;
  title?: string | undefined;
  href?: string | undefined;
  controls?: string | undefined;
  haspopup?: string | undefined;
  appearance: string;
  cursor: string;
  hasGraphic: boolean;
  /** Painted content excluding hidden graphics and clipped accessibility labels. */
  renderedContent?:
    | {
        text: boolean;
        directText: boolean;
        graphic: boolean;
        /** First painted DOM/pseudo text font; absent in older captures. */
        textEvidence?:
          | {
              status: "available";
              font: { fontSize: string; fontWeight: string } | null;
            }
          | { status: "unavailable"; reason: string }
          | undefined;
      }
    | undefined;
  lineCount: number;
  textRect?: Rect | undefined;
  inkCenterY?: number | undefined;
  /**
   * Visible-only label geometry: text nodes that are actually painted
   * (screen-reader labels excluded). A lone non-letter glyph centres on its
   * ink box. Absent in older captures.
   */
  labelInk?:
    | {
        text: string;
        lineCount: number;
        textRect?: Rect | undefined;
        inkCenterY?: number | undefined;
        glyph?: true | undefined;
      }
    | undefined;
  contentBox: Rect;
  transition: string;
  animation: string;
  motion?: MotionStyles | undefined;
  nodeId?: string | undefined;
  focused: boolean;
  repeatedItem: boolean;
  /** Browser-computed viewport intersection for rendered dialog controls. */
  viewportIntersection?: Rect | undefined;
  /**
   * Painted (non-element) chevron of a select-like control. Every select-like
   * in a current capture carries it; absent in older captures.
   */
  adornment?:
    | { status: "measured"; source: "background"; rect: Rect }
    | { status: "none" }
    | { status: "unmeasured"; reason: string }
    | undefined;
  /**
   * Icon-like elements only: whether an error/warning context surrounds the
   * icon (aria-invalid, role=alert, an error message target) and the icon's
   * naming hints. Absent in older captures.
   */
  alarm?: { context: boolean; iconHint?: string | undefined } | undefined;
  /**
   * Select-like elements only: the displayed value (a native select's
   * selected option, a combobox's text or input value). Absent in older
   * captures.
   */
  value?: string | undefined;
  /**
   * `file`, `date`, `color` and `range` inputs only: whether the browser's
   * default appearance is what paints (for `file`, the
   * `::file-selector-button`). Absent in older captures.
   */
  nativeControl?: NativeControlSignal | undefined;
  /**
   * Native checkbox, radio and option only: the live checked or selected
   * state, as the ARIA state it stands for. Absent in older captures.
   */
  nativeState?: NativeStateSignal | undefined;
  /**
   * A disabled primary action, which `paint.primaryAction` leaves out. Absent
   * otherwise, and in older captures.
   */
  disabledPrimary?: true | undefined;
};

export type NativeStateSignal = {
  name: "aria-checked" | "aria-selected";
  value: "true" | "false" | "mixed";
};

export type NativeControlSignal = {
  type: "file" | "date" | "color" | "range";
  defaultStyled: boolean;
};

export type ProbeEffect =
  | "dom"
  | "focus"
  | "navigation"
  | "dialog"
  | "network"
  | "popup"
  | "clipboard"
  | "aria"
  | "filechooser"
  | "picker"
  | "print"
  | "download";

export type ProbeAttemptTimings = {
  clickMs: number;
  effectWindowMs: number;
  restoreCheckMs: number;
  escapeMs: number;
  replayMs: number;
};

/** A click that marked an ancestor of the clicked element as selected. */
export type SelectsAncestor = {
  /** Selector of the ancestor that became selected. */
  ancestor: string;
  ancestorName: string;
  /**
   * What marked it: `aria-selected`, `aria-current`, `class:<token>`,
   * `data-<name>` or `data-state:<value>`.
   */
  marker: string;
  /** Why the clicked element reads as clickable. */
  affordance: "button" | "link" | "pointer";
};

/**
 * A link or look-alike control inside a selectable container, clicked once
 * by the probe's selection pass with link navigation suppressed.
 */
export type SelectionTrial = {
  selector: string;
  name: string;
  affordance: "button" | "link" | "pointer";
  status: "completed" | "skipped" | "timed-out";
  skipped?: string | undefined;
  effects: ProbeEffect[];
  selectsAncestor?: SelectsAncestor | undefined;
  elapsedMs?: number | undefined;
};

/** A menu row's colours at rest and under the pointer. */
export type MenuRowSample = {
  selector: string;
  disabled: boolean;
  rest: { backgroundColor: string; color: string };
  hovered: { backgroundColor: string; color: string };
};

/**
 * What a probe click that opened a menu or listbox found: where the trigger
 * sat, which group held it, and the rows the menu listed.
 */
export type ProbeMenu = {
  /** The trigger's box in document coordinates, measured before the click. */
  trigger: Rect;
  /** Probe path of the trigger's toolbar, menubar, group or row (or parent). */
  group: string;
  /** Selector of the opened menu. */
  root: string;
  /**
   * Visible rows, in order, at most 40. `href` is the absolute http(s) URL
   * of the link a row is or holds; absent in older artifacts.
   */
  items: Array<{
    name: string;
    disabled: boolean;
    selector: string;
    href?: string | undefined;
  }>;
  /**
   * Hover samples for up to three disabled rows and the first enabled row,
   * taken only when the menu has a disabled row. Partial when the attempt
   * ran short of time.
   */
  hover?: MenuRowSample[] | undefined;
};

export type ProbeResult = {
  /** Paired document-coordinate geometry, captured while the disclosure is open. */
  openedDisclosure?:
    | {
        root: string;
        kind: "details" | "popup" | "expanded";
        trigger: Rect;
        panel: Rect;
      }
    | undefined;
  timings?: ProbeAttemptTimings | undefined;
  /** This attempt left a persistent change that requires the next replay. */
  replayRequired?: boolean | undefined;
  elapsedMs?: number | undefined;
  /**
   * `not-reached`: the probe never attempted this control (maxControls,
   * state budget, or the nested-menu budget); `skipped` names why.
   */
  status?: "completed" | "timed-out" | "not-reached" | undefined;
  timeoutScope?: "control" | "state" | undefined;
  /**
   * The same control (by role, name, region and selector signature) was
   * probed at this earlier state of the flow; its result is reused here.
   */
  reusedFrom?: string | undefined;
  selector: string;
  name: string;
  effects: ProbeEffect[];
  signature?: string | undefined;
  /**
   * The full http(s) URL a navigating click arrived at; `signature` keeps
   * only its pathname. Absent in older artifacts.
   */
  destination?: string | undefined;
  persistent: boolean;
  /** One of three or more look-alike siblings: a per-row action. */
  repeated?: boolean | undefined;
  /** Nearest landmark or named region, as `role "name"` or `role`. */
  region?: string | undefined;
  /**
   * The click did something beyond moving focus (navigation, an opened
   * region, a non-focus DOM change…). Undefined in artifacts from older
   * probes.
   */
  primary?: boolean | undefined;
  /**
   * The click changed nothing; these requests ran during it but none was
   * started by it. Redacted `METHOD /path` (cross-origin `METHOD host/path`).
   */
  backgroundRequests?: string[] | undefined;
  skipped?: string | undefined;
  /**
   * The disclosure this click opened (or the mode a menu item switched it
   * into), observed in place for the revealed-state checks. Absent on reused
   * results: a revealed state is checked once, where it was opened.
   */
  revealed?: RevealedState | undefined;
  /**
   * The click selected an ancestor instead of anything matching the clicked
   * control. Absent in artifacts from older probes.
   */
  selectsAncestor?: SelectsAncestor | undefined;
  /** Present when the click opened a menu or listbox; absent in older artifacts. */
  menu?: ProbeMenu | undefined;
  /**
   * How the overlay this click opened closes: Escape, an outside click and
   * an iframe click. Absent on reused results and in older artifacts.
   */
  dismissal?: ProbeDismissal | undefined;
  /**
   * How a disclosure trigger looked right before the click and once the
   * opening was confirmed. Absent on reused results and in older artifacts.
   */
  indicator?:
    | { before: IndicatorSnapshot; after: IndicatorSnapshot }
    | undefined;
  /**
   * What a second click on the opener did to the panel it opened. Absent on
   * reused results and in older artifacts.
   */
  reclick?: ProbeReclick | undefined;
};

/** One indicator candidate on or beside a disclosure trigger. */
export type IndicatorGraphic = {
  where: "inside" | "before" | "after" | "sibling";
  /** Normalised geometry, composed transform and visibility; compared verbatim. */
  signature: string;
  visible: boolean;
};

/** The parts of a disclosure trigger that could show collapsed or expanded. */
export type IndicatorSnapshot = {
  /** aria-expanded, or "open"/"closed" for a details summary; null when absent. */
  expanded: string | null;
  /** A summary that paints its native disclosure marker. */
  marker: boolean;
  /** The trigger's visible text, whitespace-collapsed, at most 120 characters. */
  text: string;
  /** At most 12. */
  graphics: IndicatorGraphic[];
};

/** A second click on the control that opened a panel. */
export type ProbeReclick = {
  /** Probe path of the opener. */
  trigger: string;
  root: string;
  outcome:
    | "closed"
    | "stayed-open"
    | "not-tested"
    | "not-reached"
    | "inconclusive";
  reason?: string | undefined;
  /** A close-equivalent control within 24px of the opener's original box. */
  closeNearby?: { selector: string; name: string } | undefined;
};

export type DismissalMethod = "escape" | "outside" | "iframe";

export type DismissalTest = {
  method: DismissalMethod;
  outcome:
    | "closed"
    | "stayed-open"
    | "not-tested"
    | "not-reached"
    | "inconclusive";
  reason?: string | undefined;
  /** Viewport point clicked (outside / iframe). */
  point?: { x: number; y: number } | undefined;
  /** iframe test: the frame clicked into. */
  iframe?: { selector: string; name: string } | undefined;
  /** escape test, when it closed the panel: where focus went. */
  focus?:
    | {
        returned: boolean;
        /** `body`, or `tag#id "accessible name"`. */
        active: string;
        activeSelector?: string | undefined;
        /** Focus was not on the trigger or panel, so the probe focused the trigger first. */
        focusedTrigger?: boolean | undefined;
      }
    | undefined;
};

export type ProbeDismissal = {
  /** Probe path of the control that opened the panel. */
  trigger: string;
  /** Selector of the opened panel. */
  root: string;
  kind: "popup" | "expanded" | "dialog" | "popover";
  /** The panel's role, or its tag. */
  role?: string | undefined;
  status: "tested" | "partial" | "not-reached" | "not-applicable";
  reason?: string | undefined;
  /** Exempt from the outside and iframe clicks, and why. */
  explicit?: string | undefined;
  /** In run order: escape, outside, iframe. */
  tests: DismissalTest[];
};

export type RevealedState = {
  /** Probe name: "Attach", or "Attach › Link" for a mode-switch item. */
  name: string;
  kind: "details" | "popup" | "expanded" | "mode";
  /** Probe path of the clicked control. */
  trigger: string;
  /** Selector of the revealed root, when one was found. */
  root?: string | undefined;
  status: "observed" | "unavailable";
  reason?: string | undefined;
  /** A version 2 observation of the revealed page, without `probe`. */
  observations?: ObservationArtifactV2 | undefined;
};

export type MotionStyles = {
  transitionProperty: string;
  transitionDuration: string;
  transitionDelay: string;
  animationName: string;
  animationDuration: string;
  animationDelay: string;
  animationIterationCount: string;
  animationPlayState: string;
};

export type MotionSample = {
  rect: Rect;
  opacity: number;
  rendered: boolean;
  transform: string;
  state: string;
  transition: string;
  animation: string;
  motion?: MotionStyles | undefined;
};
export type MotionEffect = {
  kind: "transition" | "animation" | "web-animation";
  property: string;
  name: string;
  durationMs: number | null;
  timing: "finite" | "infinite" | "unsupported";
  delayMs: number;
  started: boolean;
  canceled: boolean;
};
export type MotionChange = {
  selector: string;
  name: string;
  role: string;
  tag: string;
  ownerSelector: string;
  ownerName: string;
  surface: boolean;
  tooltip: boolean;
  before: MotionSample | null;
  after: MotionSample | null;
  changed: Array<"presence" | "size" | "position" | "opacity" | "transform">;
  toggled: boolean;
  direction: "expand" | "collapse" | "change";
  animated: boolean | null;
  reason?: string | undefined;
  effects: MotionEffect[];
};
export type MotionAction = {
  elapsedMs?: number | undefined;
  timelineId?: string | undefined;
  source: "probe-hover" | "probe-click" | "web-step";
  selector: string;
  name: string;
  stepIndex?: number | undefined;
  status: "ran" | "partial" | "unavailable";
  reason?: string | undefined;
  changes: MotionChange[];
};
export type MotionArtifact = {
  version: 1;
  status: "ran" | "partial" | "unavailable";
  reason?: string | undefined;
  reducedMotion: boolean;
  actions: MotionAction[];
};

export type {
  ActionTimeline,
  ActionTimelineArtifact,
  FailureReplay,
  HeldReplay,
  PendingIndicatorKind,
  VisibleChange,
};

export type ExplanationRecord = {
  elapsedMs?: number | undefined;
  controlId?: string | undefined;
  selector: string;
  trigger: "hover" | "focus";
  source: "probe" | "capture";
  status: "observed" | "absent" | "unavailable";
  reason?: string | undefined;
  tooltips: Array<{ selector: string; text: string }>;
};
export type ExplanationArtifact = {
  version: 1;
  status: "ran" | "partial";
  reason?: string | undefined;
  records: ExplanationRecord[];
};

/** Menus a read-only probe pass opened on a declared collection's first item. */
export type ProbeCollection = {
  elapsedMs?: number | undefined;
  selector: string;
  /** Selector of the probed item. */
  item?: string | undefined;
  menus: Array<{
    trigger: "button" | "contextmenu";
    name: string;
    /** Visible menu item names; never clicked. */
    items: string[];
  }>;
  reason?: string | undefined;
};

/**
 * How strictly the probe guards the page. `app` is a configured flow's own
 * app; `third-party` is an arbitrary URL in quick review, where only
 * safe-method requests leave the browser and every escape is blocked.
 */
export type ProbeSafetyPolicy = "app" | "third-party";

/** What a third-party probe sent, blocked and skipped. Counts only. */
export type ProbeSafetyLedger = {
  policy: "third-party";
  /** Origins top-level navigation may stay on. */
  origins: string[];
  /** Routed requests by upper-case HTTP method. */
  requests: {
    sent: Record<string, number>;
    blocked: Record<string, number>;
  };
  blocked: {
    crossOriginNavigation: number;
    formSubmission: number;
    download: number;
    popup: number;
    windowOpen: number;
    beforeunload: number;
    permission: number;
  };
  skipped: { destructive: number };
};

/** What pressing the configured command palette shortcut opened. */
export type ProbePalette = {
  /** The shortcut as configured, in Playwright key syntax (`Meta+K`). */
  shortcut: string;
  status: "opened" | "nothing-opened" | "not-reached" | "failed";
  reason?: string | undefined;
  /** Selector of the palette that opened. */
  root?: string | undefined;
  /** Visible entries, at most 60; `href` when the entry is or holds a link. */
  entries: Array<{ name: string; selector: string; href?: string | undefined }>;
  /** Escape closed the palette again. */
  closed?: boolean | undefined;
};

export type ProbeArtifact = {
  /** Present only when `checks.probe.commandPalette` names a shortcut. */
  palette?: ProbePalette | undefined;
  stateReachTimeout?:
    | import("../capture/types.js").TimeoutDiagnostic
    | undefined;
  /** Present only for third-party (quick review) probes. */
  safety?: ProbeSafetyLedger | undefined;
  /**
   * The factor the probe's per-control waits were scaled by, measured from
   * how slowly the page ran (at most 4); absent = 1.
   */
  slowdown?: number | undefined;
  /**
   * Requests the probe's clicks saw: how many were attributed (to the click
   * or to the background) by their CDP initiator chain, and how many by the
   * in-page timing-window fallback (initiator missing or truncated, no CDP
   * session, or instrumentation installed after the page's scripts).
   */
  attribution?: { byInitiator: number; byWindow: number } | undefined;
  /** Read-only enumeration used to allocate this flow before any clicks. */
  candidates?: import("../capture/probe.js").ProbeCandidate[] | undefined;
  /** Control identity → rendered fingerprint, the build gate's reference. */
  fingerprints?: Record<string, string> | undefined;
  /**
   * The build gate limited the probe to controls in or next to the changed
   * surface; `matched: 0` means the page showed none and the probe ran
   * unscoped.
   */
  surfaceScope?:
    | { label: string; matched: number; outside: number }
    | undefined;
  selector?: string | undefined;
  step?: string | undefined;
  explanations?: ExplanationArtifact | undefined;
  status: "ran" | "partial" | "timed-out";
  reason?: string | undefined;
  results: ProbeResult[];
  motion?: MotionArtifact | undefined;
  collections?: ProbeCollection[] | undefined;
  failureReplay?:
    | {
        mode: "status" | "network";
        status: number;
        feedbackWithinMs: number;
        queued: number;
        ran: number;
        /** Web-step failure replays copied from the state that ran them. */
        reused?: number | undefined;
        completed: string[];
        notes: string[];
      }
    | undefined;
  /**
   * The selection pass over links and look-alike controls inside selectable
   * containers. Absent when the pass did not run.
   */
  selectionTrials?:
    | {
        status: "ran" | "partial";
        reason?: string | undefined;
        limit: number;
        candidates: number;
        trials: SelectionTrial[];
      }
    | undefined;
  /**
   * The dismissal pass over opened overlays: panels tested, panels or tests
   * not reached, and the per-state limit. Absent when the pass was off.
   */
  dismissal?: { tested: number; notReached: number; limit: number } | undefined;
  /**
   * The re-click pass over opened panels. Absent when the pass was off and in
   * older artifacts.
   */
  reclick?: { tested: number; notReached: number; limit: number } | undefined;
  /**
   * Disclosure triggers whose indicator was read collapsed and expanded.
   * Absent when the pass was off and in older artifacts.
   */
  indicators?: { recorded: number } | undefined;
  /** The held (slow-network) replay of actions that sent requests. */
  heldReplay?:
    | {
        delayMs: number;
        queued: number;
        ran: number;
        /** Web-step held replays copied from the state that ran them. */
        reused?: number | undefined;
        notes: string[];
      }
    | undefined;
};

export type ComponentObservation = {
  name: string;
  selector: string;
  width?: number | undefined;
  height?: number | undefined;
  tolerance: {
    ratio: number;
    px: number;
    mode?: "tighter" | "looser" | undefined;
  };
  rects: Array<Rect & { selector: string }>;
  /**
   * Inferred from a size stated in DESIGN.md rather than declared in
   * checks.components; the selector was resolved at capture from class or
   * aria-label words. A one-axis spec ("24px high") judges only `axis`.
   */
  inferred?:
    | {
        source: string;
        words: string[];
        axis?: "width" | "height" | undefined;
        /**
         * The full word run matched nothing, so a textless element matched
         * the modifier words alone (`override` for "override dot").
         */
        matchedBy?: "modifier" | undefined;
      }
    | undefined;
  /** No class or aria-label words matched; recorded so coverage can say so. */
  unresolved?: true | undefined;
};

/** Frozen declarations and raw border boxes, measured before interaction probing. */
export type SpacingTargetObservation = {
  target: SpacingTarget;
  pairs: Array<{
    first: Rect & { selector: string };
    second: Rect & { selector: string };
    container?: string | undefined;
  }>;
  status: "measured" | "unmeasurable";
  reasons: string[];
};

export type InvariantObservation = EffectiveInvariant & {
  selectors: Array<{
    selector: string;
    matches: Array<{ selector: string; rect: Rect }>;
  }>;
  /**
   * Group declarations only: raw membership values per matched list (every
   * DOM match, hidden or not), judged offline by the group-invariants check.
   * `owner` is null when a declared owner selector did not match exactly one
   * element; without `owner` in the declaration the list is its own owner.
   */
  groups?:
    | Array<{
        list: string;
        owner: { selector: string; value: string | null } | null;
        items: Array<{ selector: string; label: string; value: string | null }>;
      }>
    | undefined;
};

/**
 * One member of a selection group: the element that carries the selected
 * state (`control`) and the element a reader sees (`selector`), which differ
 * for a visually hidden native radio or checkbox styled through its label.
 */
export type SelectionMember = {
  selector: string;
  control: string;
  selected: boolean;
  source: "aria-selected" | "aria-checked" | "aria-pressed" | "checked";
  /** A rendered native radio/checkbox with appearance ≠ none: the UA paints the state. */
  nativeIndicator: boolean;
  decoration: Record<string, string>;
  paintedDecoration?: Record<string, string> | undefined;
  decorationOwners?: string[] | undefined;
};

export type SelectionGroupObservation = {
  container: string;
  /** Container role, or "" when the group is inferred from siblings. */
  role: string;
  memberRole: string;
  single: boolean;
  members: SelectionMember[];
};

export type DialogObservation = {
  selector: string;
  modal: boolean;
  /** Selectors of rendered aria-labelledby targets. */
  labelledBy: string[];
  /** Selectors of rendered submit buttons whose form is inside the dialog. */
  submit: string[];
};

export type OverlapKind = "interactive" | "text";

/** Two interactive or text elements whose visible boxes intersect. */
/** A control that opens something: a details summary, a popup or an expander. */
export type DisclosureObservation = {
  selector: string;
  /** The probe's `html > tag:nth-of-type(n) > …` path for the same element. */
  path: string;
  /** `#id` as the probe spells it, when the element has an id. */
  id?: string | undefined;
  name: string;
  kind: "details" | "popup" | "expanded";
  open: boolean;
};

export type InteractiveSurfaceKind =
  | "menu"
  | "popover"
  | "disclosure"
  | "toolbar"
  | "editable"
  | "selectable"
  | "multiselect";

/**
 * A toolbar, popover, menu, editor or selectable element on a captured
 * surface, and whether this state shows it open, expanded, selected,
 * focused or shown. Coverage lists the ones no state ever shows active.
 */
export type InteractiveSurfaceObservation = {
  kind: InteractiveSurfaceKind;
  /** A stable selector for the surface (or the trigger that opens it). */
  selector: string;
  /** The probe's `html > tag:nth-of-type(n) > …` path for the same element. */
  path: string;
  /** Accessible name, whitespace-collapsed, at most 120 characters. */
  name: string;
  /** Explicit role or the tag-implied one. */
  role: string;
  /** Open, expanded, selected, focused or shown in this state. */
  active: boolean;
  /** Selector of what activating it reveals, when known. */
  target?: string | undefined;
  /** Interactive and text elements inside the target (0 when unknown). */
  reveals: number;
  /** Multiselect only: up to two unselected member selectors. */
  members?: string[] | undefined;
};

/** An interactive control carrying exactly one visible icon. */
export type IconControlObservation = {
  selector: string;
  /** The probe's `html > tag:nth-of-type(n) > …` path for the same element. */
  path: string;
  /** `#id` as the probe spells it, when the element has an id. */
  id?: string | undefined;
  name: string;
  role: string;
  /** `svg:<hash>` or `font:<family>|<glyph>`. */
  fingerprint: string;
  placement: "only" | "leading" | "trailing";
  /** aria-expanded, aria-haspopup (not false) or a details summary. */
  disclosure: boolean;
};

/**
 * An open overlay (menu, listbox, popover, non-modal dialog, positioned
 * disclosure content) whose box covers a field outside it or its own
 * trigger beyond the anchor edge.
 */
export type PopoverCoverObservation = {
  overlay: string;
  target: string;
  targetRole: "field" | "trigger";
  /** Covered intersection (viewport-clipped when on screen). */
  rect: Rect;
  /** Hit-test points inside the viewport. */
  samples: number;
  /** Points whose top element is inside the overlay. */
  hits: number;
  partial: string[];
};

export type OverlapObservation = {
  /** One card-owned classification shared by both overlap rules. */
  cardAction?:
    | { card: string; group: string; status: "intentional" | "ambiguous" }
    | undefined;
  /** Observed selectors, a < b lexically. */
  a: string;
  b: string;
  kinds: [OverlapKind, OverlapKind];
  /** Intersection after ancestor clipping; viewport bounds the hit-test grid. */
  rect: Rect;
  /** Selectors cut by ancestor clipping or a viewport edge (partly visible). */
  partial: string[];
  /** Grid points sampled inside the viewport. */
  samples: number;
  /** Sampled points where elementsFromPoint returned both elements. */
  hits: number;
};

export type ClippedTextObservation = {
  selector: string;
  /** Nearest clipping ancestor (may equal selector). */
  owner: string;
  axis: "x" | "y" | "both";
  /** Pixels beyond the clip box on each axis. */
  overflow: { x: number; y: number };
  lines: number;
  visibleLines: number;
  cut: "mid-word" | "word-boundary" | "sliced-line" | "hidden-lines";
  /** The visible tail, at most 80 characters. */
  visibleText: string;
  /** At most 160 characters. */
  text: string;
};

export type FieldGroupMember = {
  /** Caption text-node fragments; rect remains the original layout rectangle. */
  textRect?: Rect | undefined;
  selector: string;
  role: "label" | "control" | "helper";
  rect: Rect;
};

/** A label, its control and the helper/status elements after it. */
export type FieldGroupObservation = {
  /** Nearest common ancestor of label and control. */
  container: string;
  /** Nearest scrolling or dialog region, so groups are compared within one. */
  region: string;
  members: FieldGroupMember[];
};

export type SelectorMarkPurpose =
  | "history"
  | "unsaved"
  | "disguised-ignore"
  | "mirrored"
  | "primary-action"
  | "luminance-ignore"
  | "frame"
  | `scale-${ScaleRole}`
  | "primary-region"
  | "alarm-ignore"
  | "naming"
  | "cta"
  | "adjacent-region"
  | "sibling-region"
  /** A decided brief's assertion selector; keeps hidden matches. */
  | "brief"
  /** A box the flow or project declares intentionally empty (empty-frame). */
  | "empty-ok"
  /** Content a state declares hidden on purpose (hidden-at-rest). */
  | "hidden-ok"
  /** An element a state declares moved or resized on purpose (state-jump). */
  | "jump-ok"
  /** Text negative-spacing judges even when it is page content. */
  | "spacing-include"
  /** Text negative-spacing never judges (wins over include and scope). */
  | "spacing-ignore"
  /** A surface whose controls keep a stricter control-gap minimum (a learned law). */
  | "gap-scope"
  /** A surface whose labels keep a text-centering tolerance (a learned law). */
  | "centering-scope"
  /** A toolbar toolbar-layout measures (configured selectors and learned laws' surfaces). */
  | "toolbar-scope"
  /** A component's items a component-content law classifies (a learned law). */
  | "content-scope";

/** A learned content law: the kinds a component's items show at rest. */
export type ComponentContentScope = {
  name: string;
  selector: string;
  allow: ContentKind[];
  hoverOnly?: ContentKind[] | undefined;
  /** The ruling the law cites, for example `ruling 3`. */
  source?: string | undefined;
};

/** A learned toolbar law: one row, or controls centred within a tolerance. */
export type ToolbarLayoutScope = {
  name: string;
  selector: string;
  law: "one-row" | "centred";
  tolerance?: number | undefined;
};

/** A configured selector resolved at capture time to observed selectors. */
export type SelectorMark = {
  purpose: SelectorMarkPurpose;
  selector: string;
  matches: string[];
  /** The selector failed to parse at capture; matches is then empty. */
  invalid?: true | undefined;
};

/** A list, table, feed or configured region rendered with no items. */
export type EmptyRegionObservation = {
  selector: string;
  source: "configured" | "list" | "table" | "feed";
  /** The configured region selector this match came from. */
  configured?: string | undefined;
  rect: Rect;
  /** "region" for configured regions; "adjacent" when siblings were searched too. */
  scope: "region" | "adjacent";
  /** Selectors of rendered, enabled CTAs in scope (at most 5). */
  cta: string[];
  /** Explanatory text in scope, normalized, at most 160 chars ("" when none). */
  text: string;
};

/** A repeated-content container and how many rendered items it held. */
export type RepeatedContainerObservation = {
  selector: string;
  kind: "list" | "table" | "grid" | "feed" | "editor" | "configured";
  /** aria-label, aria-labelledby, caption, or nearest heading or legend, at most 80 chars ("" when none). */
  name: string;
  items: number;
  /**
   * The container's rect and one structural signature per item (at most 50),
   * for list/table/grid/feed/configured-region containers of 3+ items. Absent
   * in older captures, for editors and for selector-only configured collections.
   */
  rect?: Rect | undefined;
  itemSignatures?: RepeatedItemSignature[] | undefined;
};

/** One item of a repeated container: its rect, rendered descendant count (capped at 500) and distinct descendant tag names (sorted, at most 32). */
export type RepeatedItemSignature = {
  rect: Rect;
  descendants: number;
  types: string[];
};

/** Text at rest (after motion) that is invisible: opacity under 0.1 or visibility hidden. */
export type HiddenAtRestRecord = {
  selector: string;
  /** The outermost element whose opacity or visibility hides it. */
  root: string;
  cause: "opacity" | "visibility";
  /** Effective opacity (own times ancestors'). */
  opacity: number;
  rect: Rect;
  text: string;
};

/** Share of in-viewport text blocks that are invisible after the state settles. */
export type HiddenAtRestScan = {
  status: "ran" | "partial";
  reason?: string | undefined;
  /** Text blocks in the viewport (exempt ones excluded). */
  total: number;
  hidden: number;
  /** Text ink area in the viewport, px². */
  area: number;
  hiddenArea: number;
  /** Hidden blocks still animating or transitioning; excluded from both counts. */
  inFlight: number;
  records: HiddenAtRestRecord[];
};

/** Body text too close to the viewport's left or right edge. */
export type EdgeTextObservation = {
  selector: string;
  side: "left" | "right";
  distance: number;
  threshold: number;
  rect: Rect;
  text: string;
};

/** Text closer than the padding minimum to its bordered or filled container. */
export type CrampedPaddingObservation = {
  container: string;
  selector: string;
  side: "top" | "right" | "bottom" | "left";
  distance: number;
  rect: Rect;
  text: string;
};

/** What a part of an inline control is: a run of text, an icon, or a nested control. */
export type ControlGapPartKind = "text" | "icon" | "control";

/** Two side-by-side parts inside one inline control whose ink sits closer than the ceiling. */
export type ControlGapObservation = {
  /** The chip, pill, toolbar item or button holding both parts. */
  control: string;
  first: string;
  second: string;
  firstKind: ControlGapPartKind;
  secondKind: ControlGapPartKind;
  /** Horizontal ink gap, CSS px, rounded to 0.5px (0 when they touch or overlap by up to 1px). */
  gap: number;
  /** The control's border box. */
  rect: Rect;
  text: string;
  /** Configured `controlGap.scopes` selectors whose matches contain the control; absent when none do. */
  scopes?: string[] | undefined;
};

/** One of a toolbar's direct items: its row and vertical centre. */
export type ToolbarItemObservation = {
  selector: string;
  /** Row index, 0 the topmost. */
  row: number;
  /** Vertical centre of the border box, CSS px, rounded to 0.5px. */
  centre: number;
  top: number;
  height: number;
  text: string;
};

/** One of a toolbar's controls: the chrome toolbar-layout compares across siblings. */
export type ToolbarControlObservation = {
  selector: string;
  /** "none", or "<max width>px <style>" for the widest visible side. */
  border: string;
  /** Top-left radius, CSS px; absent when the control paints no box. */
  radius?: number | undefined;
  /** Border-box height, CSS px; absent when the control sits inside an item. */
  height?: number | undefined;
  text: string;
};

/** A rendered toolbar: its rows, its items' centres and its controls' chrome. */
export type ToolbarLayoutObservation = {
  toolbar: string;
  rect: Rect;
  /** Vertical toolbars record controls only (no rows, no centring, no heights). */
  vertical: boolean;
  /** The toolbar's border-box height. */
  height: number;
  /** The height it would have with only row 0's items. */
  singleRowHeight: number;
  rows: number;
  items: ToolbarItemObservation[];
  controls: ToolbarControlObservation[];
  /** `toolbar-scope` mark selectors whose matches include the toolbar itself. */
  scopes?: string[] | undefined;
  /**
   * Horizontal toolbars: items, margins and gaps over the content-box width
   * (0.93 = the row is 93% full). Absent in older captures.
   */
  fill?: number | undefined;
};

/** One visible-at-rest descendant of a component item, with its content kind. */
export type ComponentContentPart = {
  selector: string;
  tag: string;
  kind: ContentKind;
  rect: Rect;
};

/** A component item a content law covers: the kinds it shows at rest. */
export type ComponentContentObservation = {
  /** The `content-scope` mark selector the item matched. */
  scope: string;
  item: string;
  rect: Rect;
  /** False when the item matched `:hover` or `:focus-within` when observed. */
  atRest: boolean;
  /** Distinct kinds shown at rest, sorted. */
  kinds: ContentKind[];
  /** Example parts: one per kind first, then the other non-text parts (≤ 12). */
  parts: ComponentContentPart[];
};

/** A negative letter-spacing or word-spacing on painted text, at the element that sets it. */
export type NegativeSpacingObservation = {
  selector: string;
  property: "letter-spacing" | "word-spacing";
  /** Computed value, CSS px (negative). */
  value: number;
  /** The value over the element's font size. */
  em: number;
  text: string;
  rect: Rect;
};

/** A heading no further from the block above than from the content below. */
export type HeadingRhythmObservation = {
  selector: string;
  level: number;
  text: string;
  gapAbove: number;
  gapBelow: number;
  above: string;
  below: string;
};

export type TypeLegibilityReason =
  | "small-body"
  | "small-ui"
  | "tight-leading"
  | "justified"
  | "all-caps"
  | "letter-spacing";

/** One legibility problem on one text block. */
export type TypeLegibilityObservation = {
  selector: string;
  reason: TypeLegibilityReason;
  /**
   * px for small-body and small-ui, the line-height ratio for tight-leading,
   * em for letter-spacing, the run's characters for all-caps, 0 for justified.
   */
  value: number;
  text: string;
  rect: Rect;
};

/** A mostly numeric table or list column that is left-aligned or proportional. */
export type NumericColumnObservation = {
  container: string;
  kind: "table" | "list";
  /** 0-based column index. */
  column: number;
  header: string;
  /** Non-empty cells in the column. */
  cells: number;
  numeric: number;
  problems: Array<"left-aligned" | "proportional-figures">;
  example: string;
};

/** Cards in one visual row of a repeated collection whose bottoms differ. */
export type RaggedRowObservation = {
  collection: string;
  /** 0-based row index within the collection. */
  row: number;
  items: number;
  spread: number;
  heights: number[];
  tallest: string;
  shortest: string;
};

/** The kind of control row-align compares across sibling rows. */
export type RowControlKind =
  | "text"
  | "select"
  | "switch"
  | "checkbox"
  | "button"
  | "swatch";

/** One row of a row-align group. */
export type RowAlignRow = {
  selector: string;
  /** 0-based index among the group's rows, top to bottom. */
  index: number;
  height: number;
  /** Visual lines the row's controls occupy (1 = all on one line). */
  lines: number;
};

/** The j-th control of one kind, across the rows that hold one. */
export type RowAlignSlot = {
  kind: RowControlKind;
  /** 0-based: the j-th control of this kind in each row. */
  ordinal: number;
  /** Start edge (left in ltr, right in rtl) relative to the row's content-box start, CSS px. */
  starts: Array<{ row: number; control: string; start: number }>;
};

/** Repeated sibling rows (same parent, same tag) holding the same kinds of control. */
export type RowAlignObservation = {
  parent: string;
  /** Rows in the group (after exemptions). */
  rows: RowAlignRow[];
  /** Only slots held by at least 3 rows whose starts spread by more than 0.5px. */
  slots: RowAlignSlot[];
};

/** A switch, checkbox or radio and the size of the part it draws. */
export type OversizedControlObservation = {
  selector: string;
  kind: "switch" | "checkbox" | "radio";
  /** The drawn part's size, CSS px. */
  width: number;
  height: number;
  /** What was measured: the control's own box, a drawn descendant or sibling, a pseudo-element, its content box, or the glyph a native checkbox or radio draws inside a larger box. */
  measured: "self" | "part" | "pseudo" | "content" | "glyph";
  /** The control's border box height (the hit area), CSS px. */
  boxHeight: number;
  /** Nearest ancestor holding at least 3 controls of this kind; absent when none. */
  container?: string | undefined;
  /** Median drawn height of the other same-kind controls in `container`. */
  siblingMedian?: number | undefined;
};

/** The kind of interactive control a sibling-affordance action is. */
export type SiblingActionKind = "link" | "button" | "field" | "toggle";

/** One eligible sibling of a sibling-affordance group. */
export type SiblingAffordanceSibling = {
  selector: string;
  /** 0-based index among the group's eligible siblings, in document order. */
  index: number;
  /** The sibling's own heading text (or short own text); empty when none. */
  label: string;
  /** Its controls' names with the label stripped, in document order. */
  actions: Array<{ name: string; kind: SiblingActionKind }>;
};

/** Repeated sibling sections or rows and the named controls each holds. */
export type SiblingAffordanceObservation = {
  parent: string;
  siblings: SiblingAffordanceSibling[];
};

/** Text partly covered by an opaque element painted above it. */
export type TextOcclusionObservation = {
  text: string;
  cover: string;
  /** Covered sample points over sampled points, 0–1. */
  ratio: number;
  samples: number;
  covered: number;
  rect: Rect;
};

/** A bordered or filled box with nothing visible inside it. */
export type EmptyFrameObservation = {
  selector: string;
  rect: Rect;
  paint: "border" | "background" | "both";
  /** Sides whose border draws; empty when only the background paints. */
  borderSides: Array<"top" | "right" | "bottom" | "left">;
  /** Element children present in the DOM but not painted at this viewport. */
  hiddenChildren: number;
};

/**
 * A framed tile, card or option whose only content is one media element much
 * smaller than the frame, pinned off-centre so a large strip sits empty.
 */
export type UnderfilledFrameObservation = {
  selector: string;
  rect: Rect;
  media: string;
  mediaRect: Rect;
  /** 1 − media area over the frame's inner area, 0–1 (3dp). */
  emptyShare: number;
  /** The side of the media the widest empty strip sits on. */
  side: "left" | "right" | "top" | "bottom";
  /** The parent's selector when two or more sibling records share it. */
  group?: string | undefined;
};

/** One identical decoration carried by most items of a collection. */
export type RowOrnamentObservation = {
  collection: string;
  collectionKind:
    | "list"
    | "table"
    | "grid"
    | "feed"
    | "tablist"
    | "menu"
    | "rail";
  /** Painted items in the collection. */
  items: number;
  /** Items carrying the decoration. */
  count: number;
  kind: "icon" | "chip" | "mark";
  /** Chip text ("" for icons and marks). */
  text: string;
  /** The first instance. */
  example: string;
  /** Chip text, icon name or hint, or "dot". */
  name: string;
  width: number;
  height: number;
};

/** A small glyph drawn over another icon inside one small control. */
export type GlyphOverlapObservation = {
  control: string;
  glyph: string;
  icon: string;
  controlRect: Rect;
  glyphRect: Rect;
  iconRect: Rect;
  overlap: { width: number; height: number };
  /** Intersection area over the smaller box's area, 0–1. */
  ratio: number;
};

/** A scroller showing the browser's own space-taking scrollbar in a styled box. */
export type NativeScrollbarObservation = {
  selector: string;
  kind: "scroller" | "textarea";
  axes: Array<"vertical" | "horizontal">;
  /** Track thickness in CSS px, the largest over the axes. */
  gutter: number;
  rect: Rect;
  /** The rounded or filled box the scroller sits in (possibly itself). */
  box: string;
  boxReason: "radius" | "background";
  /** The box's largest corner radius in CSS px (0 for a filled square box). */
  radius: number;
  /** A textarea the capture filled to overflow, measured, and restored. */
  filled: boolean;
};

/** A link painted in the browser's default link colour. */
export type BrowserDefaultLinkObservation = {
  selector: string;
  color: string;
  text: string;
};

/** A fieldset legend drawn notched into its fieldset's top border. */
export type BrowserDefaultLegendObservation = {
  selector: string;
  fieldset: string;
  text: string;
};

/** Which chrome-like design tokens a captured state's applied rules use. */
export type ChromeTokenUseObservation = {
  /** Token names from the tokens file that suggest browser chrome. */
  candidates: string[];
  /** The candidates some applied rule or inline style references. */
  used: string[];
  /** False when unreadable stylesheets mean use cannot be ruled out. */
  complete: boolean;
};

export type EmptyRegionsObservation = {
  /** Each configured region selector and how many rendered matches it had. */
  configured: Array<{ selector: string; matched: number }>;
  auto: boolean;
  /** Only regions with no items. */
  regions: EmptyRegionObservation[];
};

/** A solid band measured from one edge of a frame in the screenshot. */
export type MediaBand = {
  /** Fraction of the frame's height (top/bottom) or width (left/right). */
  depth: number;
  color: RGB;
};

export type MediaBands = {
  status: "measured";
  top: MediaBand | null;
  bottom: MediaBand | null;
  left: MediaBand | null;
  right: MediaBand | null;
  /** The whole frame is one solid colour. */
  blank: boolean;
};

/** The visible box of an image, iframe, video or canvas in a repeated card. */
export type MediaFrameObservation = {
  selector: string;
  kind: "img" | "iframe" | "video" | "canvas";
  frame: Rect;
  /** Selector of the repeated items' container (the gallery). */
  group: string;
  /**
   * Opaque colours behind the content: the media's own background, then the
   * nearest opaque ancestor background. Only bands of these colours count, so
   * an image whose own content has margins is not mistaken for a gap.
   */
  backdrop: RGB[];
  loaded: boolean;
  /** Sampled from the screenshot; absent when no screenshot was taken. */
  bands?: MediaBands | { status: "unavailable"; reason: string } | undefined;
};

export type CollectionItemObservation = {
  selector: string;
  rect: Rect;
  /** The item is or contains a link/button, is focusable, or has cursor: pointer. */
  open: boolean;
  /** Names of every descendant control, hidden ones included (at most 30). */
  controls: string[];
  menuTriggers: Array<{ selector: string; name: string }>;
};

export type CollectionObservation = {
  selector: string;
  matched: number;
  /** The selector failed to parse at capture. */
  invalid?: true | undefined;
  /** The first five rendered items. */
  items: CollectionItemObservation[];
};

export type ProgressAffordanceKind =
  | "progressbar"
  | "busy"
  | "spinner"
  | "status-text"
  | "control-text"
  | "progress-text";

/** One web step marked longRunning and what appeared after its action began. */
export type ProgressStep = {
  /** One-based, as in web-step diagnostics. */
  stepIndex: number;
  action: "click" | "fill" | "press" | "select";
  selector: string;
  status: "ran" | "unavailable";
  reason?: string | undefined;
  /** ms after the action began when an affordance first appeared; null if none. */
  firstMs: number | null;
  affordance?:
    | {
        kind: ProgressAffordanceKind;
        selector: string;
        text?: string | undefined;
      }
    | undefined;
  /** How long the watcher ran (at least withinMs unless unavailable). */
  observedMs: number;
  /** When the step's network/DOM activity went quiet, ms after action start. */
  settledMs?: number | undefined;
};

export type ProgressArtifact = {
  version: 1;
  withinMs: number;
  steps: ProgressStep[];
};

/** Where a measured property's winning declaration was authored. */
export type StyleSource = {
  /** Stylesheet path, `<style>[n]`, `adopted[n]`, or `inline`. */
  sheet: string;
  selector: string;
  /** Custom properties the declaration references. */
  tokens?: string[] | undefined;
  /** Referenced custom properties with no value on the element. */
  unresolved?: string[] | undefined;
  /** The winning declaration is `auto` (a centring margin); absent in older captures. */
  auto?: true | undefined;
};

export type ObservedElementV2 = ObservedElement & {
  /** Keyed by camelCase property; absent in older captures. */
  styleSources?: Record<string, StyleSource> | undefined;
  signals?: ElementSignals | undefined;
  structuralPath: string;
  legacyRenderedPath?: string | undefined;
  directText: string;
  /** Direct-node runs with precise inline boundaries and balanced quotation context. */
  copyTextSegments?: Array<{ text: string; quoted: boolean }> | undefined;
  attributes: Record<string, string>;
  temporal: boolean;
  stableIslandPath: string;
  relativeRect: Rect;
  styles: ExpandedObservedStyles;
  /** The `design.appComponents` entries this element is marked as. */
  components?: AppComponentMark[] | undefined;
  /** What a visible control or group shows; absent for anything else. */
  control?: ObservedControlFacts | undefined;
};

/** The facts `design-drift` compares between a board's control and the app's. */
export type ObservedControlFacts = {
  /** Accessible name; empty when it has none. */
  name: string;
  tooltip?: string | undefined;
  /** The one graphic's name, whether or not the control also shows text. */
  icon?: string | undefined;
  iconSize?: { width: number; height: number } | undefined;
  /** Graphics drawn; absent for groups and native fields. */
  graphics?: number | undefined;
};

export type AppComponentMark = {
  name: string;
  variant?: string | undefined;
  size?: string | undefined;
};

/** An `<img>` as the page holds it after a short decode wait. */
export type ImageObservation = {
  selector: string;
  src: string;
  currentSrc: string;
  complete: boolean;
  naturalWidth: number;
  naturalHeight: number;
  visible: boolean;
};

/** An image request that failed outright or answered 400 or above. */
export type FailedImageRequest = { url: string; reason: string };
/** A subresource request that failed outright or answered 400 or above. */
export type FailedRequest = FailedImageRequest;

/** Declared web fonts, the families visible text uses, and failed font requests. */
export type FontObservation = {
  status: "ran" | "unavailable";
  reason?: string | undefined;
  faces: Array<{
    family: string;
    status: "unloaded" | "loading" | "loaded" | "error";
    weight: string;
    style: string;
    urls: string[];
  }>;
  used: Array<{ family: string; selectors: string[]; fallback: boolean }>;
  failedRequests: FailedRequest[];
};

export type LinkCheckResult =
  | { status: "ok"; code: number }
  | { status: "broken"; code: number | null; reason: string }
  | { status: "unchecked"; reason: string };

export type LinkObservation = {
  selector: string;
  text: string;
  /** Absolute URL, fragment stripped. */
  href: string;
  sameOrigin: boolean;
  result?: LinkCheckResult | undefined;
};

export type FocusVisibleObservation = {
  elapsedMs?: number | undefined;
  selector: string;
  name: string;
  rect: Rect;
  /** `node.property` keys that changed on focus; [] means focus is invisible. */
  changed: string[];
  /** The visible stand-in when the focused element itself is visually hidden. */
  proxy?: string | undefined;
};

/** A Tab cycle smaller than the page that neither Escape nor a close control leaves. */
export type KeyboardTrapObservation = {
  elapsedMs?: number | undefined;
  /** Selector of the cycle's nearest common ancestor. */
  container: string;
  /** The container's accessible name or role label, at most 80 chars. */
  name: string;
  rect: Rect;
  /** Up to ten cycle members. */
  members: Array<{ selector: string; name: string }>;
  /** Elements in the cycle. */
  size: number;
  /** Tabbable elements on the page outside the cycle. */
  outside: number;
  /** Tab presses from the state's start that enter the cycle. */
  entryTabs: number;
  /** The full key presses to the cycle, when more than Tab; see `keys`. */
  entryKeys?: string | undefined;
  /** Presses tried in each direction without leaving. */
  presses: number;
  /** What Escape did: nothing, or focus stayed in the cycle. */
  escape: "no-effect" | "stays-inside";
};

/** A keyboard focus stop entirely covered by other painted content. */
export type FocusObscuredObservation = {
  elapsedMs?: number | undefined;
  selector: string;
  name: string;
  rect: Rect;
  /** Tab presses from the state's start that reproduce it. */
  tabs: number;
  /**
   * The full key presses from the state's start, when reaching the control
   * took more than Tab (after a focus cycle the sweep released with Escape or
   * Shift+Tab). Absent for a Tab-only path.
   */
  keys?: string | undefined;
  scroll: { x: number; y: number };
  coveredBy: {
    selector: string;
    name: string;
    position: "fixed" | "sticky" | "absolute";
  };
  /** In-viewport sample points, all covered. */
  samples: number;
};

export type LineLengthObservation = {
  selector: string;
  /** Maximum grapheme count on a measured rendered text line. */
  chars: number;
  /** Widest measured rendered text line, in CSS pixels. */
  width: number;
  /** Descriptive average text-line width per counted grapheme; not an estimate. */
  charWidth: number;
  /** Number of nonempty measured rendered text lines. */
  lines: number;
  text: string;
};

/** Pixel ink under a rect of the stored screenshot. */
export type InkMeasurement =
  | {
      status: "measured";
      /** Share of samples that differ from the rect's modal colour. */
      share: number;
    }
  | { status: "unavailable"; reason: string };

export type OrphanWordObservation = {
  selector: string;
  word: string;
  lines: number;
  text: string;
  /** Union of the owner's measured, painted word rects (viewport-relative, like element rects). */
  rect?: Rect | undefined;
  /** The stranded word's own rect. */
  lastLine?: Rect | undefined;
  /** Ink under `lastLine` in the stored screenshot; absent on older captures. */
  ink?: InkMeasurement | undefined;
};

export type ImageRenderObservation = {
  selector: string;
  src: string;
  naturalWidth: number;
  naturalHeight: number;
  /** Content box. */
  rendered: Rect;
  objectFit: string;
  /** |renderedRatio / naturalRatio − 1|; 0 when not measured. */
  distortion: number;
  broken: boolean;
};

export type LayoutShiftObservation = {
  elapsedMs?: number | undefined;
  status: "ran" | "unavailable";
  reason?: string | undefined;
  /** Largest session window (Core Web Vitals CLS). */
  score: number;
  entries: Array<{ value: number; startTime: number; sources: string[] }>;
};

/** A page script that reads or names an automation marker. */
export type AutomationReadObservation = {
  marker: "webdriver" | "headless-user-agent" | "idiom-global";
  /** The script's URL, or the document URL for an inline script; secrets redacted. */
  url: string;
  line?: number | undefined;
  column?: number | undefined;
  inline?: true | undefined;
  /** idiom-global: the name found, e.g. `__idiomSurface`. */
  name?: string | undefined;
  /** Reads (webdriver) or occurrences found (source scan) in this script. */
  count: number;
};

export type GeometryScan<T> =
  | { status: "ran"; records: T[] }
  | { status: "partial" | "unavailable"; reason: string; records: T[] };

/**
 * A selection or focus ring drawn by a separate positioned overlay over an
 * element, running across an open popover that sits above the element.
 */
export type SelectionOutlineObservation = {
  owner: string;
  ownerName: string;
  /** `framed`: no marker on the owner; the frame is the evidence. */
  ownerState: "selected" | "focused" | "framed";
  painter: string;
  kind: "outline" | "box-shadow" | "border";
  /** Outer painted rectangle of the ring. */
  ring: Rect;
  popover: string;
  popoverRole: string;
  popoverRect: Rect;
  /** Bounding box of the ring band inside the popover's interior. */
  crossing: Rect;
  stacking: "hit-test" | "stack-order" | "top-layer";
};

export type BandEdgeObservation = {
  selector: string;
  rect: Rect;
  fullBleedMedia: boolean;
  content: { left: number; right: number; selectors: string[] } | null;
};

export type WordFragment = {
  selector: string;
  node: number;
  start: number;
  end: number;
  text: string;
  rect: Rect;
};
export type WordBreakObservation = {
  selector: string;
  word: string;
  text: string;
  start: number;
  end: number;
  before: WordFragment;
  after: WordFragment;
};
export type VisibilityGeometry = {
  rect: Rect;
  client: Rect;
  visible: Rect;
  rendered: boolean;
  reason?: string | undefined;
  boundary?: string | undefined;
};
export type ShellVisibilityObservation = {
  shell:
    | { status: "not-configured" }
    | {
        status: "missing" | "ambiguous" | "invalid";
        selector: string;
        count: number;
      }
    | {
        status: "measured";
        selector: string;
        rect: Rect;
        client: Rect;
        viewport: Rect;
        scrollHeight: number;
        clientHeight: number;
        extending: Array<{
          selector: string;
          rect: Rect;
          description?: string | undefined;
        }>;
      };
  overlays: Array<{
    selector: string;
    status: "measured" | "invalid";
    matches: Array<
      VisibilityGeometry & { selector: string; ancestors: string[] }
    >;
  }>;
};

/** An element marked `data-assumed`: content a person still has to supply. */
export type AssumedContentObservation = { selector: string; text: string };

/** Pending phases recorded per state, the primary (submit) one included. */
export const PENDING_MAX_PHASES = 3;

/** The web step whose request a pending phase held. */
export type PendingStepAction = "click" | "press" | "fill" | "select";

/** Fields every pending phase carries, observed or not. */
type PendingPhaseBase = {
  /** 1-based web step that sent the held request. */
  stepIndex: number;
  requests: Array<{ method: string; path: string }>;
  /** The step's action; absent in pre-release single-phase captures. */
  action?: PendingStepAction | undefined;
  /** The step's selector; absent in pre-release single-phase captures. */
  selector?: string | undefined;
  /** The state's last own click or key press (its submit). */
  primary?: boolean | undefined;
};

/**
 * A state's step observed while its request was held unanswered: a pending
 * phase. The nested observation carries neither a probe nor its own pending
 * phases; its `screenshot` is the geometry of `pending-<stepIndex>.png`.
 */
export type PendingPhase =
  | (PendingPhaseBase & {
      status: "observed";
      observation: ObservationArtifactV2;
      /** The tuple-directory file of the pending screenshot, when one was taken. */
      screenshot?: string | undefined;
      /** Why no pending screenshot was taken. */
      screenshotReason?: string | undefined;
      /**
       * The page just before this step, the phase's comparison baseline;
       * absent in older captures. Its `screenshot` is the geometry of
       * `restScreenshot` when one was taken.
       */
      rest?: ObservationArtifactV2 | undefined;
      /** Why no rest observation was taken. */
      restReason?: string | undefined;
      /**
       * The tuple-directory file of the rest screenshot, the phase's
       * before-evidence.
       */
      restScreenshot?: string | undefined;
      /** Why no rest screenshot was taken. */
      restScreenshotReason?: string | undefined;
    })
  | (PendingPhaseBase & {
      status: "unavailable";
      reason: string;
    });

/**
 * A user text setting the capture re-observes a state under: WCAG 2.2 1.4.12
 * text spacing, or 1.4.4 resize text (root font size 200%).
 */
export type TextSetting = "spacing" | "resize";

/**
 * A state re-observed under a user text setting, after its saved evidence
 * and before the probe. The nested observation carries no probe, pending
 * phases or text settings of its own; its `screenshot` is the geometry of
 * `text-spacing.png` or `text-resize.png`. `elapsedMs` is the pass's wall time.
 */
export type TextSettingObservation =
  | {
      setting: TextSetting;
      status: "observed";
      elapsedMs: number;
      observation: ObservationArtifactV2;
      /** The tuple-directory file of the setting's screenshot, when one was taken. */
      screenshot?: string | undefined;
      /** Why no screenshot was taken. */
      screenshotReason?: string | undefined;
    }
  | {
      setting: TextSetting;
      status: "unavailable";
      elapsedMs: number;
      reason: string;
    };

/** Every pending phase an observation records (legacy single phase included). */
export function pendingPhasesOf(
  observations: ObservationArtifact | undefined,
): PendingPhase[] {
  if (observations?.version !== 2) return [];
  if (observations.pendingPhases !== undefined)
    return observations.pendingPhases;
  return observations.pendingPhase === undefined
    ? []
    : [observations.pendingPhase];
}

/** A cross-origin iframe the focus sweep could not enter. */
export type FocusFrameNotJudged = {
  selector: string;
  /** title, name or id; empty when it has none. */
  name: string;
  /** The frame's origin, or "opaque" (sandboxed or unparseable). */
  origin: string;
};

export type ObservationArtifactV2 = Omit<
  ObservationArtifactV1,
  "version" | "elements"
> & {
  version: 2;
  rootFontSize?: number | undefined;
  theme?: string | undefined;
  /** Captured input capabilities; absent in older observations. */
  input?:
    | {
        pointer: "fine" | "coarse" | "none";
        hover: "hover" | "none";
        maxTouchPoints: number;
      }
    | undefined;
  elements: ObservedElementV2[];
  maskMembership: Array<{ selector: string; paths: string[] }>;
  /** What the tuple rendered, for the build gate's surface ranking; absent in older captures. */
  rendered?:
    | import("../capture/rendered-surface.js").RenderedSurface
    | undefined;
  components?: ComponentObservation[] | undefined;
  /** The `design.appComponents` names looked for; absent when none were. */
  componentSignatures?: string[] | undefined;
  /** Controls' facts were read; absent in older captures. */
  controlFacts?: true | undefined;
  spacingTargets?: SpacingTargetObservation[] | undefined;
  invariants?: InvariantObservation[] | undefined;
  shellVisibility?: ShellVisibilityObservation | undefined;
  probe?: ProbeArtifact | undefined;
  /** Steps observed while their requests were held; absent when none was. */
  pendingPhases?: PendingPhase[] | undefined;
  /** Legacy (pre-release #534 captures): one submit step's pending phase. */
  pendingPhase?: PendingPhase | undefined;
  /** The state re-observed under user text settings; absent when no pass ran. */
  textSettings?: TextSettingObservation[] | undefined;
  explanations?: ExplanationArtifact | undefined;
  motion?: MotionArtifact | undefined;
  selectionGroups?: SelectionGroupObservation[] | undefined;
  dialogs?: DialogObservation[] | undefined;
  /** Set only when the flow declared the state `fresh` (first load). */
  fresh?: boolean | undefined;
  selectorMarks?: SelectorMark[] | undefined;
  overlaps?: OverlapObservation[] | undefined;
  /** Disclosure controls on the surface; absent in older captures. */
  disclosures?: DisclosureObservation[] | undefined;
  /** Absent in captures that predate the surface inventory. */
  interactiveSurfaces?: InteractiveSurfaceObservation[] | undefined;
  /** Controls carrying one icon; absent in older captures. */
  iconControls?: IconControlObservation[] | undefined;
  popoverCovers?: PopoverCoverObservation[] | undefined;
  clippedText?: ClippedTextObservation[] | undefined;
  fieldGroups?: FieldGroupObservation[] | undefined;
  /** Collected only for published flows. */
  images?: ImageObservation[] | undefined;
  failedImageRequests?: FailedImageRequest[] | undefined;
  emptyRegions?: EmptyRegionsObservation | undefined;
  /** Absent in captures that predate the container inventory. */
  repeatedContainers?: RepeatedContainerObservation[] | undefined;
  /** Absent in captures that predate the empty-frame scan (or when disabled). */
  emptyFrames?: EmptyFrameObservation[] | undefined;
  /** Absent in captures that predate the underfilled-media scan (or when disabled). */
  underfilledFrames?: UnderfilledFrameObservation[] | undefined;
  /** Absent in captures that predate the row-ornament scan (or when disabled). */
  rowOrnaments?: RowOrnamentObservation[] | undefined;
  /** Absent in captures that predate the glyph-over-icon scan (or when disabled). */
  glyphOverlaps?: GlyphOverlapObservation[] | undefined;
  /** Absent in captures that predate the hidden-at-rest scan (or when disabled). */
  hiddenAtRest?: HiddenAtRestScan | undefined;
  /** Absent in captures that predate the edge-text scan (or when disabled). */
  edgeTexts?: GeometryScan<EdgeTextObservation> | undefined;
  /** Absent in captures that predate the cramped-padding scan (or when disabled). */
  crampedPaddings?: GeometryScan<CrampedPaddingObservation> | undefined;
  /** Absent in captures that predate the control-gap scan (or when disabled). */
  controlGaps?: GeometryScan<ControlGapObservation> | undefined;
  /** Absent in captures that predate the negative-spacing scan (or when disabled). */
  negativeSpacings?: GeometryScan<NegativeSpacingObservation> | undefined;
  /**
   * Visible elements marked `data-assumed`, in document order. Absent in
   * captures that predate assumed-content marks; an empty array means
   * scanned, none.
   */
  assumedContent?: AssumedContentObservation[] | undefined;
  /** Absent in captures that predate the toolbar-layout scan (or when disabled). */
  toolbarLayouts?: GeometryScan<ToolbarLayoutObservation> | undefined;
  /** Absent in captures that predate the component-content scan (or with no scopes). */
  componentContents?: GeometryScan<ComponentContentObservation> | undefined;
  /** The compact accessibility tree; absent in captures that predate it or with checks.a11yTree off. */
  a11yTree?: A11yTreeObservation | undefined;
  /** Approved controls measured in this state; absent when none is approved, or in older captures. */
  approvedLooks?: ApprovedLookObservation[] | undefined;
  /** Every approvable control; only in `idiom approve --all` captures. */
  approvedLookDiscovery?:
    | import("../approved/schema.js").ApprovedLookDiscovery
    | undefined;
  /** Absent in captures that predate the heading-rhythm scan (or when disabled). */
  headingRhythms?: GeometryScan<HeadingRhythmObservation> | undefined;
  /** Absent in captures that predate the type-legibility scan (or when disabled). */
  typeLegibility?: GeometryScan<TypeLegibilityObservation> | undefined;
  /** Absent in captures that predate the numeric-align scan (or when disabled). */
  numericColumns?: GeometryScan<NumericColumnObservation> | undefined;
  /** Absent in captures that predate the ragged-row scan (or when disabled). */
  raggedRows?: GeometryScan<RaggedRowObservation> | undefined;
  /** Absent in captures that predate the row-align scan (or when disabled). */
  rowAligns?: GeometryScan<RowAlignObservation> | undefined;
  /** Absent in captures that predate the oversized-control scan (or when disabled). */
  oversizedControls?: GeometryScan<OversizedControlObservation> | undefined;
  /** Absent in captures that predate the sibling-affordance scan (or when disabled). */
  siblingAffordances?: GeometryScan<SiblingAffordanceObservation> | undefined;
  /** Absent in captures that predate the text-occlusion pass (or when disabled). */
  textOcclusions?: TextOcclusionObservation[] | undefined;
  /** Absent when the scrollbar measurement did not run (older, Electron, disabled). */
  nativeScrollbars?: GeometryScan<NativeScrollbarObservation> | undefined;
  /** Absent when the automation-read recorder did not run (older, Electron, disabled). */
  automationReads?: GeometryScan<AutomationReadObservation> | undefined;
  /** Absent in captures that predate the default-link scan (or when disabled). */
  browserDefaultLinks?:
    | { count: number; records: BrowserDefaultLinkObservation[] }
    | undefined;
  /** Absent in captures that predate the notched-legend scan (or when disabled). */
  browserDefaultLegends?:
    | { count: number; records: BrowserDefaultLegendObservation[] }
    | undefined;
  /** Absent in captures that predate the chrome-token scan (or when disabled). */
  chromeTokenUse?: ChromeTokenUseObservation | undefined;
  progress?: ProgressArtifact | undefined;
  bandEdges?: GeometryScan<BandEdgeObservation> | undefined;
  wordBreaks?: GeometryScan<WordBreakObservation> | undefined;
  touchReachability?: TouchReachabilityArtifact | undefined;
  liveness?: LivenessArtifact | undefined;
  /** Gallery frames; [] when sampling ran and found none. */
  mediaFrames?: MediaFrameObservation[] | undefined;
  /** Measurement parameters used when sampling mediaFrames. */
  mediaFill?: { tolerance: number } | undefined;
  visualBlank?: import("./blank-schema.js").VisualBlankEvidence | undefined;
  loadingStuck?: import("./blank-schema.js").LoadingStuckEvidence | undefined;
  collections?: CollectionObservation[] | undefined;
  fonts?: FontObservation | undefined;
  links?: GeometryScan<LinkObservation> | undefined;
  focusVisible?: GeometryScan<FocusVisibleObservation> | undefined;
  /** Absent in captures that predate the keyboard trap test. */
  keyboardTrap?: GeometryScan<KeyboardTrapObservation> | undefined;
  /** Absent in captures that predate the focus-obscured hit test. */
  focusObscured?: GeometryScan<FocusObscuredObservation> | undefined;
  /**
   * Visible cross-origin iframes the focus sweep could not enter, so their
   * controls were not judged. Absent when there were none, and in captures
   * that predate it.
   */
  focusFramesNotJudged?: FocusFrameNotJudged[] | undefined;
  /** Absent in captures that predate the selection outline scan. */
  selectionOutlines?: GeometryScan<SelectionOutlineObservation> | undefined;
  lineLengths?: GeometryScan<LineLengthObservation> | undefined;
  orphanWords?: GeometryScan<OrphanWordObservation> | undefined;
  imageRenders?: GeometryScan<ImageRenderObservation> | undefined;
  layoutShift?: LayoutShiftObservation | undefined;
  /** How the tuple screenshot was taken; absent in older observations. */
  screenshot?: ScreenshotGeometry | undefined;
};

/**
 * Where crops are cut from: the screenshot's strategy and device scale, and,
 * when layout moved between observing and screenshotting, each observed
 * selector's rect re-measured at screenshot time.
 */
export type ScreenshotGeometry = {
  croppedFromHeight?: number | undefined;
  /** `component`: from the page origin to an isolated story's root. */
  strategy: "viewport" | "full-page" | "tiled" | "component";
  /** Device px per CSS px. */
  scale: number;
  /** CSS px of the captured image. */
  width: number;
  height: number;
  tiles?: number | undefined;
  drift?:
    | {
        observed: { width: number; height: number };
        captured: { width: number; height: number };
      }
    | undefined;
  rects?: Record<string, Rect> | undefined;
};

export type ObservationArtifact = ObservationArtifactV1 | ObservationArtifactV2;

/** `not-applicable`: the check intentionally does not evaluate this tuple — not disabled (`skipped`), not missing evidence (`unavailable`). */
export type CoverageStatus =
  | "ran"
  | "skipped"
  | "unavailable"
  | "not-applicable";

export type CheckCoverage = {
  check: DeterministicCheckId;
  paintedSkipped?: Record<string, number> | undefined;
  /** Records dropped because the stored screenshot shows no ink where they were measured. */
  inkSkipped?: Record<string, number> | undefined;
  status: CoverageStatus;
  reason?: string | undefined;
};

export type FindingCandidate = {
  observation?:
    | {
        action: import("../schemas/acceptance.js").AcceptanceAction;
        timing?: { elapsedMs?: number; windowMs?: number; reason?: string };
        result: Record<
          string,
          import("zod").z.infer<ReturnType<typeof import("zod").z.json>>
        >;
      }
    | undefined;
  targetSelectors?: string[] | undefined;
  documentScope?: boolean | undefined;
  allowRemoval?: boolean | undefined;
  fix?: string | undefined;
  designDrift?: DesignDriftEvidence | undefined;
  approvedLook?: ApprovedLookEvidence | undefined;
  category: DeterministicCheckId;
  severity: FindingSeverity;
  rule: string;
  selectorHint: string;
  /** Optional identity for multi-element checks; selectorHint remains the crop target. */
  fingerprintHint?: string | undefined;
  explanation: string;
  acceptance: string[];
  verification: {
    check: DeterministicCheckId;
    params?: Record<string, unknown>;
  };
  domSnippet?: string | undefined;
  consoleExcerpt?: string | undefined;
  /** Owned-server log lines around a failed request; local evidence only. */
  serverLogExcerpt?: string | undefined;
  axeNodes?: unknown[] | undefined;
  evidenceTuples?: CheckTuple[] | undefined;
  /** An action timeline id in the candidate's tuple. */
  timeline?: string | undefined;
};

export type CheckTuple = {
  captureSettingsIdentity?: string | undefined;
  declaredExpectations?:
    | {
        status?: number | undefined;
        textPresent: string[];
        selectorPresent: string[];
        selectorAbsent: string[];
      }
    | undefined;
  /** The first design reference; `designs` holds every one when several apply. */
  design?: LoadedDesign | undefined;
  designs?: LoadedDesign[] | undefined;
  /** Why the state's declared references did not apply to this tuple. */
  designNotApplicable?: string | undefined;
  layoutRepresentative?: string | undefined;
  combination?: string | undefined;
  /** A toggle combination's base state id. */
  combinationBase?: string | undefined;
  /** A toggle combination's chosen option per toggle. */
  combinationOptions?: Record<string, string> | undefined;
  /** The state a `from` state is reached from (the nearest ancestor). */
  from?: string | undefined;
  flow: string;
  state: string;
  /** Ids this state had before an `idiom upgrade` rename; fingerprints alias them. */
  formerStates?: string[] | undefined;
  viewport: string;
  colorScheme?: ColorScheme | undefined;
  colorSchemeAxis?: boolean | undefined;
  /** Captured at a synthetic intermediate width: layout checks only. */
  intermediateWidth?: true | undefined;
  /** A stress profile's tuple (`idiom check --stress`): what it derives from. */
  stress?: import("../stress/select.js").StressViewportTag | undefined;
  width: number;
  height: number;
  metadataPath: string;
  screenshotPath?: string | undefined;
  screenshotGeometry?: ScreenshotGeometry | undefined;
  /** Pending-phase screenshots by 1-based step index (report-relative paths). */
  pendingScreenshots?: Record<string, string> | undefined;
  /**
   * Rest screenshots by 1-based step index (report-relative paths); absent
   * from `from` states in captures older than file-485.
   */
  pendingRestScreenshots?: Record<string, string> | undefined;
  /** Text-setting screenshots by setting (report-relative paths). */
  textSettingScreenshots?: Partial<Record<TextSetting, string>> | undefined;
  artifactPaths: string[];
  commit: string;
  createdAt: string;
  observations?: ObservationArtifact | undefined;
  /** The comparison record's accessibility tree for this coordinate, or why there is none; attached by runReview. */
  a11yTreeBase?: A11yTreeBase | undefined;
  /** Absent for runs captured before action timelines were recorded. */
  timelines?: ActionTimelineArtifact | undefined;
  filmstrips?: import("./filmstrip-schema.js").FilmstripManifest | undefined;
  axe?: unknown;
  console: ConsoleRecord[];
  consoleAvailable?: boolean | undefined;
  /** The run's `server.log`, when Idiom started the server; shared across tuples. */
  serverLog?: ServerLogLine[] | undefined;
  /** True when capture recorded request provenance for network console records. */
  consoleProvenance?: boolean | undefined;
  /** The captured document's final URL at its actual origin, when recorded. */
  documentUrl?: string | undefined;
  documentResponse?:
    | {
        url: string;
        /**
         * Final URL of the document response after redirects, when capture
         * recorded it; `url` is the declared navigation URL.
         */
        finalUrl?: string | undefined;
        actualStatus: number;
        expectedStatus: number;
      }
    | undefined;
  mismatches: ExpectationMismatch[];
  failure?:
    | {
        stage: string;
        message: string;
        timeout?: import("../capture/types.js").TimeoutDiagnostic | undefined;
        hostDeferred?: boolean | undefined;
        /** `check --changed`'s run budget ran out before this state started. */
        budgetDeferred?: boolean | undefined;
        /** Idiom errored or a state resource budget expired; it is unjudged. */
        errored?: boolean | undefined;
        /** The run was interrupted before this state finished; it is unjudged. */
        unfinished?:
          | import("../capture/run-progress.js").UnfinishedKind
          | undefined;
      }
    | undefined;
  /** The Storybook story this tuple renders; page-level checks skip it. */
  story?: import("../schemas/flow.js").StoryInfo | undefined;
  /**
   * The declared sibling-group key: `sibling:<name>` from a state's
   * siblingGroup, or `group:<flow>:<label>` from its flow-scoped group.
   */
  siblings?: string | undefined;
  /** Present only on a published flow's tuples. */
  published?:
    | {
        maxDiffRatio?: number | undefined;
        pixel?:
          | {
              status: "measured";
              ratio: number;
              differentPixels: number;
              totalPixels: number;
              baseline: string;
            }
          | { status: "no-baseline" }
          | { status: "unavailable"; reason: string }
          | undefined;
      }
    | undefined;
  platform?:
    | {
        platform: string;
        architecture: string;
        release: string;
        browserVersion: string;
      }
    | undefined;
};

export type CheckResult = {
  coverage: CheckCoverage;
  candidates: FindingCandidate[];
};

export type LinksConfig = {
  enabled: boolean;
  external: boolean;
  timeoutMs: number;
  budgetMs: number;
  concurrency: number;
  ignore: string[];
};

export type ChecksConfig = {
  visualBlank?: { enabled: boolean; swatchSelectors: string[] } | undefined;
  loadingStuck?: { enabled: boolean } | undefined;
  /** The craft checks below read their defaults when a setting is absent. */
  fonts?: { enabled: boolean } | undefined;
  links?: LinksConfig | undefined;
  focusVisible?: { enabled: boolean; ignore: string[] } | undefined;
  keyboardTrap?: { enabled: boolean; ignore: string[] } | undefined;
  focusObscured?: { enabled: boolean; ignore: string[] } | undefined;
  lineLength?: { enabled: boolean; max: number } | undefined;
  orphanWord?: { enabled: boolean; maxChars: number } | undefined;
  nestedBorder?: { enabled: boolean } | undefined;
  emptyFrame?: { enabled: boolean; ignore: string[] } | undefined;
  repeatedRowOrnament?: { enabled: boolean } | undefined;
  glyphOverIcon?: { enabled: boolean } | undefined;
  nativeScrollbar?: { enabled: boolean } | undefined;
  automationSniffing?: { enabled: boolean } | undefined;
  browserDefaultStyle?: { enabled: boolean } | undefined;
  unusedToken?: { enabled: boolean } | undefined;
  hiddenAtRest?: { enabled: boolean } | undefined;
  edgeText?: { enabled: boolean } | undefined;
  crampedPadding?: { enabled: boolean } | undefined;
  headingRhythm?: { enabled: boolean } | undefined;
  typeLegibility?: { enabled: boolean } | undefined;
  numericAlign?: { enabled: boolean } | undefined;
  raggedRow?: { enabled: boolean } | undefined;
  rowAlign?: { enabled: boolean; tolerance: number } | undefined;
  oversizedControl?: { enabled: boolean; maxHeight: number } | undefined;
  siblingAffordance?: { enabled: boolean; minShare: number } | undefined;
  textOcclusion?: { enabled: boolean } | undefined;
  controlGap?:
    | {
        enabled: boolean;
        min: number;
        scopes?:
          | Array<{ name: string; selector: string; min: number }>
          | undefined;
      }
    | undefined;
  /** Learned per-surface text-centering tolerances. */
  textCentering?:
    | {
        scopes?:
          | Array<{ name: string; selector: string; tolerance: number }>
          | undefined;
      }
    | undefined;
  negativeSpacing?:
    | { enabled: boolean; scope: "interface" | "all" }
    | undefined;
  inventedContent?: { enabled: boolean } | undefined;
  toolbarLayout?:
    | {
        enabled: boolean;
        centreTolerance: number;
        scopes?: ToolbarLayoutScope[] | undefined;
      }
    | undefined;
  componentContent?:
    | { scopes?: ComponentContentScope[] | undefined }
    | undefined;
  a11yTree?: { enabled: boolean; ignore: A11yTreeIgnore[] } | undefined;
  images?: { enabled: boolean; distortionTolerance: number } | undefined;
  layoutShift?: { enabled: boolean; max: number } | undefined;
  interactionShift?: { enabled: boolean; minDistance: number } | undefined;
  designDrift?: DesignDriftConfig | undefined;
  /** How the app marks the components a design board names. */
  appComponents?: import("../schemas/design.js").AppComponents | undefined;
  approvedLook?: ApprovedLookConfig | undefined;
  /** The committed approved looks (`.idiom/approved/`); undefined judges none. */
  approvedLooks?: ApprovedFile[] | undefined;
  /** Decided design briefs, judged by brief-mismatch; undefined judges none. */
  briefs?: import("../brief/assertions.js").BriefCheck[] | undefined;
  /** Recorded `decide --choose` answers, applied where design references disagree. */
  designChoices?: import("../design/decide.js").DesignChoice[] | undefined;
  bandEdges?: { enabled: boolean; tolerance: number } | undefined;
  wordBreak?: { enabled: boolean } | undefined;
  touchReachability?: { ignore: string[] } | undefined;
  liveness?:
    | { selectors: string[]; auto: boolean; ignore: string[] }
    | undefined;
  shellVisibility?: { floatingOverlays: string[] } | undefined;
  mediaFill: {
    auto: boolean;
    bandThreshold: number;
    tolerance: number;
    ignore: string[];
  };
  collections: CollectionDeclaration[];
  /** Undefined leaves compound-control skipped. */
  compoundControls?: { tokenMax: number; minInset: number } | undefined;
  /** Chrome regions compared across declared sibling states. */
  siblingChrome: { regions: string[] };
  /** How navigation entry points group; read as `?? "pathname"`. */
  duplicateEntry?:
    | { navigation?: "pathname" | "query" | "full" | undefined }
    | undefined;
  explanation: "default" | "visible";
  /** Undefined uses input-class defaults: fine 24px, coarse 44px, narrow below 768px. */
  targetSize?:
    | { fine: number; coarse: number; narrowBelow: number }
    | undefined;
  motion: {
    maxMs: number;
    durations: number[];
    selectors: string[];
    /** Smallest visible change (px) a content snap must reach. */
    minExtentPx: number;
  };
  minGap: number;
  adjacentGap: { indicatorMax: number };
  centeringTolerance: number;
  copy: {
    locale?: "en-US" | "en-GB" | "en-CA" | "en-AU" | undefined;
    glossary: Array<{ term: string; preferred?: string | undefined }>;
    retired?: Array<{ term: string; preferred: string }> | undefined;
    jargon?: Array<{ term: string; preferred: string }> | undefined;
    schemaWords: string[];
    /** Optional so hand-built configs stay valid; read as `?? []`. */
    properNouns?: string[] | undefined;
  };
  glyphAllow: string[];
  errorPatterns: string[];
  selectedState: { minColorDelta: number };
  disguisedControl: { placeholderPatterns: string[] };
  freshState: { historyNames: string[]; unsavedPatterns: string[] };
  mirrored: MirroredPair[];
  fieldGroups: { inner: number; between: number };
  scales: ScalesConfig;
  /**
   * Present only on runs that can ask design-system questions (a project
   * with a ruling channel). Absent leaves scale-conformance output unchanged.
   */
  scaleQuestions?: { rulings: ScaleRulingRecord[] } | undefined;
  luminanceParity: { primarySelectors: string[]; ignore: string[] };
  frame: { selector?: string | undefined; minLuminanceDelta: number };
  primaryRegion?:
    | { selector: string; minShare: number | Record<string, number> }
    | undefined;
  alarm: { colors: string[]; brand: string[] };
  naming: { surfaces: Record<string, string> };
  progressWithinMs: number;
  /** Optional so hand-built configs stay valid; read as `?? 1500`. */
  loading?: { delayMs: number } | undefined;
  failure?:
    | { mode: "status" | "network"; status: number; feedbackWithinMs: number }
    | undefined;
  emptyState: {
    regions: Array<{ selector: string; items: string }>;
    auto: boolean;
    ignore: string[];
  };
  /**
   * Page review (`idiom review --page` or checks.page). Undefined for flows
   * that did not opt in; page-content then reports coverage skipped.
   */
  page?:
    | {
        brief?: { text: string } | undefined;
        ctaSelectors: string[];
        placeholderPatterns: string[];
        claimsAllow: string[];
      }
    | undefined;
};

export type CollectionAction = "open" | "rename" | "delete";

export type CollectionDeclaration = {
  selector: string;
  name?: string | undefined;
  actions: CollectionAction[];
};

export type RadiusRole = "control" | "card" | "panel" | "chip";
export type ScaleRole = RadiusRole | "divider";
export type RadiusValue = number | "full";

export type ScalesConfig = {
  spacing: Array<number | { multipleOf: number }>;
  controlHeights: number[];
  radius: Record<RadiusRole, RadiusValue[]>;
  border: Record<"divider" | "control", string[]>;
  roles: Record<ScaleRole, string[]>;
  /** Optional so hand-built configs stay valid; read as `?? 5`. */
  suggestAfter?: number | undefined;
};

/** Property families a design-system question can be asked about. */
export type ScaleClusterProperty =
  | "spacing:padding"
  | "spacing:margin"
  | "spacing:gap"
  | "height"
  | "radius"
  | "border";

/** Where a repeated off-scale value lives: landmark, component, viewport. */
export type ScaleClusterContext = {
  landmark: string;
  component: string;
  viewport: string;
};

/** A recorded human answer to a design-system question, read from DESIGN.md. */
export type ScaleRulingRecord = {
  id: string;
  fingerprint: string;
  answer: "add-step" | "drift";
  property: ScaleClusterProperty;
  /** `17px`, or a canonical colour. */
  value: string;
  context: ScaleClusterContext;
  token?: string | undefined;
};

export type MirroredPair = {
  name: string;
  a: string;
  b: string;
  axis: "vertical" | "horizontal";
};

export type CheckContext = {
  tuple: CheckTuple;
  narrowViewport: boolean;
  config: ChecksConfig;
  /** Every tuple in the run, for checks that compare across states. */
  tuples?: readonly CheckTuple[] | undefined;
};

export type DeterministicCheck = {
  id: DeterministicCheckId;
  run(context: CheckContext): CheckResult;
};

export type RunCheckResult = {
  coverage: Array<{ tuple: CheckTuple; coverage: CheckCoverage }>;
  candidates: Array<{ tuple: CheckTuple; candidate: FindingCandidate }>;
};

export type RunDeterministicCheck = {
  id: DeterministicCheckId;
  run(tuples: CheckTuple[], config?: ChecksConfig): RunCheckResult;
};

/**
 * A tuple failure that defers review instead of failing it: the host was too
 * busy (`hostDeferred`) or the run budget ran out first (`budgetDeferred`).
 * Neither is a finding, and neither ever counts as passing.
 */
export function isDeferredFailure(
  failure:
    | {
        hostDeferred?: boolean | undefined;
        budgetDeferred?: boolean | undefined;
      }
    | undefined,
): boolean {
  return failure?.hostDeferred === true || failure?.budgetDeferred === true;
}

/** The tuple failure stage for a state Idiom itself threw on. */
export const ERRORED_STAGE = "errored";

/**
 * A tuple failure that leaves the state unjudged: deferred, or Idiom errored
 * on it. None is a finding; none ever counts as passing.
 */
export function isUnjudgedFailure(
  failure:
    | {
        hostDeferred?: boolean | undefined;
        budgetDeferred?: boolean | undefined;
        errored?: boolean | undefined;
      }
    | undefined,
): boolean {
  return isDeferredFailure(failure) || failure?.errored === true;
}
