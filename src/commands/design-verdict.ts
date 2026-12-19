/**
 * The versioned design verdict (`designVerdict` in check and quick --json, and
 * the idiom_verdict MCP tool): one projection of results every caller already
 * has. Pure. `blocking` reuses the gate's own predicates, so a verdict cannot
 * disagree with the exit ladder about which findings fail.
 */
import { resolve } from "node:path";
import type { SummaryFinding } from "../baseline/summary.js";
import { probeNotJudgedLine } from "../coverage/probe.js";
import { severityGateEligible } from "../findings/gate.js";
import { blockingFindings, type FailOn } from "../fix/handoff/blocking.js";
import type { GateSkipResult } from "../gate/types.js";
import {
  DESIGN_VERDICT_VERSION,
  type DesignVerdict,
  type DesignVerdictFinding,
} from "../interface/contracts.js";
import type { QuickCaptureFailure } from "../quick/failures.js";
import { describeQuickCaptureFailures } from "../quick/failures.js";
import type { CheckSummary } from "./check.js";
import type { ChangedCheckResult } from "./check-changed.js";
import type { GateRunResult } from "./check-gate.js";
import { gatedEntries } from "./gate-exit.js";

export type DesignVerdictOptions = {
  failOn: FailOn;
  failOnJudged?: boolean | undefined;
  /** The directory summary paths are relative to (the check's cwd). */
  base: string;
};

type Checked = { flow: string; summary: CheckSummary };

/** One finding as the verdict states it; evidence paths made absolute. */
export function verdictFinding(
  finding: SummaryFinding,
  options: { flow?: string | undefined; base: string; blocking: boolean },
): DesignVerdictFinding {
  return {
    id: finding.id,
    rule: finding.category,
    severity: finding.severity,
    blocking: options.blocking,
    ...(options.flow === undefined ? {} : { flow: options.flow }),
    where: finding.where,
    ...(finding.selector === undefined ? {} : { element: finding.selector }),
    measurement: finding.basisDetails?.summary ?? finding.problem,
    fixedWhen: [...finding.fix],
    evidence: [finding.screenshot, finding.filmstrip, finding.timeline?.path]
      .filter((path): path is string => path !== undefined && path !== "")
      .map((path) => resolve(options.base, path)),
  };
}

type Ladder = {
  failOn: FailOn;
  findings: DesignVerdictFinding[];
  /** Reasons the design could not be judged, in order. */
  unjudged: string[];
  unjudgedFlows?: string[] | undefined;
  notCovered?: { reason: string; files: string[] } | undefined;
  /** A note on a passing verdict (the gate's skip line). */
  passReason?: string | undefined;
};

/** Fail, then unjudged, then not covered, then pass: exits 1, 3, 4 in order. */
function ladder(input: Ladder): DesignVerdict {
  const blocking = input.findings.filter((finding) => finding.blocking).length;
  const common = {
    version: DESIGN_VERDICT_VERSION,
    failOn: input.failOn,
    blocking,
    findings: input.findings,
    ...(input.unjudgedFlows?.length
      ? { unjudgedFlows: input.unjudgedFlows }
      : {}),
    ...(input.notCovered === undefined
      ? {}
      : { notCoveredFiles: input.notCovered.files }),
  };
  if (blocking > 0) return { ...common, status: "fail" };
  if (input.unjudged.length)
    return { ...common, status: "unjudged", reason: input.unjudged.join("; ") };
  if (input.notCovered !== undefined)
    return {
      ...common,
      status: "not-covered",
      reason: input.notCovered.reason,
    };
  return {
    ...common,
    status: "pass",
    ...(input.passReason === undefined ? {} : { reason: input.passReason }),
  };
}

/** Findings of every checked flow, flagged by the same gate the exit reads. */
function checkedFindings(
  checked: readonly Checked[],
  gated: readonly Checked[],
  decisionIds: ReadonlySet<string>,
  options: DesignVerdictOptions,
  flowNamed: boolean,
): DesignVerdictFinding[] {
  const failing = new Set(
    blockingFindings(gated, {
      failOn: options.failOn,
      failOnJudged: options.failOnJudged,
      decisionIds,
    }).map(({ flow, finding }) => `${flow}\0${finding.id}`),
  );
  return checked.flatMap((entry) =>
    entry.summary.findings.map((finding) =>
      verdictFinding(finding, {
        ...(flowNamed ? { flow: entry.flow } : {}),
        base: options.base,
        blocking: failing.has(`${entry.flow}\0${finding.id}`),
      }),
    ),
  );
}

/** Deferrals, unrecorded baselines and pending questions: why it is unjudged. */
function unjudgedReasons(
  checked: readonly Checked[],
  pendingDecisions: number,
  failOn: FailOn,
): string[] {
  const reasons: string[] = [];
  const deferredTuples = checked.reduce(
    (sum, entry) =>
      sum +
      (entry.summary.timedOutTuples?.length ?? 0) +
      (entry.summary.budgetTuples?.length ?? 0),
    0,
  );
  for (const entry of checked)
    if (entry.summary.probeNotJudged !== undefined)
      reasons.push(
        `probe: ${entry.flow} — ${probeNotJudgedLine(entry.summary.probeNotJudged.candidates)}`,
      );
  // A flow deferred only because its probe reached nothing has its own line.
  if (
    deferredTuples > 0 ||
    checked.some(
      (entry) =>
        entry.summary.verdict === "deferred" &&
        entry.summary.probeNotJudged === undefined,
    )
  )
    reasons.push(
      `deferred: ${deferredTuples || "some"} capture(s) timed out or ran past the budget and were not judged`,
    );
  const errored = checked.reduce(
    (sum, entry) => sum + (entry.summary.erroredStates?.length ?? 0),
    0,
  );
  if (errored > 0)
    reasons.push(`errored: ${errored} state(s) errored and were not judged`);
  for (const entry of checked)
    if (entry.summary.baselineNotRecorded)
      reasons.push(entry.summary.baselineNotRecorded.message);
  if (failOn !== "never" && pendingDecisions > 0)
    reasons.push(
      `${pendingDecisions} design decision(s) need a human answer; run idiom decide --pending`,
    );
  return reasons;
}

/** `idiom check <flow> --json`. */
export function checkDesignVerdict(
  summary: CheckSummary,
  options: DesignVerdictOptions,
): DesignVerdict {
  const checked = [{ flow: summary.flow, summary }];
  const { gated, gatedDecisions, decisionIds } = gatedEntries(
    checked,
    undefined,
  );
  return ladder({
    failOn: options.failOn,
    findings: checkedFindings(checked, gated, decisionIds, options, true),
    unjudged: unjudgedReasons(checked, gatedDecisions.length, options.failOn),
  });
}

function checkedOf(output: ChangedCheckResult): Checked[] {
  return output.checks.flatMap((entry) =>
    entry.status === "checked"
      ? [{ flow: entry.flow, summary: entry.summary }]
      : [],
  );
}

/** Flows the change reached that were not checked, as unjudged reasons. */
function notCheckedReasons(output: ChangedCheckResult): string[] {
  // A selection without a `selected` list (an older or newer output shape)
  // cannot narrow the flows, so every not-checked flow counts as unjudged.
  const selected = output.selection?.selected;
  const selectedFlows =
    selected === undefined
      ? undefined
      : new Set(selected.map((state) => state.flow));
  return output.checks.flatMap((entry) =>
    entry.status === "not-checked" &&
    (selectedFlows === undefined || selectedFlows.has(entry.flow))
      ? [`${entry.flow} not checked: ${entry.reason}`]
      : [],
  );
}

function budgetReason(output: ChangedCheckResult): string[] {
  return output.budget?.reached === true && output.budget.notReached.length
    ? [
        `the run budget stopped before ${output.budget.notReached.length} state(s) were judged`,
      ]
    : [];
}

const uiKinds = new Set(["route", "import", "global", "unresolved"]);

/**
 * `idiom check --changed --json`. Not covered: nothing was selected while
 * changed UI files map to no state.
 */
export function changedDesignVerdict(
  output: ChangedCheckResult,
  options: DesignVerdictOptions,
): DesignVerdict {
  const checked = checkedOf(output);
  const { gated, gatedDecisions, decisionIds } = gatedEntries(
    checked,
    undefined,
  );
  const unmapped =
    output.selection.selected.length === 0
      ? output.selection.files
          .filter((file) => uiKinds.has(file.kind) && file.states.length === 0)
          .map((file) => file.path)
      : [];
  return ladder({
    failOn: options.failOn,
    findings: checkedFindings(checked, gated, decisionIds, options, true),
    unjudged: [
      ...unjudgedReasons(checked, gatedDecisions.length, options.failOn),
      ...budgetReason(output),
      ...notCheckedReasons(output),
    ],
    ...(unmapped.length
      ? {
          notCovered: {
            reason: `${unmapped.join(", ")} changed but no configured state renders ${unmapped.length === 1 ? "it" : "them"}; nothing was judged`,
            files: unmapped,
          },
        }
      : {}),
  });
}

/** `idiom check --gate --json` for a gate that ran. */
export function gateDesignVerdict(
  result: GateRunResult,
  options: DesignVerdictOptions,
): DesignVerdict {
  const output = result.changed;
  const checked = checkedOf(output);
  const { gated, gatedDecisions, decisionIds } = gatedEntries(
    checked,
    result.verdict,
  );
  const verdict = result.verdict;
  return ladder({
    failOn: options.failOn,
    findings: checkedFindings(checked, gated, decisionIds, options, true),
    unjudged: [
      ...(verdict?.kind === "unjudged" ? [verdict.reason] : []),
      ...unjudgedReasons(checked, gatedDecisions.length, options.failOn),
      ...budgetReason(output),
      ...notCheckedReasons(output),
    ],
    unjudgedFlows: verdict?.unjudgedFlows,
    ...(verdict?.kind === "not-covered"
      ? { notCovered: { reason: verdict.reason, files: verdict.files } }
      : {}),
  });
}

/** `idiom check --gate --json` when no changed path reaches a rendered page. */
export function gateSkipDesignVerdict(
  result: GateSkipResult,
  options: Pick<DesignVerdictOptions, "failOn">,
): DesignVerdict {
  const loosened = result.integrity?.loosened ?? [];
  return ladder({
    failOn: options.failOn,
    findings: [],
    unjudged: loosened.length
      ? [
          `this change loosened check settings (${loosened
            .map((entry) => `${entry.file} ${entry.path}`)
            .join(", ")}); the loosened rules are unjudged`,
        ]
      : [],
    passReason: result.line,
  });
}

/** `idiom quick --json` and idiom_verdict's url form; quick fails on majors. */
export function quickDesignVerdict(input: {
  findings: readonly SummaryFinding[];
  captureFailures: readonly QuickCaptureFailure[];
  total: number;
  base: string;
}): DesignVerdict {
  const failOn: FailOn = "major";
  return ladder({
    failOn,
    findings: input.findings.map((finding) =>
      verdictFinding(finding, {
        base: input.base,
        blocking:
          finding.acknowledged === undefined &&
          severityGateEligible(finding, failOn, false),
      }),
    ),
    unjudged: input.captureFailures.length
      ? [describeQuickCaptureFailures([...input.captureFailures], input.total)]
      : [],
  });
}
