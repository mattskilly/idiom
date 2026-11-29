/**
 * The tail of `idiom check --gate`'s exit ladder, pure so it can be tested
 * without a capture: blocking findings (1), then a verdict the gate could not
 * judge (3, or a warning under `--deferred warn`), then pending questions (4).
 * Findings and questions from flows the verdict leaves ungated never fail.
 */
import { mergePending } from "../decisions/pending.js";
import { DecisionNeeded, DeferredCheck, IdiomError } from "../errors.js";
import { blockingFindings, type FailOn } from "../fix/handoff/blocking.js";
import type { GateVerdict } from "../gate/types.js";
import type { PendingDecision } from "../schemas/pending-decision.js";
import type { CheckSummary } from "./check.js";

type Checked = { flow: string; summary: CheckSummary };

/**
 * The checked entries the severity gate reads, and the questions they raise.
 * Not covered: none (the change was not seen). Unjudged: every flow but the
 * ones without a usable comparison. A question raised by a gated flow stays
 * even when an ungated flow raised it too.
 */
export function gatedEntries<T extends Checked>(
  checked: readonly T[],
  verdict: GateVerdict | undefined,
): { gated: T[]; gatedDecisions: PendingDecision[]; decisionIds: Set<string> } {
  const ungated = new Set(verdict?.unjudgedFlows ?? []);
  const gated =
    verdict?.kind === "not-covered"
      ? []
      : checked.filter((entry) => !ungated.has(entry.flow));
  const gatedDecisions = mergePending(
    gated.flatMap((entry) => entry.summary.decisionNeeded ?? []),
  );
  // Every viewport of a pending reference question is the question, not an
  // ordinary failure.
  const decisionIds = new Set(
    gatedDecisions
      .filter((question) => question.kind === "reference-conflict")
      .flatMap((question) => question.findingIds ?? [question.id]),
  );
  return { gated, gatedDecisions, decisionIds };
}

/** The verdict rung: exit 3 by default, a warning under `--deferred warn`. */
export function handleVerdict(
  verdict: GateVerdict | undefined,
  policy: "fail" | "warn",
  write: (message: string) => void,
): void {
  if (verdict === undefined) return;
  if (policy === "warn") {
    write(
      `Warning: ${verdict.line}; continuing because --deferred warn was selected.`,
    );
    return;
  }
  write(verdict.line);
  throw new DeferredCheck();
}

/** Blocking findings (1), the verdict (3), then pending questions (4). */
export function gateExit(options: {
  verdict: GateVerdict | undefined;
  gated: readonly Checked[];
  gatedDecisions: readonly PendingDecision[];
  decisionIds: ReadonlySet<string>;
  failOn: FailOn;
  failOnJudged?: boolean | undefined;
  deferred: "fail" | "warn";
  writeErr: (message: string) => void;
}): void {
  const failing = blockingFindings(options.gated, {
    failOn: options.failOn,
    failOnJudged: options.failOnJudged,
    decisionIds: options.decisionIds,
  });
  if (failing.length)
    throw new IdiomError(
      `check failed: ${failing.length} new/open finding(s) at or above ${options.failOn}`,
    );
  handleVerdict(options.verdict, options.deferred, options.writeErr);
  if (options.failOn !== "never" && options.gatedDecisions.length)
    throw new DecisionNeeded();
}
