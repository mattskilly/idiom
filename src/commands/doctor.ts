import { leftoverServerMessage } from "../capture/server-registry.js";
import {
  type DoctorReport,
  type DoctorStep,
  interruptedRunLine,
} from "../doctor/run.js";
import { renderSurfaces } from "../doctor/surfaces.js";
import { recoveryLines } from "../playwright/recover.js";
import { renderFigmaDrift } from "../system/figma-drift.js";

export {
  type GateDoctorReport,
  renderGateDoctor,
  runGateDoctor,
} from "../doctor/gate.js";
export { type DoctorReport, runDoctor } from "../doctor/run.js";
export {
  inspectSurfaces,
  renderSurfaces,
  type SurfaceEntry,
  type SurfacesReport,
} from "../doctor/surfaces.js";

const MARK: Record<DoctorStep["status"], string> = {
  pass: "✓",
  fail: "✗",
  warn: "!",
  skip: "–",
};

export function renderDoctorReport(
  report: DoctorReport,
  options: {
    /** Say so when no condition is open; off where doctor is embedded. */
    noneOpenLine?: boolean;
  } = {},
): string {
  const subject = report.flow ?? "project";
  const width = Math.max(...report.steps.map((step) => step.id.length));
  const open = report.conditions ?? [];
  const lines = [
    `idiom doctor ${subject}: ${report.failure === undefined ? (open.length === 0 ? "ok" : `ok; ${open.length} open condition(s)`) : report.failure.message}`,
  ];
  for (const leftover of report.leftovers ?? [])
    lines.push(leftoverServerMessage(leftover));
  for (const run of report.interruptedRuns ?? [])
    lines.push(interruptedRunLine(run));
  if (report.liveRunRecovery !== undefined) {
    const { out, err } = recoveryLines(report.liveRunRecovery);
    lines.push(...out, ...err);
  }
  for (const step of report.steps) {
    lines.push(
      `${MARK[step.status]}  ${step.id.padEnd(width)}  ${`${step.ms}ms`.padStart(7)}  ${step.detail ?? ""}`.trimEnd(),
    );
    if (
      step.hint !== undefined &&
      (step.status === "fail" || step.status === "warn")
    )
      lines.push(`   ${"".padEnd(width)}  fix: ${step.hint}`);
  }
  const figma = renderFigmaDrift(report.figmaDrift, { includeCurrent: true });
  if (figma.length > 0) lines.push("", ...figma);
  if (open.length > 0 || options.noneOpenLine !== false)
    lines.push(
      "",
      ...(open.length === 0
        ? ["No open conditions from unattended runs."]
        : [
            `Open conditions (${open.length}):`,
            ...open.flatMap((condition) => [
              `  ${condition.line}${condition.advisory === true ? " (advisory)" : ""}`,
              condition.mode === "doctor"
                ? "    found now by doctor"
                : `    ${condition.ticket === undefined ? "" : `ticket ${condition.ticket}; `}seen ${condition.runs}× since ${condition.firstSeen.slice(0, 10)}, last ${condition.lastSeen.slice(0, 10)} by ${condition.mode}`,
            ]),
          ]),
    );
  if (report.surfaces !== undefined)
    lines.push("", ...renderSurfaces(report.surfaces));
  return `${lines.join("\n")}\n`;
}
