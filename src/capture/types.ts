import type { InferredComponent } from "../checks/design-components.js";
import type { TokenDeclarations } from "../checks/observe.js";
import type {
  ActionTimelineArtifact,
  ObservationArtifact,
  ScreenshotGeometry,
} from "../checks/types.js";
import type { ElectronFlow, ElectronFlowState, Flow } from "../schemas/flow.js";
import type { EffectiveInvariant } from "../schemas/invariant.js";
import type { ColorScheme, Project } from "../schemas/project.js";

export type ProductionBuild = { kind: "production"; id: string };

export type SourceIdentity = {
  commit: string;
  dirty: boolean;
  ignoredDirtyPaths?: string[] | undefined;
  changedDuringCapture?: boolean | undefined;
};

export type SelectedViewport = Project["viewports"][number] & {
  /** A synthetic width between declared viewports (intermediateWidths). */
  intermediate?: true | undefined;
  /** A worst-case profile's capture (`idiom check --stress`). */
  stress?: import("../stress/select.js").StressViewportTag | undefined;
};
export type SelectedColorScheme = ColorScheme;
export type FlowState = Flow["states"][number];

export type CaptureTupleSelection = {
  state: string;
  viewport: string;
  colorScheme?: SelectedColorScheme | undefined;
};

export type LiteralMetadataUrl = {
  kind: "literal";
  origin: string;
  url: string;
  /** The configured origin console, DOM and axe text was rewritten to. */
  canonicalOrigin?: string;
};

export type SetupMetadataUrl = {
  kind: "setup-stdout";
  origin: string;
  source: "setup-stdout";
  pattern: string;
  append: string;
  template: string;
  /** The configured origin console, DOM and axe text was rewritten to. */
  canonicalOrigin?: string;
};

export type MetadataUrl = LiteralMetadataUrl | SetupMetadataUrl;

export type ResolvedState = {
  state: FlowState;
  navigationUrl: string;
  sanitizationAliases?: string[];
  metadataUrl: MetadataUrl;
};

export type StateResolution =
  | { ok: true; value: ResolvedState }
  | { ok: false; state: FlowState; message: string };

export type ExpectationMismatch = {
  kind: "status" | "text-present" | "selector-present" | "selector-absent";
  expected: string | number;
  actual?: string | number | undefined;
};

export type ConsoleRecord = {
  type: string;
  text: string;
  healthAllowed?: boolean;
  location?: { url: string; lineNumber: number; columnNumber: number };
  /** Network provenance for browser resource-load records; absent for script-originated records and older captures. */
  request?: ConsoleRequest | undefined;
  /** The Content Security Policy violation behind this record, when one was observed. */
  csp?: CspViolation | undefined;
};

export type ConsoleRequest = {
  resourceType: string;
  mainFrame: boolean;
  method?: string | undefined;
  /** The request URL with secret-named query values redacted. */
  url?: string | undefined;
  /** Absent when the request failed without a response. */
  status?: number | undefined;
  /** Epoch ms the request started. */
  at?: number | undefined;
  /** Epoch ms the response ended. */
  endAt?: number | undefined;
};

export type CspViolation = {
  /** The effective directive, e.g. `style-src-attr`. */
  directive: string;
  violatedDirective: string;
  /** `inline`, `eval`, or the blocked URL with secret query values redacted. */
  blocked: string;
  /** The offending element's selector within its frame. */
  element?: string | undefined;
  /** The owner iframe's selector, for violations inside a child frame. */
  frame?: string | undefined;
  sample?: string | undefined;
  sourceFile?: string | undefined;
  lineNumber?: number | undefined;
  columnNumber?: number | undefined;
  documentUrl: string;
};

export type TupleCapture = {
  ok: true;
  probeMs?: number | undefined;
  status: number | null;
  /** Final URL of the navigation's document response (after redirects); the URL `status` describes. */
  documentUrl?: string | undefined;
  dom: string;
  screenshot: Buffer;
  /** How `screenshot` was taken; absent when a reused shot carried none. */
  screenshotGeometry?: ScreenshotGeometry | undefined;
  /**
   * Pending-phase screenshots, written as `pending-<stepIndex>.png`, and
   * rest screenshots as `pending-<stepIndex>-rest.png`.
   */
  pendingScreenshots?: PendingScreenshot[] | undefined;
  /** Text-setting screenshots, written as `text-spacing.png` / `text-resize.png`. */
  textSettingScreenshots?: TextSettingScreenshot[] | undefined;
  console: ConsoleRecord[];
  /** True when capture recorded request provenance for network console records. */
  consoleProvenance?: boolean | undefined;
  axe: unknown;
  observations?: ObservationArtifact | undefined;
  /** Action timelines; written to timelines.json, never into observations. */
  timelines?: ActionTimelineArtifact | undefined;
  filmstrips?: import("./filmstrips.js").FilmstripCapture | undefined;
  mismatches: ExpectationMismatch[];
  startedAt: string;
  endedAt: string;
  /** A development-server sign seen on the page; absent when none or not checked. */
  devServer?: import("./dev-server.js").DevServerSign | undefined;
  /** A design board's control facts, when the tuple asked for them. */
  designControls?: import("../design/controls.js").DesignControls | undefined;
};

export type TupleFailureStage =
  | "launch"
  | "window"
  | "navigation"
  | "state"
  | "step"
  | "expectation"
  | "observations"
  | "dom"
  | "axe"
  | "screenshot"
  | "console"
  | "state-budget"
  | "run-budget"
  /** Idiom itself threw while capturing or probing the state: unjudged. */
  | "errored";

export type TimeoutDiagnostic = {
  kind: "navigation" | "readiness";
  timeoutMs: number;
};
export type AttemptTimeouts = {
  navigation: number;
  readiness: number;
  quiet: number;
};

export type TupleFailure = {
  timeout?: TimeoutDiagnostic | undefined;
  ok: false;
  probeMs?: number | undefined;
  stage: TupleFailureStage;
  message: string;
  status?: number | null | undefined;
  /** Final URL of the navigation's document response (after redirects); the URL `status` describes. */
  documentUrl?: string | undefined;
  dom?: string | undefined;
  screenshot?: Buffer | undefined;
  screenshotGeometry?: ScreenshotGeometry | undefined;
  pendingScreenshots?: PendingScreenshot[] | undefined;
  console: ConsoleRecord[];
  consoleProvenance?: boolean | undefined;
  axe?: unknown;
  observations?: ObservationArtifact | undefined;
  timelines?: ActionTimelineArtifact | undefined;
  filmstrips?: import("./filmstrips.js").FilmstripCapture | undefined;
  mismatches: ExpectationMismatch[];
  startedAt: string;
  endedAt: string;
};

export type TupleResult = TupleCapture | TupleFailure;

/**
 * A pending phase's screenshot: the step it held and the PNG bytes. `kind`
 * "rest" is the page just before the step, the phase's before-evidence.
 */
export type PendingScreenshot = {
  stepIndex: number;
  screenshot: Buffer;
  kind?: "rest" | undefined;
};

/** A text-setting pass's screenshot: the setting and the PNG bytes. */
export type TextSettingScreenshot = {
  setting: import("../checks/types.js").TextSetting;
  screenshot: Buffer;
};

type Spilled = import("./spill.js").Spilled;
type ParkedPendingScreenshot = {
  stepIndex: number;
  screenshot: Buffer | Spilled;
  kind?: "rest" | undefined;
};
type ParkedTextSettingScreenshot = {
  setting: import("../checks/types.js").TextSetting;
  screenshot: Buffer | Spilled;
};
type ParkedCapture = Omit<
  TupleCapture,
  "dom" | "screenshot" | "pendingScreenshots" | "textSettingScreenshots"
> & {
  dom: string | Spilled;
  screenshot: Buffer | Spilled;
  pendingScreenshots?: ParkedPendingScreenshot[] | undefined;
  textSettingScreenshots?: ParkedTextSettingScreenshot[] | undefined;
};
type ParkedFailure = Omit<
  TupleFailure,
  "dom" | "screenshot" | "pendingScreenshots"
> & {
  dom?: string | Spilled | undefined;
  screenshot?: Buffer | Spilled | undefined;
  pendingScreenshots?: ParkedPendingScreenshot[] | undefined;
};

/**
 * A tuple result capture retains until its run ends: the screenshot, DOM and
 * axe results may be parked on disk (`./spill.ts`) once the tuple settles.
 * `axe` stays `unknown`; test it with `isSpilled` before reading.
 */
export type RetainedResult = ParkedCapture | ParkedFailure;

type ParkedEvidence<T> = T extends unknown
  ? Omit<T, "observations" | "timelines"> & {
      observations?: ObservationArtifact | Spilled | undefined;
      timelines?: ActionTimelineArtifact | Spilled | undefined;
    }
  : never;

/**
 * A retained result whose observations and timelines may also be parked
 * (`TupleSpill.parkEvidence`). Load them (`TupleSpill.loadEvidence`) before
 * reading either field.
 */
export type ParkedResult = ParkedEvidence<RetainedResult>;

export type FilmstripRequest = CaptureTupleSelection & {
  identity: import("../checks/filmstrip-schema.js").FilmstripIdentity;
  offsetsMs: number[];
};

export type BrowserTuple = CaptureHooks & {
  timeoutFactor?: number | undefined;
  timeouts?: Partial<AttemptTimeouts> | undefined;
  filmstripBudget?: import("./filmstrips.js").FilmstripBudget | undefined;
  filmstripRequests?: FilmstripRequest[] | undefined;
  designReference?: import("../design/source.js").DesignSource | undefined;
  /** Run on the design page after navigation; separate from the state's steps. */
  designSteps?: import("../schemas/web-step.js").WebStep[] | undefined;
  /** Read the board's control facts (`idiom design show`). */
  designControls?: true | undefined;
  shell?: string | undefined;
  /** Reuse an equal-layout screenshot while collecting this tuple's own evidence. */
  reuseScreenshot?: Buffer | undefined;
  reuseScreenshotGeometry?: ScreenshotGeometry | undefined;
  invariants?: EffectiveInvariant[] | undefined;
  /** Decided brief assertion selectors for this state, resolved as marks. */
  briefSelectors?: string[] | undefined;
  /** Approved-control targets to fingerprint in this state (`approvedLooks`). */
  approvedLookTargets?:
    | import("../approved/schema.js").ApprovedLookTarget[]
    | undefined;
  /** Discover every approvable control (`idiom approve --all`). */
  approveAll?: boolean | undefined;
  project: Project;
  state: FlowState;
  viewport: SelectedViewport;
  colorScheme?: SelectedColorScheme | undefined;
  navigationUrl: string;
  /**
   * A Playwright-sourced state's tuples in this run, all captured from one
   * run of its test. Absent outside a first capture attempt.
   */
  sourceBatch?:
    | Array<{ viewport: SelectedViewport; colorScheme: SelectedColorScheme }>
    | undefined;
  /** Absolute path of a Playwright storage state loaded into the context. */
  storageState?: string | undefined;
  /** Flow `target.loginUrl`: landing on it means the session expired. */
  loginUrl?: string | undefined;
  /** Flow-resolved `hideWebdriver`; falls back to `capture.hideWebdriver`. */
  hideWebdriver?: boolean | undefined;
  /** Flow `explicitDismiss`: modals the dismissal probe does not click outside. */
  explicitDismiss?: string[] | undefined;
  health?: import("./web-steps.js").ResolvedWebHealth | undefined;
  tokens?: TokenDeclarations | undefined;
  /** Component sizes inferred from DESIGN.md, resolved to selectors in observe. */
  designComponents?: InferredComponent[] | undefined;
  probe?: boolean | undefined;
  enumerateProbe?: boolean | undefined;
  probeBudget?: import("./probe-budget.js").ProbeBudgetLease | undefined;
  /** No flow target (`flowBudgetMs: 0`): per-state time fractions are off. */
  probeUnbounded?: boolean | undefined;
  /** The build gate's changed region for this tuple (`idiom check --gate`). */
  probeRegion?: import("./probe.js").ProbeRegion | undefined;
  /**
   * Flow-scoped probe results: a control already probed at an earlier state
   * is reused instead of clicked again.
   */
  failureReplays?: string[] | undefined;
  probeLedger?: import("./probe-ledger.js").ProbeLedger | undefined;
  /** Flow-scoped held replays of web steps: each is replayed once per flow. */
  replayLedger?: import("./replay-ledger.js").ReplayLedger | undefined;
  /**
   * `third-party`: arbitrary URLs (quick review). Only safe-method requests,
   * no cross-origin top-level navigation, no submission or permission
   * prompts; the probe artifact carries a `safety` ledger.
   */
  probeSafety?: "third-party" | undefined;
  /**
   * One wall-clock allowance for the focus sweep and the click probe
   * together, overriding `checks.probe.stateTimeoutMs` for this tuple. The
   * sweep may use at most a third of it.
   */
  probePageBudgetMs?: number | undefined;
  /** A published flow's tuple: record images and failed image requests. */
  published?: boolean | undefined;
  /** A stress profile's tuple: how its worst case is produced. */
  stress?:
    | {
        profile: import("../schemas/project.js").StressProfile;
        injection: import("../stress/select.js").StressInjection;
      }
    | undefined;
};

export interface BrowserSession {
  readonly version: string;
  /** Supports capture(enumerateProbe): return read-only probe candidates. */
  readonly planProbes?: boolean;
  capture(tuple: BrowserTuple): Promise<TupleResult>;
  /**
   * Reach a tuple's state in a throwaway page and return a layout signature:
   * the rounded rects of every element each selector matches. Undefined when
   * the state cannot be reached; such a tuple is captured normally.
   */
  measure?(
    tuple: BrowserTuple,
    selectors: string[],
  ): Promise<string | undefined>;
  close(): Promise<void>;
}

export type BrowserLauncher = (
  options?: CaptureHooks & {
    /** The Idiom project's directory: where a Playwright-sourced state's test runs. */
    projectDirectory?: string | undefined;
  },
) => Promise<BrowserSession>;

export type ElectronTuple = CaptureHooks & {
  shell?: string | undefined;
  invariants?: EffectiveInvariant[] | undefined;
  /** Decided brief assertion selectors for this state, resolved as marks. */
  briefSelectors?: string[] | undefined;
  /** Approved-control targets to fingerprint in this state (`approvedLooks`). */
  approvedLookTargets?:
    | import("../approved/schema.js").ApprovedLookTarget[]
    | undefined;
  /** Discover every approvable control (`idiom approve --all`). */
  approveAll?: boolean | undefined;
  project: Project;
  state: ElectronFlowState;
  viewport: SelectedViewport;
  colorScheme?: SelectedColorScheme | undefined;
  tokens?: TokenDeclarations | undefined;
};

export type ElectronCaptureResult = {
  result: TupleResult;
  version: string;
};

export interface ElectronSession {
  readonly effectiveEnvironment: NodeJS.ProcessEnv;
  capture(tuple: ElectronTuple): Promise<ElectronCaptureResult>;
  close(): Promise<void>;
}

export type ElectronLauncher = (
  options: CaptureHooks & {
    projectDirectory: string;
    flow: ElectronFlow;
    dataDirectory: string;
    inheritedEnvironment: NodeJS.ProcessEnv;
  },
) => Promise<ElectronSession>;

export type CaptureCounts = {
  passed: number;
  failed: number;
  total: number;
};

export type CaptureRunResult = {
  scope?: import("./run-record.js").RunRecord | undefined;
  timings?: import("./timings.js").RunTimings | undefined;
  build?: ProductionBuild | undefined;
  reportPath: string;
  runDirectory: string;
  counts: CaptureCounts;
};

export type CaptureActivity = {
  state: string;
  viewport: string;
  colorScheme: string;
  step: string;
};
export type ProbeProgress = {
  state?: string | undefined;
  viewport?: string | undefined;
  colorScheme?: string | undefined;
  completed: number;
  selector: string;
  phase: string;
};
export type CaptureHooks = {
  signal?: AbortSignal | undefined;
  onActivity?: ((step: string) => void) | undefined;
  onProbeProgress?: ((event: ProbeProgress) => void) | undefined;
  /** One-line notices (the browser self-install); stderr when unset. */
  onNotice?: ((line: string) => void) | undefined;
};
