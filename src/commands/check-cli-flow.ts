/**
 * The named-flow branch of `idiom check` (`idiom check <flow>`, including
 * `--from`, `--latest`, `--ref` and `--stress`): the CLI layer over the
 * `checkCommand` engine (`check.ts`). It owns the single-summary output, the
 * stale baseline warning and the named-flow exit ladder. Validation, the
 * summary file and kept runs are the shared wrapper's (`check-cli.ts`).
 */
import { baselineStaleWarning } from "../baseline/render.js";
import { renderTimingLine, renderTimings } from "../capture/timings.js";
import { IdiomError } from "../errors.js";
import { severityGateEligible } from "../findings/gate.js";
import { jsonPayload } from "../interface/version.js";
import { checkCommand, renderCheckSummary } from "./check.js";
import {
  type CheckRun,
  deferralReason,
  failOnUnrecordedBaseline,
  handleDeferral,
  testsOtherCommit,
  withFailureJson,
} from "./check-cli.js";
import { checkJson } from "./check-json.js";
import { testedText } from "./check-tested.js";
import { checkDesignVerdict } from "./design-verdict.js";
import { handleErrored } from "./gate-exit.js";

export async function checkFlowCli(run: CheckRun): Promise<void> {
  const { context, flow, options, stress, summaryCwd, writeSummary } = run;
  const { writeOut, writeErr, withUpdate } = context;
  if (!flow)
    throw new IdiomError(
      "check requires a flow unless --changed or --gate is supplied",
    );
  const summary = await withFailureJson(options.json, flow, writeOut, () =>
    checkCommand({
      flow,
      ref: options.ref,
      tested: run.tested,
      salvageInterrupted: true,
      ...(stress === undefined ? {} : { stress }),
      project: run.project,
      cwd: context.cwd,
      from: options.from,
      latest: options.latest,
      baseline: options.baseline,
      baselineFile: options.baselineFile,
      all: options.all,
      sinceBaseline: options.sinceBaseline,
      prod: options.prod,
      port: options.port,
      refreshDesign: options.refreshDesign,
      probeBudgetMs: options.probeBudget,
      ...(options.reuseServer ? { reuseServer: true } : {}),
      emitTickets: options.emitTickets,
      advisory: options.advisory,
      isolatedRegistry: options.isolatedRegistry,
      scope: {
        states: options.states,
        viewports: options.viewports,
        schemes: options.schemes,
      },
      dependencies: context.review,
    }),
  );
  run.keep([summary.runDirectory]);
  if (testsOtherCommit(options) && summary.run !== undefined)
    writeErr(`tested: ${testedText(summary.run.tested)}`);
  writeOut(
    options.json === true
      ? jsonPayload(
          await withUpdate(
            checkJson(summary, {
              failOn: options.failOn,
              failOnJudged: options.failOnJudged,
              base: context.cwd ?? process.cwd(),
            }),
          ),
        )
      : renderCheckSummary(summary, {
          now: context.review.now?.(),
          ungrouped: options.ungrouped,
          top: options.top,
          all: options.all,
        }).trimEnd(),
  );
  writeErr(renderTimings(summary.timings));
  if (summary.findingNameWarning !== undefined)
    writeErr(summary.findingNameWarning);
  if (options.json !== true && summary.baseline !== undefined) {
    const warning = baselineStaleWarning(summary.baseline);
    if (warning !== undefined) writeErr(warning);
  }
  if (summary.timing !== undefined) writeErr(renderTimingLine(summary.timing));
  await writeSummary(
    checkDesignVerdict(summary, {
      failOn: options.failOn,
      failOnJudged: options.failOnJudged,
      base: summaryCwd,
    }),
    [{ flow, summary }],
  );
  failOnUnrecordedBaseline([{ summary }], writeErr);
  handleDeferral(
    summary.verdict === "deferred",
    options.deferred,
    writeErr,
    deferralReason([summary]),
  );
  const failing =
    options.failOn === "never"
      ? []
      : summary.findings.filter((finding) =>
          severityGateEligible(finding, options.failOn, options.failOnJudged),
        );
  if (failing.length > 0)
    throw new IdiomError(
      `check failed: ${failing.length} ${summary.baseline !== undefined || summary.preExisting !== undefined ? "new" : "open"} finding(s) at or above ${options.failOn}`,
    );
  handleErrored([{ flow, summary }], writeErr);
}
