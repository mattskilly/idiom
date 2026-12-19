import { formatDuration } from "../capture/timings.js";
import { type Loosened, loosenedLine } from "../integrity/config.js";
import { interactionContractLines } from "../interaction-contract/report.js";
import type { InteractionContract } from "../interaction-contract/schema.js";
import { loosenedFix } from "../unattended/condition.js";
import { coverageGapFix } from "./coverage-gap-text.js";
import type {
  GateComparisonPlan,
  GateCoverageGap,
  GatePlan,
  GateSkip,
  GateVerdict,
} from "./types.js";

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

export function describeSkip(skip: GateSkip): string {
  const what =
    skip.kind === "probe-controls"
      ? `${skip.flow} ordinary probe controls`
      : skip.kind === "viewport"
        ? `${skip.flow} @ ${skip.viewport}`
        : skip.kind === "scheme"
          ? `${skip.flow} @ ${skip.scheme}`
          : `${skip.flow}/${skip.state}`;
  return `skipped: ${skip.kind} ${what} — ${skip.reason} (~${formatDuration(skip.estimatedMs)})`;
}

/** The headline the gate prints before any server starts. */
export function gatePlanLine(plan: GatePlan): string {
  const viewports = new Set(plan.tuples.map((tuple) => tuple.viewport)).size;
  const schemes = new Set(plan.tuples.map((tuple) => tuple.scheme)).size;
  const probed = plan.states.filter((state) => state.probe);
  const controls = probed.reduce((sum, state) => sum + state.probeControls, 0);
  const scoped = probed.filter(
    (state) =>
      state.region !== undefined || state.surface?.probeScope !== undefined,
  ).length;
  const probe = !probed.length
    ? "probe off"
    : `probe on ${scoped === probed.length ? "≤" : ""}${plural(controls, "control")}${scoped === 0 ? " (unscoped: no reference run)" : scoped < probed.length ? ` (${probed.length - scoped} state(s) unscoped: no reference run)` : " (changed region)"}`;
  const server =
    plan.server.mode === "reused"
      ? `server reused (${plan.server.verified ? "verified" : `unverified: ${plan.server.reason}`})`
      : plan.server.mode === "production-reuse"
        ? "production build reused when inputs are unchanged"
        : "server started fresh";
  const estimate = `est. ${plan.estimate.noHistory ? "~" : ""}${formatDuration(plan.estimate.totalMs)}${plan.estimate.noHistory ? " (no history)" : ""} of ${formatDuration(plan.budgetMs)} budget`;
  return [
    `idiom check --gate: ${plural(plan.states.length, "state")} × ${plural(viewports, "viewport")}${schemes > 1 ? ` × ${plural(schemes, "scheme")}` : ""}, ${probe}, ${server}, ${estimate}`,
    ...(plan.graph.complete
      ? []
      : [
          `; non-UI detection off: ${plan.graph.reasons[0] ?? "import graph incomplete"}`,
        ]),
  ].join("");
}

/** One flow's comparison: what its new findings are judged against. */
export function describeComparison(
  flow: string,
  comparison: GateComparisonPlan,
): string {
  const base = comparison.base.slice(0, 12);
  const tuples = plural(comparison.missingTuples, "tuple");
  const stored =
    comparison.baselineCommit === undefined
      ? undefined
      : `${comparison.baselineCommit.slice(0, 12)}, ${comparison.behindBase ?? 0} commit(s) behind with no UI changes since`;
  switch (comparison.mode) {
    case "base-capture":
      return `${flow}: judged against base ${base} (base capture, ${tuples}${comparison.estimateMs === undefined ? "" : `, est. ~${formatDuration(comparison.estimateMs)} incl. worktree preparation`}${comparison.baseCaptureMs === undefined ? "" : `, took ${formatDuration(comparison.baseCaptureMs)}`})`;
    case "base-cache":
      return `${flow}: judged against base ${base} (cached base capture${stored === undefined ? "" : ` at ${stored}`})`;
    case "baseline":
      return `${flow}: judged against base ${base} (baseline ${stored ?? "recorded at the base"})`;
    case "fallback":
      return `${flow}: judged against baseline ${comparison.baselineCommit?.slice(0, 12)}, ${comparison.behindBase ?? "?"} commit(s) behind base ${base} (base capture skipped)`;
    case "none":
      return comparison.stale
        ? `${flow}: the baseline reachable from base ${base} is stale (checks configuration changed) and there is no base capture; findings not judged (unjudged)`
        : `${flow}: no baseline reachable from base ${base}; findings not judged (unjudged)`;
  }
}

/** Every stderr line of the plan: headline, widening, skips, notes. */
export function renderGatePlan(plan: GatePlan): string[] {
  const states = plan.states.map((state) => {
    const probe = !state.probe
      ? ""
      : `; probe ${
          [
            ...(state.surface?.probeScope
              ? [`scoped to ${state.surface.probeScope}`]
              : []),
            ...(state.region ? [`changes since ${state.region.runId}`] : []),
          ].join(", ") || "unscoped"
        }`;
    const surface = state.surface
      ? `; surface ${state.surface.status}${state.surface.matched.length ? `: ${state.surface.matched.slice(0, 4).join(" ")}` : state.surface.reason ? ` (${state.surface.reason})` : ""}`
      : "";
    return `  ${state.flow}/${state.state} (${state.rank}): ${state.viewports.join(", ")} × ${state.schemes.join(", ")}${surface}${probe}`;
  });
  return [
    gatePlanLine(plan),
    `Base: ${plan.base} (${plan.baseReason})`,
    ...(plan.surface?.identified ?? []).map(
      (file) =>
        `surface: ${file.path}: ${file.tokens.slice(0, 8).join(" ")}${file.tokens.length > 8 ? " …" : ""}`,
    ),
    ...states,
    ...Object.entries(plan.comparisons ?? {}).map(([flow, comparison]) =>
      describeComparison(flow, comparison),
    ),
    ...(plan.styleScope.responsive.length
      ? [
          `widened viewports: responsive styles in ${plan.styleScope.responsive.join(", ")}`,
        ]
      : []),
    ...(plan.styleScope.theme.length
      ? [`widened schemes: theme styles in ${plan.styleScope.theme.join(", ")}`]
      : []),
    ...(plan.stress === undefined
      ? []
      : [
          `stress: ${plan.stress.profiles.length} profiles on every kept state (default scheme): ${plan.stress.profiles.join(", ")}`,
        ]),
    ...plan.skippedWork.map(describeSkip),
    ...(plan.minimumExceedsBudget
      ? ["estimate exceeds budget at minimum coverage; running anyway"]
      : []),
    ...plan.notes,
  ];
}

/** A checked flow the gate had no usable comparison for. */
export type UnjudgedFlow = {
  flow: string;
  base: string;
  stale?: boolean;
  /** `idiom baseline rebase …` when the flow's content is in the base's history. */
  rebase?: string | undefined;
};

const VERDICT_PREFIX = "idiom check --gate: ";

function unjudgedClause(flows: UnjudgedFlow[]): string {
  const missing = flows.filter((entry) => !entry.stale);
  const stale = flows.filter((entry) => entry.stale);
  const bases = [...new Set(missing.map((entry) => entry.base.slice(0, 12)))];
  return [
    ...(missing.length
      ? [
          `no baseline for ${missing.map((entry) => entry.flow).join(", ")} (no baseline reachable from base ${bases.join(", ")} and no base capture)`,
        ]
      : []),
    ...(stale.length
      ? [
          `no usable baseline for ${stale.map((entry) => entry.flow).join(", ")} (stale: checks configuration changed, and no base capture)`,
        ]
      : []),
  ].join("; ");
}

function advanceFix(flows: UnjudgedFlow[]): string {
  const rebases = flows.flatMap((entry) =>
    entry.rebase === undefined ? [] : [entry.rebase],
  );
  const rest = flows.filter((entry) => entry.rebase === undefined);
  return [
    ...rebases,
    ...(rest.length || !rebases.length
      ? [
          `idiom baseline advance ${rest[0]?.flow ?? "<flow>"}${rest.length > 1 ? " (each flow)" : ""}`,
        ]
      : []),
  ].join("; ");
}

/**
 * The gate's verdict when it could not judge the change: not covered (no
 * captured state renders the changed surface) wins over unjudged (a checked
 * flow has no usable comparison). Undefined when everything was judged.
 */
export function gateVerdict(options: {
  coverageGap?: GateCoverageGap | undefined;
  unjudged: UnjudgedFlow[];
  /** Check settings this change loosened, not yet ratified. */
  loosened?: readonly Loosened[] | undefined;
  /** Inside an Autobuild build: names the only route that clears a loosening. */
  presumeAgent?: boolean | undefined;
}): GateVerdict | undefined {
  const unjudged = [
    ...new Map(options.unjudged.map((entry) => [entry.flow, entry])).values(),
  ];
  const unjudgedFlows = unjudged.map((entry) => entry.flow);
  const loosened = [...(options.loosened ?? [])];
  const config = loosened.length
    ? loosened
        .map(
          (entry) =>
            `${loosenedLine(entry)} (${entry.rules.join(", ")} unjudged)`,
        )
        .join("; ")
    : undefined;
  const configFix = loosenedFix(options.presumeAgent === true);
  const gap = options.coverageGap;
  if (gap !== undefined) {
    const tokens = `${gap.tokens.slice(0, 6).join(" ")}${gap.tokens.length > 6 ? " …" : ""}`;
    const reason = `${gap.files.join(", ")} — no captured state renders the changed surface${tokens ? ` (${tokens})` : ""}; nothing was judged${unjudged.length ? `; also ${unjudgedClause(unjudged)} — ${advanceFix(unjudged)}` : ""}${config === undefined ? "" : `; also ${config} — ${configFix}`}`;
    return {
      kind: "not-covered",
      reason,
      line: `${VERDICT_PREFIX}not covered: ${reason} — fix: ${coverageGapFix(gap)}`,
      files: [...gap.files],
      unjudgedFlows,
      ...(loosened.length ? { loosened } : {}),
    };
  }
  if (config !== undefined) {
    const reason = `${config}${unjudged.length ? `; also ${unjudgedClause(unjudged)}; their open findings are not gated` : ""}`;
    return {
      kind: "unjudged",
      reason,
      line: `${VERDICT_PREFIX}unjudged: ${reason} — fix: ${configFix}${unjudged.length ? `; ${advanceFix(unjudged)}` : ""}`,
      unjudgedFlows,
      loosened,
    };
  }
  if (!unjudged.length) return undefined;
  const reason = `${unjudgedClause(unjudged)}; their open findings are not gated`;
  return {
    kind: "unjudged",
    reason,
    line: `${VERDICT_PREFIX}unjudged: ${reason} — fix: ${advanceFix(unjudged)}, or wire the autobuild-baseline finalize step (idiom init --wire) so baselines stay current`,
    unjudgedFlows,
  };
}

/** Merge contract limitations without replacing the gate's other causes. */
export function withInteractionVerdict(
  verdict: GateVerdict | undefined,
  interactionContract: InteractionContract,
): GateVerdict | undefined {
  if (!interactionContract.unjudgedStates.length) return verdict;
  const reason = interactionContractLines(interactionContract)
    .filter((line) => line.includes("unjudged"))
    .join("; ");
  const previous = verdict ?? {
    kind: "unjudged" as const,
    unjudgedFlows: [],
    reason: "",
    line: "idiom check --gate: unjudged",
  };
  return {
    ...previous,
    reason: [previous.reason, reason].filter(Boolean).join("; "),
    line: `${previous.line}; ${reason}`,
    unjudgedStates: interactionContract.unjudgedStates,
    interactionContract,
  };
}
