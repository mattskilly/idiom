import {
  captureTupleKey,
  expectedCaptureTupleKeys,
  selectColorSchemes,
  selectViewports,
} from "../capture/resolve.js";
import type { RunRecord } from "../capture/run-record.js";
import type { Coordinate } from "../capture/scope.js";
import type { CaptureTupleSelection } from "../capture/types.js";
import type {
  CheckTuple,
  ObservationArtifact,
  ProbeArtifact,
  ProbeResult,
} from "../checks/types.js";
import {
  type AssumedContent,
  assumedContentLines,
  computeAssumedContent,
} from "../coverage/assumed-content.js";
import {
  type BriefCoverage,
  briefCoverageLines,
  computeBriefCoverage,
} from "../coverage/briefs.js";
import type { DesignCoverage } from "../coverage/design.js";
import {
  computeDisclosureCoverage,
  type DisclosureCoverage,
  disclosureCoverageLines,
} from "../coverage/disclosures.js";
import {
  computeEmptyContainerCoverage,
  type EmptyContainerCoverage,
  emptyContainerCoverageLines,
} from "../coverage/empty-containers.js";
import {
  computeProbeCoverage,
  PROBE_DEPENDENT_RULES,
  type ProbeCoverage,
  type ProbeRetry,
  probeCoverageLines,
  probeNotJudgedFix,
  probeNotJudgedLine,
  probeReachZero,
  probeRetryLine,
} from "../coverage/probe.js";
import {
  type FlowStateCoverage,
  stateCoverageLine,
} from "../coverage/states.js";
import { describeSkip } from "../gate/render.js";
import {
  type QuickInteraction,
  renderInteractionSentences,
} from "../quick/interaction.js";
import { type Flow, stateChainLabel } from "../schemas/flow.js";
import type { Project } from "../schemas/project.js";
import { escapeHtml } from "./html.js";

export type ReportCoverage = {
  runDiagnostics?: string[] | undefined;
  verdict?: "deferred" | undefined;
  flow: string;
  purpose: string;
  declaredStateCount: number;
  states: string[];
  /** Display labels for states reached from another state, by id. */
  stateLabels?: Record<string, string> | undefined;
  viewports: Array<{ name: string; width: number; height: number }>;
  colorSchemes: Array<"light" | "dark">;
  selectedTuples: number;
  skippedTuples?: number | undefined;
  failedTuples?: Coordinate[] | undefined;
  unresolvedTuples?: Coordinate[] | undefined;
  omittedStates?: string[] | undefined;
  omittedViewports?: string[] | undefined;
  omittedSchemes?: string[] | undefined;
  successfulTuples: number;
  commits: Array<{ label: string; value: string }>;
  limitations: string[];
  surfaceCoverage?: SurfaceCoverage | undefined;
  /** Quick review only: what the interaction probe did on each page. */
  interaction?: QuickInteraction | undefined;
  /** Flow review only: which dimensions each state was observed in. */
  stateCoverage?: FlowStateCoverage | undefined;
  /** Flow review only: how many states were compared with a design. */
  designCoverage?: DesignCoverage | undefined;
  /** Flow review only: how much of each probed state the probe exercised. */
  probeCoverage?: ProbeCoverage | undefined;
  /** This run retried a first capture whose probe reached nothing under host load. */
  probeRetry?: ProbeRetry | undefined;
  /** `idiom check --gate`: the plan the run used and the work it skipped. */
  gate?: import("../gate/types.js").GateReportSection | undefined;
  /** Flow review with a probe: disclosures nothing opened. */
  disclosureCoverage?: DisclosureCoverage | undefined;
  /** Repeated-content containers seen; absent for older captures or when there are none. */
  emptyContainerCoverage?: EmptyContainerCoverage | undefined;
  /** Elements marked data-assumed; absent when none (or older captures). */
  assumedContent?: AssumedContent[] | undefined;
  /** Decided design briefs relevant to the flow; absent when there are none. */
  briefCoverage?: BriefCoverage | undefined;
};

export type SurfaceCoverageEntry = {
  id: string;
  name: string;
  flows: string[];
};

export type SurfaceCoverage = {
  judged: SurfaceCoverageEntry[];
  governedNotJudged: SurfaceCoverageEntry[];
  ungoverned: SurfaceCoverageEntry[];
};

export function resolveSurfaceCoverage(options: {
  project: Project;
  currentFlow: Flow;
  allFlows: Flow[];
}): SurfaceCoverage | undefined {
  if (options.project.surfaces.length === 0) return undefined;
  const flowsBySurface = new Map<string, string[]>();
  for (const flow of options.allFlows) {
    if (flow.surface === undefined) continue;
    flowsBySurface.set(flow.surface, [
      ...(flowsBySurface.get(flow.surface) ?? []),
      flow.id,
    ]);
  }
  const result: SurfaceCoverage = {
    judged: [],
    governedNotJudged: [],
    ungoverned: [],
  };
  for (const surface of options.project.surfaces) {
    const flows = [...new Set(flowsBySurface.get(surface.id) ?? [])].sort();
    const entry = { ...surface, flows };
    if (flows.includes(options.currentFlow.id)) result.judged.push(entry);
    else if (flows.length > 0) result.governedNotJudged.push(entry);
    else result.ungoverned.push(entry);
  }
  return result;
}

type CoverageTuple = Pick<
  CheckTuple,
  | "state"
  | "viewport"
  | "colorScheme"
  | "failure"
  | "mismatches"
  | "layoutRepresentative"
  | "observations"
  | "timelines"
  | "screenshotGeometry"
>;

/**
 * The part of a tuple's observations `buildReviewCoverage` reads when called
 * without `interaction`, `stateCoverage` or `briefs` (capture's call): what
 * the readers below, `computeProbeCoverage`, `computeDisclosureCoverage`,
 * `computeEmptyContainerCoverage`, `computeAssumedContent` and
 * `runDiagnosticLines` read, with the heavy arrays cut to the lengths they
 * test. Capture folds one slice per tuple instead of holding every tuple's
 * observations. A new reader of another field must keep it here.
 */
export function coverageObservations(
  observations: ObservationArtifact | undefined,
): ObservationArtifact | undefined {
  if (observations?.version !== 2) return observations;
  const probe = observations.probe;
  return {
    version: 2,
    screenshot: observations.screenshot,
    components: observations.components,
    disclosures: observations.disclosures,
    repeatedContainers: observations.repeatedContainers,
    assumedContent: observations.assumedContent,
    focusFramesNotJudged: observations.focusFramesNotJudged,
    // Read only as `elements.length > 0`.
    elements: observations.elements?.slice(0, 1),
    ...(probe === undefined
      ? {}
      : {
          probe: {
            status: probe.status,
            stateReachTimeout: probe.stateReachTimeout,
            slowdown: probe.slowdown,
            results: probe.results.map(
              (result) =>
                ({
                  status: result.status,
                  skipped: result.skipped,
                  reusedFrom: result.reusedFrom,
                  dismissal: result.dismissal,
                  selector: result.selector,
                  // Read only as `effects.length > 0`.
                  effects: result.effects.slice(0, 1),
                }) as ProbeResult,
            ),
          } as ProbeArtifact,
        }),
  } as ObservationArtifact;
}

function tupleSucceeded(tuple: CoverageTuple): boolean {
  return tuple.failure === undefined && tuple.mismatches.length === 0;
}

/**
 * At most one Limitations line for the flow whose tuples it is given (coverage
 * is built per flow, so that is one line per flow): the cross-origin iframes
 * the focus sweep skipped, de-duplicated by frame selector, each named with
 * the first state it was seen in.
 */
function focusFrameLimitations(tuples: CoverageTuple[]): string[] {
  const frames = new Map<string, { origin: string; state: string }>();
  for (const tuple of tuples.filter(tupleSucceeded)) {
    if (tuple.observations?.version !== 2) continue;
    for (const frame of tuple.observations.focusFramesNotJudged ?? [])
      if (!frames.has(frame.selector))
        frames.set(frame.selector, {
          origin: frame.origin,
          state: tuple.state,
        });
  }
  if (frames.size === 0) return [];
  const list = [...frames.entries()]
    .map(
      ([selector, { origin, state }]) =>
        `${selector} (${origin}, state ${state})`,
    )
    .join("; ");
  return [
    `The focus sweep did not judge controls inside ${frames.size} cross-origin iframe${frames.size === 1 ? "" : "s"}: ${list}; focus-visible, keyboard-trap and focus-obscured do not cover them.`,
  ];
}

/** One line per DESIGN.md-inferred component: what it matched, or that it didn't. */
function inferredComponentLimitations(tuples: CoverageTuple[]): string[] {
  const groups = new Map<
    string,
    {
      name: string;
      source: string;
      selectors: Set<string>;
      elements: number;
      captures: number;
    }
  >();
  for (const tuple of tuples.filter(tupleSucceeded)) {
    if (tuple.observations?.version !== 2) continue;
    for (const component of tuple.observations.components ?? []) {
      if (component.inferred === undefined) continue;
      const key = `${component.name}\u0000${component.inferred.source}`;
      const group = groups.get(key) ?? {
        name: component.name,
        source: component.inferred.source,
        selectors: new Set<string>(),
        elements: 0,
        captures: 0,
      };
      groups.set(key, group);
      if (component.unresolved === true || component.rects.length === 0)
        continue;
      group.selectors.add(component.selector);
      group.elements += component.rects.length;
      group.captures += 1;
    }
  }
  return [...groups.values()].map((group) =>
    group.selectors.size === 0
      ? `Component "${group.name}" inferred from ${group.source} was not matched by any class or aria-label words in capture; it was not checked.`
      : `Component "${group.name}" inferred from ${group.source}, matched ${[...group.selectors].join("; ")} (${group.elements} element${group.elements === 1 ? "" : "s"} across ${group.captures} capture${group.captures === 1 ? "" : "s"}); explicit checks.components overrides it.`,
  );
}

function markdownText(value: string): string {
  return value
    .replace(/([\\`|[\]*_#])/g, "\\$1")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/\r\n?|\n/g, "<br>");
}

function collapsedLimitations(
  keys: string[] = [],
  retainedCount = 0,
): string[] {
  return [
    ...(retainedCount === 0
      ? []
      : [
          `${retainedCount} combination layout screenshots were collapsed as layout-identical; every combination retains independent deterministic evidence.`,
        ]),
    ...(keys.length === 0
      ? []
      : [
          `${keys.length} legacy combination tuples were collapsed without per-combination evidence; their deterministic checks are unavailable. Recapture the flow to check every combination.`,
        ]),
  ];
}

/** `{ versions: "versions from empty" }` for the flow's chained states. */
function chainedStateLabels(
  flow: Flow,
  states: string[],
): { stateLabels?: Record<string, string> } {
  const labels = Object.fromEntries(
    flow.states.flatMap((state) =>
      "reachedFrom" in state &&
      state.reachedFrom !== undefined &&
      states.includes(state.id)
        ? [[state.id, stateChainLabel(state)]]
        : [],
    ),
  );
  return Object.keys(labels).length === 0 ? {} : { stateLabels: labels };
}

export function buildReviewCoverage(options: {
  record?: RunRecord | undefined;
  flow: Flow;
  project: Project;
  collapsedTupleKeys?: string[] | undefined;
  allFlows?: Flow[] | undefined;
  tuples: CoverageTuple[];
  commit: string;
  interaction?: QuickInteraction | undefined;
  stateCoverage?: FlowStateCoverage | undefined;
  /** Decided briefs, as the checks judged them. */
  briefs?: import("../brief/assertions.js").BriefCheck[] | undefined;
}): ReportCoverage {
  const record = options.record;
  const states = record
    ? [...new Set(record.selected.map((tuple) => tuple.state))]
    : options.flow.states.map((state) => state.id);
  const viewports = record
    ? record.viewports.filter(
        (v) =>
          v.stress === undefined &&
          record.selected.some((tuple) => tuple.viewport === v.name),
      )
    : selectViewports(options.project, options.flow);
  const colorSchemes = record
    ? [...new Set(record.selected.map((tuple) => tuple.colorScheme))]
    : selectColorSchemes(options.project, options.flow);
  const expectedKeys = new Set(
    record
      ? record.selected
          .map(captureTupleKey)
          .filter((key) => !(options.collapsedTupleKeys ?? []).includes(key))
      : expectedCaptureTupleKeys({
          project: options.project,
          flow: options.flow,
          collapsed: options.collapsedTupleKeys,
        }),
  );
  const successfulKeys = new Set(
    options.tuples.flatMap((tuple) => {
      const key = captureTupleKey({
        state: tuple.state,
        viewport: tuple.viewport,
        colorScheme: tuple.colorScheme ?? options.project.capture.colorScheme,
      });
      return expectedKeys.has(key) && tupleSucceeded(tuple) ? [key] : [];
    }),
  );
  const narrowedViewports = record
    ? []
    : options.project.viewports
        .filter(
          (viewport) => !viewports.some(({ name }) => name === viewport.name),
        )
        .map(({ name }) => name);
  const narrowedSchemes = record
    ? []
    : options.project.colorSchemes.filter(
        (scheme) => !colorSchemes.includes(scheme),
      );
  const skippedTuples = record
    ? record.declared.length - record.selected.length
    : 0;
  const omittedStates = record
    ? [...new Set(record.declared.map((tuple) => tuple.state))].filter(
        (state) => !states.includes(state),
      )
    : [];
  const omittedViewports = record
    ? [...new Set(record.declared.map((tuple) => tuple.viewport))].filter(
        (name) => !viewports.some((v) => v.name === name),
      )
    : [];
  const omittedSchemes = record
    ? [...new Set(record.declared.map((tuple) => tuple.colorScheme))].filter(
        (scheme) => !colorSchemes.includes(scheme),
      )
    : [];
  const successfulCount = successfulKeys.size;
  const byKey = new Map(
    options.tuples.map((tuple) => [
      captureTupleKey({
        ...tuple,
        colorScheme: tuple.colorScheme ?? options.project.capture.colorScheme,
      }),
      tuple,
    ]),
  );
  const unresolvedTuples = (record?.selected ?? []).filter((coordinate) => {
    const tuple = byKey.get(captureTupleKey(coordinate));
    return !tuple || tuple.failure?.stage === "url-resolution";
  });
  const failedTuples = (record?.selected ?? []).filter((coordinate) => {
    const tuple = byKey.get(captureTupleKey(coordinate));
    return (
      tuple &&
      !tupleSucceeded(tuple) &&
      tuple.failure?.stage !== "url-resolution"
    );
  });
  const limitations = [
    ...(record
      ? [
          `${failedTuples.length} selected captures failed; ${unresolvedTuples.length} selected coordinates are unresolved.`,
          `${skippedTuples} declared tuples intentionally skipped. Omitted states: ${omittedStates.join(", ") || "none"}; viewports: ${omittedViewports.join(", ") || "none"}; colour schemes: ${omittedSchemes.join(", ") || "none"}.`,
          `Interaction probe policy: ${record.probe.policy}; ${record.probe.executed.length} of ${record.probe.intended.length} designated coordinates executed.${record.probe.policy === "once-per-state" ? " Sibling coordinates have no probe evidence under this policy." : " Probe evidence belongs only to its executed coordinate."}${record.probe.fallback ? " Light was excluded; the first selected scheme was used." : ""}${record.probe.policy === "unsupported" ? " Interaction probing is unavailable for Electron." : ""}`,
        ]
      : []),
    ...collapsedLimitations(
      options.collapsedTupleKeys,
      options.tuples.filter((tuple) => tuple.layoutRepresentative !== undefined)
        .length,
    ),
    `This review covers only flow ${options.flow.id} and the states, viewports, and colour schemes listed above.`,
    ...(narrowedViewports.length === 0
      ? []
      : [
          `The flow excludes project viewport${narrowedViewports.length === 1 ? "" : "s"}: ${narrowedViewports.join(", ")}.`,
        ]),
    ...(narrowedSchemes.length === 0
      ? []
      : [
          `The flow excludes project colour scheme${narrowedSchemes.length === 1 ? "" : "s"}: ${narrowedSchemes.join(", ")}.`,
        ]),
    ...(successfulCount === expectedKeys.size
      ? []
      : [
          `${expectedKeys.size - successfulCount} selected tuple${expectedKeys.size - successfulKeys.size === 1 ? " was" : "s were"} not successfully captured and are not covered.`,
        ]),
    ...inferredComponentLimitations(options.tuples),
    ...focusFrameLimitations(options.tuples),
  ];
  const surfaceCoverage = resolveSurfaceCoverage({
    project: options.project,
    currentFlow: options.flow,
    allFlows: options.allFlows ?? [options.flow],
  });
  // Quick review reports its probe in its own Interaction section.
  const probeCoverage =
    options.interaction === undefined
      ? computeProbeCoverage({
          tuples: options.tuples,
          flowBudgetMs: record?.probe.flowBudgetMs,
          intended: record?.probe.intended,
        })
      : undefined;
  const stateLabels = Object.fromEntries(
    options.flow.states.map((state) => [state.id, stateChainLabel(state)]),
  );
  const disclosureCoverage =
    probeCoverage === undefined
      ? undefined
      : computeDisclosureCoverage(
          options.tuples.filter(tupleSucceeded),
          stateLabels,
        );
  // Not gated on the probe; older captures and pages without lists omit it.
  const containers = computeEmptyContainerCoverage(
    options.tuples.filter(tupleSucceeded),
    stateLabels,
  );
  const emptyContainerCoverage =
    containers.status === "ran" && containers.total > 0
      ? containers
      : undefined;
  const assumed = computeAssumedContent(
    options.tuples.filter(tupleSucceeded),
    stateLabels,
  );
  const assumedContent =
    assumed !== undefined && assumed.length > 0 ? assumed : undefined;
  const briefs =
    options.briefs === undefined
      ? undefined
      : computeBriefCoverage(
          options.tuples.filter(tupleSucceeded),
          options.briefs,
          options.flow.id,
        );
  const briefCoverage =
    briefs !== undefined && briefs.entries.length > 0 ? briefs : undefined;
  return {
    flow: options.flow.id,
    ...((record?.deferredTuples?.length ?? 0) > 0 ||
    (record?.budgetTuples?.length ?? 0) > 0
      ? { verdict: "deferred" as const }
      : {}),
    runDiagnostics: runDiagnosticLines(record, options.tuples),
    purpose: "Declared review coverage",
    declaredStateCount: record
      ? new Set(record.declared.map((tuple) => tuple.state)).size
      : options.flow.states.length,
    states,
    skippedTuples,
    failedTuples,
    unresolvedTuples,
    omittedStates,
    omittedViewports,
    omittedSchemes,
    ...chainedStateLabels(options.flow, states),
    viewports,
    colorSchemes,
    selectedTuples: expectedKeys.size,
    successfulTuples: successfulCount,
    commits: [{ label: "Captured commit", value: options.commit }],
    limitations,
    ...(surfaceCoverage === undefined ? {} : { surfaceCoverage }),
    ...(options.interaction === undefined
      ? {}
      : { interaction: options.interaction }),
    ...(options.stateCoverage === undefined
      ? {}
      : { stateCoverage: options.stateCoverage }),
    ...(probeCoverage === undefined ? {} : { probeCoverage }),
    ...(disclosureCoverage === undefined ? {} : { disclosureCoverage }),
    ...(emptyContainerCoverage === undefined ? {} : { emptyContainerCoverage }),
    ...(assumedContent === undefined ? {} : { assumedContent }),
    ...(briefCoverage === undefined ? {} : { briefCoverage }),
  };
}

export function buildVerificationCoverage(options: {
  contractCoverage?: boolean | undefined;
  flow: Flow;
  project: Project;
  collapsedTupleKeys?: string[] | undefined;
  tuples: CaptureTupleSelection[];
  successfulTuples: number;
  baselineCommit?: string | undefined;
  currentCommit?: string | undefined;
}): ReportCoverage {
  const collapsed = new Set(options.collapsedTupleKeys);
  const tuples = options.tuples.filter(
    (tuple) =>
      !collapsed.has(
        captureTupleKey({
          state: tuple.state,
          viewport: tuple.viewport,
          colorScheme: tuple.colorScheme ?? options.project.capture.colorScheme,
        }),
      ),
  );
  const selectedStates = options.flow.states
    .map(({ id }) => id)
    .filter((state) => tuples.some((tuple) => tuple.state === state));
  const selectedViewportNames = new Set(tuples.map(({ viewport }) => viewport));
  const viewports = selectViewports(options.project, options.flow).filter(
    ({ name }) => selectedViewportNames.has(name),
  );
  const selectedSchemes = new Set(
    tuples.map(
      (tuple) => tuple.colorScheme ?? options.project.capture.colorScheme,
    ),
  );
  const colorSchemes = selectColorSchemes(options.project, options.flow).filter(
    (scheme) => selectedSchemes.has(scheme),
  );
  const fullGridCount = expectedCaptureTupleKeys({
    collapsed: options.collapsedTupleKeys,
    project: options.project,
    flow: options.flow,
  }).length;
  const fullGrid = tuples.length > 0 && tuples.length === fullGridCount;
  const noTuples = tuples.length === 0;
  return {
    flow: options.flow.id,
    purpose: options.contractCoverage
      ? "Full declared grid selected for interaction-contract verification"
      : noTuples
        ? "No finding verification coverage"
        : fullGrid
          ? "Full declared grid selected for finding verification"
          : "Finding-scoped verification coverage",
    declaredStateCount: options.flow.states.length,
    states: selectedStates,
    ...chainedStateLabels(options.flow, selectedStates),
    viewports,
    colorSchemes,
    selectedTuples: tuples.length,
    successfulTuples: options.successfulTuples,
    commits: [
      {
        label: "Historical baseline commit",
        value: options.baselineCommit ?? "not captured",
      },
      {
        label: "Current recapture commit",
        value: options.currentCommit ?? "not captured",
      },
    ],
    limitations: noTuples
      ? [
          "No findings were embedded, so zero states or tuples were exercised and no commit identity was captured.",
          "This result is not a fresh review of the flow.",
        ]
      : [
          ...collapsedLimitations(options.collapsedTupleKeys),
          options.contractCoverage
            ? "Interaction inventories cover selected tuples; finding calibration and attachments retain embedded-finding scope. This is not a fresh whole-flow review."
            : fullGrid
              ? "The full declared tuple grid was selected only as evidence for the embedded findings; this is not a fresh whole-flow review."
              : "Only tuples selected by the embedded findings were rechecked; this is not a fresh whole-flow review.",
          ...(options.successfulTuples === tuples.length
            ? []
            : [
                `${tuples.length - options.successfulTuples} selected tuple${tuples.length - options.successfulTuples === 1 ? " was" : "s were"} not successfully recaptured and are not covered.`,
              ]),
        ],
  };
}

export function renderCoverageMarkdown(
  coverage: ReportCoverage,
  includeDiagnostics = true,
): string {
  const states =
    coverage.states.length === 0
      ? "none"
      : coverage.states
          .map((state) => markdownText(coverage.stateLabels?.[state] ?? state))
          .join(", ");
  const viewports =
    coverage.viewports.length === 0
      ? "none"
      : coverage.viewports
          .map(
            ({ name, width, height }) =>
              `${markdownText(name)} (${width}×${height})`,
          )
          .join(", ");
  const schemes =
    coverage.colorSchemes.length === 0
      ? "none"
      : coverage.colorSchemes.map(markdownText).join(", ");
  const surfaceLines =
    coverage.surfaceCoverage === undefined
      ? []
      : [
          "### Project surfaces",
          "",
          ...renderSurfaceGroupMarkdown(
            "Judged in this review",
            coverage.surfaceCoverage.judged,
          ),
          ...renderSurfaceGroupMarkdown(
            "Governed by another flow, not judged here",
            coverage.surfaceCoverage.governedNotJudged,
          ),
          ...renderSurfaceGroupMarkdown(
            "Ungoverned (no flow captures this surface)",
            coverage.surfaceCoverage.ungoverned,
          ),
        ];
  return [
    "## Coverage and limits",
    "",
    markdownText(coverage.purpose),
    ...(includeDiagnostics ? (coverage.runDiagnostics ?? []) : []).map(
      markdownText,
    ),
    "",
    `- Flow: ${markdownText(coverage.flow)}`,
    `- States: ${coverage.states.length} of ${coverage.declaredStateCount} declared (${states})`,
    `- Viewports: ${viewports}`,
    `- Colour schemes: ${schemes}`,
    `- Successful tuples: ${coverage.successfulTuples} of ${coverage.selectedTuples} selected`,
    ...(coverage.stateCoverage === undefined
      ? []
      : [`- ${markdownText(stateCoverageLine(coverage.stateCoverage))}`]),
    ...coverage.commits.map(
      ({ label, value }) =>
        `- ${markdownText(label)}: \`${markdownText(value)}\``,
    ),
    "",
    ...surfaceLines,
    ...(coverage.interaction === undefined
      ? []
      : [
          "### Interaction",
          "",
          ...renderInteractionSentences(coverage.interaction).map((sentence) =>
            coverage.interaction?.status === "probed" &&
            coverage.interaction.pages.length > 1
              ? `- ${markdownText(sentence)}`
              : markdownText(sentence),
          ),
          "",
        ]),
    ...probeCoverageMarkdown(coverage),
    ...gateMarkdown(coverage),
    ...disclosureCoverageMarkdown(coverage),
    ...emptyContainerCoverageMarkdown(coverage),
    ...assumedContentMarkdown(coverage),
    ...briefCoverageMarkdown(coverage),
    "Limitations:",
    "",
    ...coverage.limitations.map(
      (limitation) => `- ${markdownText(limitation)}`,
    ),
    "",
  ].join("\n");
}

/** Records the probe's idle-host retry on a run's coverage and diagnostics. */
export function withProbeRetry(
  coverage: ReportCoverage,
  retry: ProbeRetry | undefined,
): ReportCoverage {
  if (retry === undefined) return coverage;
  return {
    ...coverage,
    runDiagnostics: [...(coverage.runDiagnostics ?? []), probeRetryLine(retry)],
    probeRetry: retry,
  };
}

/**
 * A flow whose probe reached none of its candidates: the coverage gap, the
 * rules it left unjudged and the one fix line. Undefined otherwise.
 */
export function probeNotJudgedGap(
  coverage: Pick<ReportCoverage, "probeCoverage" | "probeRetry">,
): string | undefined {
  const reach = coverage.probeCoverage?.reach;
  if (!probeReachZero(reach)) return undefined;
  return `${probeNotJudgedLine(reach.candidates)} (${PROBE_DEPENDENT_RULES.join(", ")}, and rules on revealed states). Fix: ${probeNotJudgedFix(coverage.probeRetry)}`;
}

function probeCoverageMarkdown(coverage: ReportCoverage): string[] {
  if (coverage.probeCoverage === undefined) return [];
  const lines = probeCoverageLines(
    coverage.probeCoverage,
    coverage.stateLabels,
  );
  const gap = probeNotJudgedGap(coverage);
  return [
    "### Interaction probe",
    "",
    ...(gap === undefined
      ? []
      : [`**Coverage gap:** ${markdownText(gap)}`, ""]),
    ...(coverage.probeRetry === undefined
      ? []
      : [markdownText(probeRetryLine(coverage.probeRetry)), ""]),
    ...(lines.line === undefined ? [] : [markdownText(lines.line), ""]),
    markdownText(lines.header),
    "",
    ...lines.states.map((line) => `- ${markdownText(line)}`),
    "",
    ...(lines.warning === undefined
      ? []
      : [`**Warning:** ${markdownText(lines.warning)}`, ""]),
  ];
}

function gateLines(gate: NonNullable<ReportCoverage["gate"]>): string[] {
  return [
    ...(gate.coverageGap === undefined ? [] : [gate.coverageGap]),
    ...(gate.skippedWork.length
      ? gate.skippedWork.map(describeSkip)
      : ["Nothing was skipped to fit the budget."]),
  ];
}

function gateMarkdown(coverage: ReportCoverage): string[] {
  if (coverage.gate === undefined) return [];
  return [
    "### Build gate",
    "",
    markdownText(coverage.gate.plan),
    "",
    ...gateLines(coverage.gate).map((line) => `- ${markdownText(line)}`),
    "",
  ];
}

function gateHtml(coverage: ReportCoverage): string {
  if (coverage.gate === undefined) return "";
  return `<h3>Build gate</h3><p>${escapeHtml(coverage.gate.plan)}</p><ul>${gateLines(
    coverage.gate,
  )
    .map((line) => `<li>${escapeHtml(line)}</li>`)
    .join("")}</ul>`;
}

function disclosureCoverageMarkdown(coverage: ReportCoverage): string[] {
  if (coverage.disclosureCoverage === undefined) return [];
  const [head = "", ...rest] = disclosureCoverageLines(
    coverage.disclosureCoverage,
  );
  return [
    "### Disclosures",
    "",
    markdownText(head),
    ...(rest.length === 0
      ? []
      : ["", ...rest.map((line) => markdownText(line))]),
    "",
  ];
}

function briefCoverageMarkdown(coverage: ReportCoverage): string[] {
  if (coverage.briefCoverage === undefined) return [];
  const [head = "", ...rest] = briefCoverageLines(coverage.briefCoverage);
  return [
    "### Decided briefs",
    "",
    markdownText(head),
    "",
    ...rest.map((line) => markdownText(line)),
    "",
  ];
}

function briefCoverageHtml(coverage: ReportCoverage): string {
  if (coverage.briefCoverage === undefined) return "";
  const [head = "", ...rest] = briefCoverageLines(coverage.briefCoverage);
  const items: Array<{ line: string; nested: string[] }> = [];
  for (const line of rest)
    if (line.startsWith("  - ")) items.at(-1)?.nested.push(line.slice(4));
    else items.push({ line: line.slice(2), nested: [] });
  return `<h3>Decided briefs</h3><p>${escapeHtml(head)}</p><ul>${items
    .map(
      ({ line, nested }) =>
        `<li>${escapeHtml(line)}${nested.length === 0 ? "" : `<ul>${nested.map((entry) => `<li>${escapeHtml(entry)}</li>`).join("")}</ul>`}</li>`,
    )
    .join("")}</ul>`;
}

function disclosureCoverageHtml(coverage: ReportCoverage): string {
  if (coverage.disclosureCoverage === undefined) return "";
  const [head = "", ...rest] = disclosureCoverageLines(
    coverage.disclosureCoverage,
  );
  return `<h3>Disclosures</h3><p>${escapeHtml(head)}</p>${rest.length === 0 ? "" : `<ul>${rest.map((line) => `<li>${escapeHtml(line.replace(/^- /, ""))}</li>`).join("")}</ul>`}`;
}

function emptyContainerCoverageMarkdown(coverage: ReportCoverage): string[] {
  if (coverage.emptyContainerCoverage === undefined) return [];
  const [head = "", ...rest] = emptyContainerCoverageLines(
    coverage.emptyContainerCoverage,
  );
  return [
    "### Empty containers",
    "",
    markdownText(head),
    ...(rest.length === 0
      ? []
      : ["", ...rest.map((line) => markdownText(line))]),
    "",
  ];
}

function emptyContainerCoverageHtml(coverage: ReportCoverage): string {
  if (coverage.emptyContainerCoverage === undefined) return "";
  const [head = "", ...rest] = emptyContainerCoverageLines(
    coverage.emptyContainerCoverage,
  );
  return `<h3>Empty containers</h3><p>${escapeHtml(head)}</p>${rest.length === 0 ? "" : `<ul>${rest.map((line) => `<li>${escapeHtml(line.replace(/^- /, ""))}</li>`).join("")}</ul>`}`;
}

function assumedContentMarkdown(coverage: ReportCoverage): string[] {
  if (coverage.assumedContent === undefined) return [];
  const { head, items } = assumedContentLines(coverage.assumedContent);
  return [
    "### Assumed content",
    "",
    markdownText(head),
    "",
    ...items.map((line) => `- ${markdownText(line)}`),
    "",
  ];
}

function assumedContentHtml(coverage: ReportCoverage): string {
  if (coverage.assumedContent === undefined) return "";
  const { head, items } = assumedContentLines(coverage.assumedContent);
  return `<h3>Assumed content</h3><p>${escapeHtml(head)}</p><ul>${items.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`;
}

function probeCoverageHtml(coverage: ReportCoverage): string {
  if (coverage.probeCoverage === undefined) return "";
  const lines = probeCoverageLines(
    coverage.probeCoverage,
    coverage.stateLabels,
  );
  const gap = probeNotJudgedGap(coverage);
  return `<h3>Interaction probe</h3>${gap === undefined ? "" : `<p><strong>Coverage gap:</strong> ${escapeHtml(gap)}</p>`}${coverage.probeRetry === undefined ? "" : `<p>${escapeHtml(probeRetryLine(coverage.probeRetry))}</p>`}${lines.line === undefined ? "" : `<p>${escapeHtml(lines.line)}</p>`}<p>${escapeHtml(lines.header)}</p><ul>${lines.states.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>${lines.warning === undefined ? "" : `<p><strong>Warning:</strong> ${escapeHtml(lines.warning)}</p>`}`;
}

function renderSurfaceGroupMarkdown(
  label: string,
  entries: SurfaceCoverageEntry[],
): string[] {
  if (entries.length === 0) return [`- ${label}: none`, ""];
  return [
    `- ${label}:`,
    ...entries.map(
      (entry) =>
        `  - ${markdownText(entry.name)} (${markdownText(entry.id)}) — flows: ${entry.flows.length === 0 ? "none" : entry.flows.map(markdownText).join(", ")}`,
    ),
    "",
  ];
}

export function renderCoverageHtml(
  coverage: ReportCoverage,
  includeDiagnostics = true,
): string {
  const states =
    coverage.states.length === 0
      ? "none"
      : coverage.states
          .map((state) => escapeHtml(coverage.stateLabels?.[state] ?? state))
          .join(", ");
  const viewports =
    coverage.viewports.length === 0
      ? "none"
      : coverage.viewports
          .map(
            ({ name, width, height }) =>
              `${escapeHtml(name)} (${width}×${height})`,
          )
          .join(", ");
  const schemes =
    coverage.colorSchemes.length === 0
      ? "none"
      : coverage.colorSchemes.map(escapeHtml).join(", ");
  const surfaces = coverage.surfaceCoverage;
  const surfaceHtml =
    surfaces === undefined
      ? ""
      : `<h3>Project surfaces</h3><dl>${renderSurfaceGroupHtml("Judged in this review", surfaces.judged)}${renderSurfaceGroupHtml("Governed by another flow, not judged here", surfaces.governedNotJudged)}${renderSurfaceGroupHtml("Ungoverned (no flow captures this surface)", surfaces.ungoverned)}</dl>`;
  return `<section class="panel coverage" aria-labelledby="coverage-heading"><h2 id="coverage-heading">Coverage and limits</h2><p>${escapeHtml(coverage.purpose)}</p>${(includeDiagnostics ? (coverage.runDiagnostics ?? []) : []).map((line) => `<p>${escapeHtml(line)}</p>`).join("")}<dl><dt>Flow</dt><dd>${escapeHtml(coverage.flow)}</dd><dt>States</dt><dd>${coverage.states.length} of ${coverage.declaredStateCount} declared (${states})</dd><dt>Viewports</dt><dd>${viewports}</dd><dt>Colour schemes</dt><dd>${schemes}</dd><dt>Successful tuples</dt><dd>${coverage.successfulTuples} of ${coverage.selectedTuples} selected</dd>${coverage.stateCoverage === undefined ? "" : `<dt>State coverage</dt><dd>${escapeHtml(stateCoverageLine(coverage.stateCoverage))}</dd>`}${coverage.commits.map(({ label, value }) => `<dt>${escapeHtml(label)}</dt><dd><code>${escapeHtml(value)}</code></dd>`).join("")}</dl>${surfaceHtml}${interactionHtml(coverage.interaction)}${probeCoverageHtml(coverage)}${gateHtml(coverage)}${disclosureCoverageHtml(coverage)}${emptyContainerCoverageHtml(coverage)}${assumedContentHtml(coverage)}${briefCoverageHtml(coverage)}<h3>Limitations</h3><ul>${coverage.limitations.map((limitation) => `<li>${escapeHtml(limitation)}</li>`).join("")}</ul></section>`;
}

function interactionHtml(interaction: QuickInteraction | undefined): string {
  if (interaction === undefined) return "";
  const sentences = renderInteractionSentences(interaction);
  const body =
    interaction.status === "probed" && interaction.pages.length > 1
      ? `<ul>${sentences.map((sentence) => `<li>${escapeHtml(sentence)}</li>`).join("")}</ul>`
      : sentences.map((sentence) => `<p>${escapeHtml(sentence)}</p>`).join("");
  return `<h3>Interaction</h3>${body}`;
}

function renderSurfaceGroupHtml(
  label: string,
  entries: SurfaceCoverageEntry[],
): string {
  const value =
    entries.length === 0
      ? "none"
      : `<ul>${entries
          .map(
            (entry) =>
              `<li>${escapeHtml(entry.name)} (${escapeHtml(entry.id)}) — flows: ${entry.flows.length === 0 ? "none" : entry.flows.map(escapeHtml).join(", ")}</li>`,
          )
          .join("")}</ul>`;
  return `<dt>${escapeHtml(label)}</dt><dd>${value}</dd>`;
}

export function runDiagnosticLines(
  record: RunRecord | undefined,
  tuples: Array<
    Pick<
      CheckTuple,
      | "state"
      | "viewport"
      | "colorScheme"
      | "observations"
      | "screenshotGeometry"
    >
  >,
): string[] {
  const lines: string[] = [];
  const host = record?.host;
  const deferred = record?.deferredTuples ?? [];
  if (host) {
    const load = Math.max(host.loadStart?.[0] ?? 0, host.loadEnd?.[0] ?? 0);
    const evidence = host.pressureReasons.includes("load")
      ? `load ${Number(load.toFixed(2))} on ${host.coreCount} cores`
      : host.readyStartMs && host.readyEndMs
        ? `ready URL ${Number((host.readyEndMs / host.readyStartMs).toFixed(1))} times slower than at start`
        : "pressure recorded";
    if (deferred.length)
      lines.push(
        `Host busy: ${deferred.length} of ${record?.selected.length} tuples timed out (${evidence}). No review for: ${[...new Set(deferred.map((tuple) => tuple.state))].join(", ")}. Re-run on an idle host.`,
      );
    else if (host.pressureReasons.includes("load"))
      lines.push(
        `Host load: ${Number(load.toFixed(2))} on ${host.coreCount} cores (threshold ${host.threshold} per core).`,
      );
  }
  const unreached = record?.budgetTuples ?? [];
  if (unreached.length)
    lines.push(
      `Budget reached: ${unreached.length} of ${record?.selected.length} tuples not reached: ${[...new Set(unreached.map((tuple) => tuple.state))].join(", ")}.`,
    );
  for (const retry of record?.retries ?? [])
    lines.push(
      `Retry ${retry.state}/${retry.viewport}/${retry.colorScheme} (${retry.phase}): ${retry.outcome}; doubled ${retry.firstTimeout.kind} deadline ${retry.doubledDeadlineMs} ms.`,
    );
  for (const tuple of tuples) {
    const shot =
      tuple.screenshotGeometry ??
      (tuple.observations?.version === 2
        ? tuple.observations.screenshot
        : undefined);
    if (shot?.croppedFromHeight)
      lines.push(
        `Screenshot cropped for ${tuple.state}/${tuple.viewport}/${tuple.colorScheme ?? "light"}: captured ${shot.height} of ${shot.croppedFromHeight} CSS px.`,
      );
  }
  return lines;
}
