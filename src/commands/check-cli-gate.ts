/**
 * The `--gate` branch of `idiom check`: the CLI layer over the `checkGate`
 * engine (`check-gate.ts`). It owns the gate's skip and plan-only outputs,
 * handoff rounds, the gate receipt and the gate's exit ladder. Validation,
 * the summary file and kept runs are the shared wrapper's (`check-cli.ts`).
 */
import {
  renderGateTimingLine,
  renderTimingLine,
  renderTimings,
} from "../capture/timings.js";
import { UnattendedFailure } from "../errors.js";
import { writeHandoffRound } from "../fix/handoff/write.js";
import { gateVerdict, renderGatePlan } from "../gate/render.js";
import { jsonPayload } from "../interface/version.js";
import { humanFoundLine } from "../learn/misses.js";
import { recordGateReceipt } from "../receipt/build.js";
import {
  breakingConditions,
  integrityCleared,
} from "../unattended/condition.js";
import { renderCheckSummary } from "./check.js";
import {
  type CheckRun,
  deferralReason,
  failOnUnrecordedBaseline,
  handleDeferral,
  probeCoverageAggregateLine,
  recordGateConditions,
  withFailureJson,
} from "./check-cli.js";
import { checkGate, integrityConditions } from "./check-gate.js";
import { gatePlanOnlyJson, gateRunJson, gateSkipJson } from "./check-json.js";
import { gateSkipDesignVerdict } from "./design-verdict.js";
import { gatedEntries, gateExit, handleVerdict } from "./gate-exit.js";

export async function checkGateCli(run: CheckRun): Promise<void> {
  const { context, flow, options, changed, writeSummary } = run;
  const { writeOut, writeErr, withUpdate } = context;
  const gateStarted = performance.now();
  const handoffCwd = context.cwd ?? process.cwd();
  const result = await withFailureJson(options.json, flow, writeOut, () =>
    checkGate({
      ...options,
      tested: run.tested,
      stress: undefined,
      salvageInterrupted: true,
      flow,
      changed,
      project: run.project,
      cwd: context.cwd,
      probeBudgetMs: options.probeBudget,
      budgetMs: options.budget,
      reuseServer: options.reuseServer,
      scope: {
        states: options.states,
        viewports: options.viewports,
        schemes: options.schemes,
      },
      // Plan-only prints the plan to stdout instead.
      onPlan: options.planOnly
        ? undefined
        : (lines) => {
            for (const line of lines) writeErr(line);
          },
      dependencies: context.review,
      integrityDependencies: context.integrity,
    }),
  );
  if (result.skipped) {
    const handoff =
      options.handoff === undefined
        ? undefined
        : await writeHandoffRound({
            dir: options.handoff,
            cwd: handoffCwd,
            projectDirectory: handoffCwd,
            base: result.base,
            failOn: options.failOn,
            skipLine: result.line,
            totalMs: performance.now() - gateStarted,
          });
    writeOut(
      options.json
        ? jsonPayload(
            await withUpdate({
              ...gateSkipJson(result, {
                failOn: options.failOn,
                tested: run.tested,
              }),
              ...(handoff === undefined ? {} : { handoff: handoff.json }),
            }),
          )
        : result.line,
    );
    await writeSummary(
      gateSkipDesignVerdict(result, { failOn: options.failOn }),
      [],
      result.resolvedBase,
      result.head,
    );
    // No UI changed, but a check setting may have been loosened.
    const integrity = result.integrity;
    // Reported even when clean: the run clears what it no longer sees.
    if (integrity !== undefined) {
      // The verdict line states a loosening; vendored edits are advisory.
      await recordGateConditions(run, {
        projectDirectory:
          result.stateProjectDirectory ?? result.projectDirectory,
        observed: integrityConditions(integrity),
        cleared: integrityCleared(),
      });
      if (integrity.loosened.length > 0)
        handleVerdict(
          gateVerdict({
            unjudged: [],
            loosened: integrity.loosened,
            presumeAgent: integrity.presumeAgent,
          }),
          options.deferred,
          writeErr,
        );
    }
    return;
  }
  if ("planOnly" in result) {
    writeOut(
      options.json
        ? jsonPayload(await withUpdate(gatePlanOnlyJson(result)))
        : renderGatePlan(result.plan).join("\n"),
    );
    return;
  }
  const output = result.changed;
  const checked = output.checks.filter((entry) => entry.status === "checked");
  run.keep(checked.map((entry) => entry.summary.runDirectory));
  const gateJson = gateRunJson(result, {
    failOn: options.failOn,
    failOnJudged: options.failOnJudged,
    base: context.cwd ?? process.cwd(),
    tested: run.tested,
  });
  // Flows the verdict leaves unjudged never gate: not their findings,
  // not their questions (still listed in the JSON), not the handoff.
  const { gated, gatedDecisions, decisionIds } = gatedEntries(
    checked,
    result.verdict,
  );
  const handoff =
    options.handoff === undefined
      ? undefined
      : await writeHandoffRound({
          dir: options.handoff,
          cwd: handoffCwd,
          projectDirectory: result.projectDirectory,
          base: output.selection.git.resolvedBase,
          head: output.selection.git.head,
          failOn: options.failOn,
          failOnJudged: options.failOnJudged,
          decisionIds,
          checked: gated,
          totalMs: performance.now() - gateStarted,
        });
  writeOut(
    options.json
      ? jsonPayload(
          await withUpdate({
            ...gateJson,
            ...(handoff === undefined ? {} : { handoff: handoff.json }),
          }),
        )
      : [
          `idiom check --gate: checked ${output.checkedStates} state(s).`,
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
  for (const entry of checked)
    if (entry.summary.timing && checked.length > 1)
      writeErr(renderTimingLine(entry.summary.timing, entry.flow));
  writeErr(renderGateTimingLine(result.timing));
  await writeSummary(
    gateJson.designVerdict,
    checked,
    output.selection.git.resolvedBase,
    output.selection.git.head,
  );
  // A setup break outranks findings: the gate exits 2 with its line.
  const conditions = await recordGateConditions(run, {
    projectDirectory: result.projectDirectory,
    config: result.unattended,
    observed: result.conditions,
    cleared: result.cleared,
  });
  // A verdict's condition is recorded and ticketed, but exits 3 below.
  const breaking = breakingConditions(conditions.conditions);
  if (breaking.length > 0) throw new UnattendedFailure(breaking);
  failOnUnrecordedBaseline(checked, writeErr);
  try {
    const learnWarning = await recordGateReceipt({
      checked,
      gated,
      gatedDecisions,
      decisionIds,
      verdict: result.verdict,
      deferredPolicy: options.deferred,
      failOn: options.failOn,
      failOnJudged: options.failOnJudged,
      base: output.selection.git.resolvedBase,
      skippedWork: result.plan.skippedWork.length,
      projectDirectory: result.projectDirectory,
    });
    if (learnWarning !== undefined) writeErr(learnWarning);
  } catch (error) {
    writeErr(
      `Warning: receipt could not be recorded: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  handleDeferral(
    checked.some((entry) => entry.summary.verdict === "deferred"),
    options.deferred,
    writeErr,
    deferralReason(checked.map((entry) => entry.summary)),
  );
  gateExit({
    verdict: result.verdict,
    gated,
    gatedDecisions,
    decisionIds,
    checked,
    failOn: options.failOn,
    failOnJudged: options.failOnJudged,
    deferred: options.deferred,
    writeErr,
  });
}
