/**
 * The `check --changed --json` and `check --gate --json` payloads, before the
 * CLI stamps interfaceVersion and the update notice. Pure, so
 * src/interface/surfaces.ts can tie their types to the stable contracts.
 */
import { sumDesignCoverage } from "../coverage/design.js";
import { type ProbeReach, sumProbeReach } from "../coverage/probe.js";
import { mergePending } from "../decisions/pending.js";
import { decisionQuestion } from "../decisions/question.js";
import { gatePlanLine } from "../gate/render.js";
import type { GateSkipResult } from "../gate/types.js";
import { conditionLine } from "../unattended/condition.js";
import type { CheckSummary } from "./check.js";
import type { ChangedCheckResult } from "./check-changed.js";
import type { GatePlanOnlyResult, GateRunResult } from "./check-gate.js";
import type { TestedCommit } from "./check-tested.js";
import {
  changedDesignVerdict,
  checkDesignVerdict,
  type DesignVerdictOptions,
  gateDesignVerdict,
  gateSkipDesignVerdict,
} from "./design-verdict.js";

/** HEAD and its distance from the base, as `run.tested`. */
type TestedOption = { tested: TestedCommit };

/** `idiom check <flow> --json`: the summary plus the design verdict. */
export function checkJson(
  summary: CheckSummary,
  options: DesignVerdictOptions,
) {
  return {
    ...summary,
    ...(summary.interruption === undefined
      ? {}
      : { incomplete: true as const }),
    designVerdict: checkDesignVerdict(summary, options),
  };
}

/**
 * `verdict: "deferred"` plus every timed-out tuple and every tuple the run
 * budget never reached, when any flow deferred.
 */
export function aggregateDeferral(
  checked: Array<{ flow: string; summary: CheckSummary }>,
) {
  const timedOutTuples = checked.flatMap((entry) =>
    (entry.summary.timedOutTuples ?? []).map((tuple) => ({
      flow: entry.flow,
      ...tuple,
    })),
  );
  const budgetTuples = checked.flatMap((entry) =>
    (entry.summary.budgetTuples ?? []).map((tuple) => ({
      flow: entry.flow,
      ...tuple,
    })),
  );
  return timedOutTuples.length || budgetTuples.length
    ? {
        verdict: "deferred" as const,
        ...(timedOutTuples.length ? { timedOutTuples } : {}),
        ...(budgetTuples.length ? { budgetTuples } : {}),
      }
    : {};
}

/** Every flow's errored states, when any: unjudged, never deferred. */
export function aggregateErrored(
  checked: Array<{ flow: string; summary: CheckSummary }>,
) {
  const erroredStates = checked.flatMap((entry) =>
    (entry.summary.erroredStates ?? []).map((state) => ({
      flow: entry.flow,
      ...state,
    })),
  );
  return erroredStates.length ? { erroredStates } : {};
}

/** `incomplete: true` and every flow's interruption, when a capture was interrupted. */
export function aggregateIncomplete(
  checked: Array<{ flow: string; summary: CheckSummary }>,
) {
  const interruptions = checked.flatMap((entry) =>
    entry.summary.interruption === undefined
      ? []
      : [{ flow: entry.flow, ...entry.summary.interruption }],
  );
  return interruptions.length
    ? { incomplete: true as const, interruptions }
    : {};
}

/** Probe reach summed over every checked flow; undefined when none probed. */
export function aggregateProbeCoverage(
  checked: Array<{ summary: CheckSummary }>,
): ProbeReach | undefined {
  return sumProbeReach(checked.map((entry) => entry.summary.probeCoverage));
}

function probeCoverageJson(output: ChangedCheckResult) {
  const probeCoverage = aggregateProbeCoverage(checkedEntries(output));
  return probeCoverage === undefined ? {} : { probeCoverage };
}

/** `run`: the commit tested, and design coverage over every checked flow. */
function runJson(output: ChangedCheckResult, tested: TestedCommit) {
  const design = sumDesignCoverage(
    checkedEntries(output).map(({ flow, summary }) => ({
      flow,
      design: summary.coverage?.designCoverage,
    })),
  );
  return { tested, ...(design === undefined ? {} : { design }) };
}

function checkedEntries(output: ChangedCheckResult) {
  return output.checks.flatMap((entry) =>
    entry.status === "checked" ? [entry] : [],
  );
}

function selectionJson(output: ChangedCheckResult) {
  return {
    selection: output.selection,
    checkedStates: output.checkedStates,
    checks: output.checks.map((entry) =>
      entry.status === "checked"
        ? {
            flow: entry.flow,
            status: entry.status,
            summary: entry.summary,
          }
        : entry,
    ),
  };
}

/** `idiom check --changed --json`. */
export function changedCheckJson(
  output: ChangedCheckResult,
  options: DesignVerdictOptions & TestedOption,
) {
  return {
    run: runJson(output, options.tested),
    ...aggregateDeferral(checkedEntries(output)),
    ...aggregateErrored(checkedEntries(output)),
    ...aggregateIncomplete(checkedEntries(output)),
    ...selectionJson(output),
    ...probeCoverageJson(output),
    ...(output.budget === undefined ? {} : { budget: output.budget }),
    designVerdict: changedDesignVerdict(output, options),
  };
}

/** `idiom check --gate --json` when no changed path reaches a rendered page. */
export function gateSkipJson(
  result: GateSkipResult,
  options: Pick<DesignVerdictOptions, "failOn"> & TestedOption,
) {
  return {
    run: { tested: options.tested },
    gate: {
      skipped: true as const,
      reason: result.reason,
      base: result.base,
      resolvedBase: result.resolvedBase,
      head: result.head,
      line: result.line,
      files: result.files,
      allFlows: result.allFlows,
    },
    ...integrityJson(result.integrity),
    designVerdict: gateSkipDesignVerdict(result, options),
  };
}

/** Loosened config and vendored edits, when there are any. */
function integrityJson(
  integrity: GateRunResult["integrity"] | GateSkipResult["integrity"],
) {
  if (
    integrity === undefined ||
    (integrity.loosened.length === 0 && integrity.vendored.length === 0)
  )
    return {};
  return {
    integrity: {
      loosened: integrity.loosened,
      vendored: integrity.vendored.map(({ path, kind, detail }) => ({
        path,
        kind,
        detail,
      })),
    },
  };
}

/** `idiom check --gate --plan-only --json`. */
export function gatePlanOnlyJson(result: GatePlanOnlyResult) {
  return {
    gate: {
      planOnly: true as const,
      line: gatePlanLine(result.plan),
      plan: result.plan,
    },
  };
}

/**
 * `idiom check --gate --json` for a gate that ran. decisionNeeded is the
 * merged pending questions, exactly as `decide --pending` prints them.
 */
export function gateRunJson(
  result: GateRunResult,
  options: DesignVerdictOptions & TestedOption,
) {
  const output = result.changed;
  const decisionNeeded = mergePending(
    checkedEntries(output).flatMap(
      (entry) => entry.summary.decisionNeeded ?? [],
    ),
  );
  return {
    run: runJson(output, options.tested),
    gate: {
      plan: result.plan,
      skippedWork: result.skippedWork,
      estimateMs: result.estimateMs,
      budgetMs: result.budgetMs,
      server: result.server,
      comparisons: result.comparisons,
      timing: result.timing,
    },
    interactionContract: {
      version: 1 as const,
      comparisons: checkedEntries(output).flatMap(
        (entry) => entry.summary.interactionContract?.comparisons ?? [],
      ),
      unjudgedStates: checkedEntries(output).flatMap(
        (entry) => entry.summary.interactionContract?.unjudgedStates ?? [],
      ),
    },
    ...aggregateDeferral(checkedEntries(output)),
    ...aggregateErrored(checkedEntries(output)),
    ...aggregateIncomplete(checkedEntries(output)),
    ...verdictJson(result),
    decisionNeeded,
    decisionQuestion: decisionQuestion(decisionNeeded),
    ...selectionJson(output),
    ...probeCoverageJson(output),
    ...integrityJson(result.integrity),
    ...(result.conditions.length === 0
      ? {}
      : {
          conditions: result.conditions.map((condition) => ({
            key: condition.key,
            cause: condition.cause,
            line: conditionLine(condition),
            ...(condition.verdict === undefined
              ? {}
              : { verdict: condition.verdict }),
            ...(condition.advisory === true ? { advisory: true } : {}),
          })),
        }),
    designVerdict: gateDesignVerdict(result, options),
  };
}

/** What the gate could not judge; overrides `verdict: "deferred"`. */
function verdictJson(result: GateRunResult) {
  const { verdict } = result;
  if (verdict === undefined) return {};
  return {
    verdict: verdict.kind,
    verdictReason: verdict.reason,
    ...(verdict.unjudgedStates?.length
      ? { unjudgedStates: verdict.unjudgedStates }
      : {}),
    ...(verdict.unjudgedFlows.length
      ? { unjudgedFlows: verdict.unjudgedFlows }
      : {}),
    ...(verdict.kind === "not-covered"
      ? { notCoveredFiles: verdict.files }
      : {}),
  };
}
