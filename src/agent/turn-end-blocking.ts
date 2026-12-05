import type { SummaryFinding } from "../baseline/summary.js";
import type { CheckSummary } from "../commands/check.js";
import { blockingFindings } from "../fix/handoff/blocking.js";

export type TurnEndFailOn = "blocker" | "major" | "minor";

/**
 * New measured findings at or above `failOn`, in flows with a usable baseline.
 * Acknowledgements are resolved upstream and excluded by `blockingFindings`;
 * an accept is a repair judgment and does not waive a finding.
 */
export function turnEndBlocking(
  checked: ReadonlyArray<{ flow: string; summary: CheckSummary }>,
  failOn: TurnEndFailOn,
): {
  blocking: Array<{ flow: string; finding: SummaryFinding }>;
  unjudgedFlows: string[];
} {
  return {
    blocking: blockingFindings(
      checked.filter((entry) => entry.summary.baselineNotApplied === undefined),
      { failOn },
    ),
    unjudgedFlows: checked
      .filter((entry) => entry.summary.baselineNotApplied !== undefined)
      .map((entry) => entry.flow),
  };
}
