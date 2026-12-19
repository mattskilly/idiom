import type { InteractiveSurfaceKind } from "../checks/types.js";
import type { DraftState } from "../coverage/surfaces.js";
import type { Loosened } from "../integrity/config.js";
import type { ColorScheme } from "../schemas/project.js";
import type { FileClass, StyleScope } from "./classify.js";

/** Work the gate left out to fit its budget; never dropped silently. */
export type GateSkip = {
  kind: "probe-controls" | "viewport" | "scheme" | "probe" | "state";
  flow: string;
  state?: string | undefined;
  viewport?: string | undefined;
  scheme?: ColorScheme | undefined;
  reason: string;
  estimatedMs: number;
};

/** How a state entered the gate: its own route, an import, or a fallback. */
export type GateRank = "route" | "import" | "fallback";

export type GateStatePlan = {
  flow: string;
  state: string;
  rank: GateRank;
  /** Flow declaration order; later states trim first within a rank. */
  order: number;
  viewports: string[];
  schemes: ColorScheme[];
  /** The style scope widened this state past one viewport or scheme. */
  expandedViewports: string[];
  expandedSchemes: ColorScheme[];
  /** Probed this run (after trimming). */
  probe: boolean;
  /** Estimated controls the probe clicks, from the reference run. */
  probeControls: number;
  /** The reference run whose fingerprints scope the probe, if any. */
  region?: { runId: string; controls: number } | undefined;
  /**
   * Whether the state's latest capture rendered the changed surface: `shows`
   * states are trimmed last, `absent` ones first. Absent in older plans.
   */
  surface?: GateStateSurface | undefined;
  /**
   * The state holds an approved control (`idiom approve`) and a changed
   * route or import file owns it: trimmed after every state without one.
   */
  approvedChanged?: boolean | undefined;
};

export type GateStateSurface = {
  status: "shows" | "absent" | "unknown";
  /** Matched tokens (`.toolbar`, `<Toolbar>`, …) when `shows`. */
  matched: string[];
  /** The capture the status was read from. */
  runId?: string | undefined;
  /** The capture predates the rendered inventory; read from older fields. */
  derived?: boolean | undefined;
  reason?: string | undefined;
  /** The probe is limited to controls in or next to this surface. */
  probeScope?: string | undefined;
};

/** What the change touches on screen, per changed UI file. */
export type GateSurface = {
  identified: Array<{ path: string; tokens: string[] }>;
  unidentified: Array<{ path: string; reason: string }>;
};

/**
 * An unopened surface in a flow's newest capture whose trigger matches the
 * changed surface: the draft state `idiom coverage --states` prints for it.
 */
export type GateCoverageSuggestion = {
  flow: string;
  kind: InteractiveSurfaceKind;
  /** `<state label> › <surface name>`, as `coverage --states` lists it. */
  label: string;
  draft: DraftState;
  /** When the draft needs a step a human has to add. */
  note?: string | undefined;
};

/** Identified changed surface no captured state renders. */
export type GateCoverageGap = {
  files: string[];
  tokens: string[];
  statesWithEvidence: number;
  statesWithoutEvidence: string[];
  /** Up to three draft states that would show it; absent with no match. */
  suggestions?: GateCoverageSuggestion[] | undefined;
};

export type GateServer =
  | { mode: "reused"; verified: boolean; reason: string }
  | { mode: "production-reuse"; reason: string }
  | { mode: "fresh"; reason: string };

export type GateEstimate = {
  totalMs: number;
  buildMs: number;
  startMs: number;
  captureMs: number;
  probeMs: number;
  checksMs: number;
  /** Some numbers are defaults because no stored run measured them. */
  noHistory: boolean;
};

export type GateFile = FileClass & {
  kind?:
    | "route"
    | "import"
    | "global"
    | "unresolved"
    | "documentation"
    | "non-ui"
    | undefined;
  routes?: string[] | undefined;
  states?: string[] | undefined;
};

export type GatePlan = {
  skipped: false;
  base: string;
  baseReason: string;
  graph: { complete: boolean; reasons: string[] };
  files: GateFile[];
  styleScope: StyleScope;
  /** The changed surface the states were ranked by; absent in older plans. */
  surface?: GateSurface | undefined;
  /** Set when no captured state renders the identified changed surface. */
  coverageGap?: GateCoverageGap | undefined;
  states: GateStatePlan[];
  tuples: Array<{
    flow: string;
    state: string;
    viewport: string;
    scheme: ColorScheme;
  }>;
  server: GateServer;
  estimate: GateEstimate;
  budgetMs: number;
  skippedWork: GateSkip[];
  /** The probe allotment after trimming, ms; undefined = the flow's own. */
  probeBudgetMs?: number | undefined;
  minimumExceedsBudget: boolean;
  /** Per-flow baseline availability: false gates open findings instead. */
  baselines: Record<string, boolean>;
  /** Per-flow: what new findings are judged against (the build's base). */
  comparisons: Record<string, GateComparisonPlan>;
  notes: string[];
  /** Flows with at least one affected state, before budget trimming. */
  flows: string[];
  /** Every validated flow id. */
  allFlows: string[];
  /** `checks.stress.gate`: the profiles every kept state also captures. */
  stress?: { profiles: string[] } | undefined;
};

export type GateSkipResult = {
  skipped: true;
  /** The base, shortened for display. */
  base: string;
  /** The full base commit and repository, for the integrity check. */
  resolvedBase: string;
  /** The full capture HEAD the gate compared. */
  head: string;
  repository: string;
  projectDirectory: string;
  stateProjectDirectory?: string | undefined;
  /** Loosened config and vendored edits (set by checkGate). */
  integrity?: import("../integrity/run.js").IntegrityResult | undefined;
  reason: string;
  line: string;
  files: GateFile[];
  /** Every validated flow id. */
  allFlows: string[];
};

/** What a gated flow's report carries under **Build gate**. */
export type GateReportSection = {
  plan: string;
  skippedWork: GateSkip[];
  estimateMs: number;
  budgetMs: number;
  /** The coverage-gap warning, when the gate found one. */
  coverageGap?: string | undefined;
};

/**
 * How one gated flow's findings are judged: against a stored record that
 * already speaks for the base, a cached or fresh capture of the base, or,
 * when the base capture does not fit the budget, the nearest stored baseline
 * behind it (fallback) or nothing (none: open findings are gated).
 */
export type GateComparisonPlan = {
  mode: "baseline" | "base-cache" | "base-capture" | "fallback" | "none";
  base: string;
  /** The stored baseline leaned on, when not captured at the base. */
  baselineCommit?: string | undefined;
  behindBase?: number | undefined;
  /** Planned tuples no stored record covers (captured at the base). */
  missingTuples: number;
  /** Estimated base capture, worktree preparation included. */
  estimateMs?: number | undefined;
  /** Measured base capture, after the run. */
  baseCaptureMs?: number | undefined;
  /** mode "none" because the only reachable baseline is stale (checks configuration changed). */
  stale?: true | undefined;
  /** No record reaches the base, but one's tree is in its history: the re-anchor to run. */
  rebase?: string | undefined;
};

/**
 * What the gate could not judge. `not-covered`: no captured state renders
 * the changed surface, so no finding is attributable to the change.
 * `unjudged`: some checked flow has no usable comparison, so its open
 * findings are not gated. `unjudgedFlows` is the same on both: a run can be
 * both not covered and missing a baseline.
 */
export type GateVerdict =
  | {
      kind: "unjudged";
      reason: string;
      line: string;
      unjudgedFlows: string[];
      unjudgedStates?: Array<{ flow: string; state: string }> | undefined;
      interactionContract?:
        | import("../interaction-contract/schema.js").InteractionContract
        | undefined;
      /** Check settings this change loosened: exit 3 even under --deferred warn. */
      loosened?: Loosened[] | undefined;
    }
  | {
      kind: "not-covered";
      reason: string;
      line: string;
      files: string[];
      unjudgedFlows: string[];
      unjudgedStates?: Array<{ flow: string; state: string }> | undefined;
      interactionContract?:
        | import("../interaction-contract/schema.js").InteractionContract
        | undefined;
      loosened?: Loosened[] | undefined;
    };
