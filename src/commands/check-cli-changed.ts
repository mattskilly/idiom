/**
 * The `--changed` branch of `idiom check`: the CLI layer over the
 * `checkChanged` engine (`check-changed.ts`). It owns the changed-selection
 * output, the combined timing line, the budget-reached line and the changed
 * exit ladder. Validation, the summary file and kept runs are the shared
 * wrapper's (`check-cli.ts`).
 */
import {
  combineCheckTimings,
  renderTimingLine,
  renderTimings,
} from "../capture/timings.js";
import { IdiomError } from "../errors.js";
import { severityGateEligible } from "../findings/gate.js";
import { jsonPayload } from "../interface/version.js";
import { humanFoundLine } from "../learn/misses.js";
import { renderCheckSummary } from "./check.js";
import { checkChanged, renderChangedSelection } from "./check-changed.js";
import {
  budgetReachedLine,
  type CheckRun,
  deferralReason,
  failOnUnrecordedBaseline,
  handleDeferral,
  probeCoverageAggregateLine,
  withFailureJson,
} from "./check-cli.js";
import { changedCheckJson } from "./check-json.js";
import { changedDesignVerdict } from "./design-verdict.js";
import { handleErrored } from "./gate-exit.js";

export async function checkChangedCli(run: CheckRun): Promise<void> {
  const { context, flow, options, changed, summaryCwd, writeSummary } = run;
  const { writeOut, writeErr, withUpdate } = context;
  // The CLI dispatches here only with --changed; this narrows the type.
  if (changed === undefined) throw new Error("checkChangedCli needs --changed");
  const output = await withFailureJson(options.json, flow, writeOut, () =>
    checkChanged({
      ...options,
      tested: run.tested,
      stress: undefined,
      salvageInterrupted: true,
      flow,
      changed,
      project: run.project,
      cwd: context.cwd,
      probeBudgetMs: options.probeBudget,
      // Enforced by default: the gate's budget unless --budget says.
      budget: { ms: options.budget },
      ...(options.reuseServer ? { reuseServer: true } : {}),
      scope: {
        states: options.states,
        viewports: options.viewports,
        schemes: options.schemes,
      },
      dependencies: context.review,
    }),
  );
  const checked = output.checks.filter((entry) => entry.status === "checked");
  run.keep(checked.map((entry) => entry.summary.runDirectory));
  writeOut(
    options.json
      ? jsonPayload(
          await withUpdate(
            changedCheckJson(output, {
              failOn: options.failOn,
              failOnJudged: options.failOnJudged,
              base: context.cwd ?? process.cwd(),
              tested: run.tested,
            }),
          ),
        )
      : [
          renderChangedSelection(output),
          ...checked.map((entry) =>
            [
              entry.summary.baselineNotApplied,
              renderCheckSummary(entry.summary, {
                ...options,
                humanFound: false,
                probeCoverageLine: false,
              }).trimEnd(),
            ]
              .filter(Boolean)
              .join("\n"),
          ),
          ...probeCoverageAggregateLine(checked),
          ...(() => {
            const summary = checked.find((entry) => entry.summary.humanFound)
              ?.summary.humanFound;
            return summary
              ? [humanFoundLine(summary, context.review.now?.() ?? new Date())]
              : [];
          })(),
        ].join("\n"),
  );
  for (const entry of checked) writeErr(renderTimings(entry.summary.timings));
  if (output.findingNameWarning !== undefined)
    writeErr(output.findingNameWarning);
  const timings = checked.flatMap((entry) =>
    entry.summary.timing ? [entry.summary.timing] : [],
  );
  if (timings.length > 1)
    for (const entry of checked)
      if (entry.summary.timing)
        writeErr(renderTimingLine(entry.summary.timing, entry.flow));
  if (timings.length)
    writeErr(
      renderTimingLine(
        timings.length === 1
          ? (timings[0] as (typeof timings)[number])
          : combineCheckTimings(
              timings,
              timings.reduce((sum, timing) => sum + timing.totalMs, 0),
            ),
      ),
    );
  if (output.budget?.reached) writeErr(budgetReachedLine(output));
  await writeSummary(
    changedDesignVerdict(output, {
      failOn: options.failOn,
      failOnJudged: options.failOnJudged,
      base: summaryCwd,
    }),
    checked,
    output.selection.git.resolvedBase,
    output.selection.git.head,
  );
  failOnUnrecordedBaseline(checked, writeErr);
  const hostDeferred = checked.some(
    (entry) => (entry.summary.timedOutTuples?.length ?? 0) > 0,
  );
  const budgetDeferred = output.budget?.reached === true;
  handleDeferral(
    hostDeferred ||
      budgetDeferred ||
      checked.some((entry) => entry.summary.verdict === "deferred"),
    options.deferred,
    writeErr,
    budgetDeferred && !hostDeferred
      ? "budget"
      : hostDeferred
        ? "host"
        : deferralReason(checked.map((entry) => entry.summary)),
  );
  const failing = checked
    .flatMap((entry) => entry.summary.findings)
    .filter((finding) =>
      severityGateEligible(finding, options.failOn, options.failOnJudged),
    );
  if (failing.length)
    throw new IdiomError(
      `check failed: ${failing.length} new/open finding(s) at or above ${options.failOn}`,
    );
  handleErrored(checked, writeErr);
}
