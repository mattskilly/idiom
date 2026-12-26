/**
 * `idiom doctor --gate`: will the build gate run here, and what would it do?
 * Reads the wiring, probes a wrapper, plans the gate (no server, browser or
 * capture) and, with --start, times the server. One verdict line.
 */
import { resolve } from "node:path";
import { SHARED_CONFIG } from "../autobuild/schema.js";
import { gateCommand } from "../autobuild/wiring.js";
import { formatDuration } from "../capture/timings.js";
import { RunFailure } from "../errors.js";
import {
  coverageGapDetail,
  coverageGapFix,
} from "../gate/coverage-gap-text.js";
import { type GatePlanOptions, planGate } from "../gate/plan.js";
import type { GateCoverageSuggestion, GateFile } from "../gate/types.js";
import type { GateVerdictKind } from "./gate-verdicts.js";
import {
  type GateWiring,
  type GateWiringSource,
  probeWrapper,
  readGateWiring,
  type WrapperProbe,
} from "./gate-wiring.js";
import { type DoctorDependencies, runDoctor } from "./run.js";

export type GateDoctorProblem = {
  kind: Exclude<GateVerdictKind, "ready">;
  line: string;
  fix?: string | undefined;
};

export type GateDoctorPlan =
  | {
      base: string;
      baseReason?: string | undefined;
      /** The gate would skip: no UI file changed. */
      skipped: boolean;
      changedUiFiles: Array<{
        path: string;
        kind?: string | undefined;
        /** `flow/state` ids that render it. */
        states: string[];
      }>;
      flows: string[];
      states: Array<{ flow: string; state: string; rank: string }>;
      /** Changed UI files no declared or captured state renders. */
      notCovered: string[];
      /** Draft states that would show the uncovered surface, when any match. */
      coverageSuggestions?: GateCoverageSuggestion[] | undefined;
      estimateMs?: number | undefined;
      budgetMs?: number | undefined;
      noHistory?: boolean | undefined;
      overBudget: boolean;
      /** Work trimmed to fit the budget. */
      skippedWork: number;
      baselines: Array<{
        flow: string;
        baseline: boolean;
        comparison?: string | undefined;
      }>;
    }
  | { error: string; hint?: string | undefined };

export type GateDoctorServer = {
  ok: boolean;
  /** Setup, build, start and ready, summed. */
  ms: number;
  failure?:
    | { step: string; detail?: string | undefined; hint?: string | undefined }
    | undefined;
};

export type GateDoctorReport = {
  ready: boolean;
  verdict: {
    kind: GateVerdictKind;
    line: string;
    fix?: string | undefined;
  };
  wiring: Omit<GateWiring, "root">;
  wrapper?: WrapperProbe | undefined;
  plan: GateDoctorPlan;
  server?: GateDoctorServer | undefined;
  /** Every failing condition, in verdict order; the first is the verdict. */
  problems: GateDoctorProblem[];
};

export type GateDoctorDependencies = {
  gate?: GatePlanOptions["dependencies"];
  wrapperTimeoutMs?: number | undefined;
  wrapperEnvironment?: NodeJS.ProcessEnv | undefined;
  doctor?: DoctorDependencies | undefined;
};

const WIRE = "idiom init --wire";
const SHOWN_FILES = 3;

function summarizePlan(
  planned: Awaited<ReturnType<typeof planGate>>,
): Exclude<GateDoctorPlan, { error: string }> {
  const ui = (planned.files as GateFile[]).filter((file) => file.ui);
  const changedUiFiles = ui.map((file) => ({
    path: file.path,
    ...(file.kind === undefined ? {} : { kind: file.kind }),
    states: file.states ?? [],
  }));
  // A changed route or component no declared state renders: the gate selects
  // nothing for it, and says nothing.
  const unrouted = ui
    .filter(
      (file) =>
        (file.kind === "route" || file.kind === "import") &&
        (file.states ?? []).length === 0,
    )
    .map((file) => file.path);
  if (planned.skipped)
    return {
      base: planned.base,
      skipped: true,
      changedUiFiles,
      flows: [],
      states: [],
      notCovered: unrouted,
      overBudget: false,
      skippedWork: 0,
      baselines: [],
    };
  const notCovered = [
    ...new Set([...unrouted, ...(planned.coverageGap?.files ?? [])]),
  ];
  return {
    base: planned.base,
    baseReason: planned.baseReason,
    skipped: false,
    changedUiFiles,
    flows: planned.flows,
    states: planned.states.map(({ flow, state, rank }) => ({
      flow,
      state,
      rank,
    })),
    notCovered,
    ...(planned.coverageGap?.suggestions === undefined
      ? {}
      : { coverageSuggestions: planned.coverageGap.suggestions }),
    estimateMs: planned.estimate.totalMs,
    budgetMs: planned.budgetMs,
    noHistory: planned.estimate.noHistory,
    overBudget:
      planned.minimumExceedsBudget ||
      planned.estimate.totalMs > planned.budgetMs,
    skippedWork: planned.skippedWork.length,
    baselines: planned.flows.map((flow) => ({
      flow,
      baseline: planned.baselines[flow] ?? false,
      ...(planned.comparisons[flow] === undefined
        ? {}
        : { comparison: planned.comparisons[flow].mode }),
    })),
  };
}

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

function wiringProblems(wiring: Omit<GateWiring, "root">): GateDoctorProblem[] {
  const autobuild = wiring.sources.find(
    (source) => source.source === "autobuild",
  );
  if (wiring.sources.length === 0 && wiring.autobuild2 !== undefined) {
    const { path } = wiring.autobuild2;
    const add = `add "${gateCommand}" to [verify].commands in ${path}`;
    const problem = wiring.problems[0];
    return [
      {
        kind: "not-wired",
        line: `gate: not wired (${problem ?? "no Idiom gate in [verify].commands and no workflow uses the Idiom Action"})`,
        fix: problem
          ? `fix ${path} by hand, then idiom doctor --gate`
          : // Wiring writes the shared config only.
            path === SHARED_CONFIG
            ? `${add}, or ${WIRE}`
            : add,
      },
    ];
  }
  if (wiring.sources.length === 0)
    return [
      wiring.problems.length
        ? {
            kind: "not-wired",
            line: `gate: not wired (${wiring.problems[0]})`,
            fix: "fix autobuild.toml so it parses, then idiom doctor --gate",
          }
        : {
            kind: "not-wired",
            line: "gate: not wired (no idiom-check step in autobuild.toml and no workflow uses the Idiom Action)",
            fix: WIRE,
          },
    ];
  if (autobuild === undefined) return [];
  const problems: GateDoctorProblem[] = [];
  if (autobuild.step === false)
    problems.push({
      kind: "not-wired",
      line: "gate: not wired ([commands].idiom-check is set but no [verify.idiom-check] step runs it)",
      fix: WIRE,
    });
  else if (autobuild.listed === false)
    problems.push({
      kind: "not-wired",
      line: "gate: not wired ([verify.idiom-check] is not in [verify].steps, so it never runs)",
      fix: 'add "idiom-check" to [verify].steps in autobuild.toml',
    });
  if (autobuild.resolves === "idiom-cli" && !autobuild.runsGate)
    problems.push({
      kind: "not-wired",
      line: `gate: not wired ([commands].idiom-check runs \`${autobuild.command}\`, not check --gate)`,
      fix: `set [commands].idiom-check to "${gateCommand}"`,
    });
  return problems;
}

/** Every failing condition, first-wins order: the first is the verdict. */
export function gateDoctorProblems(parts: {
  wiring: Omit<GateWiring, "root">;
  wrapper?: WrapperProbe | undefined;
  wrapperLabel?: string | undefined;
  plan: GateDoctorPlan;
  server?: GateDoctorServer | undefined;
}): GateDoctorProblem[] {
  const problems: GateDoctorProblem[] = [];
  const { plan } = parts;
  if ("error" in plan)
    problems.push({
      kind: "cannot-plan",
      line: `gate: cannot plan (${plan.error})`,
      fix: plan.hint ?? "idiom validate",
    });
  if (parts.wrapper?.outcome === "refuses") {
    const label = parts.wrapperLabel ?? "wrapper";
    problems.push({
      kind: "wrapper-refuses",
      line: `gate: wrapper refuses check (${label}: "${parts.wrapper.message ?? `exit ${parts.wrapper.exitCode}`}")`,
      fix: `let ${label} pass check --gate through to idiom, or ${parts.wiring.autobuild2 === undefined ? "set [commands].idiom-check to" : "replace its [verify].commands entry with"} "${gateCommand}"`,
    });
  }
  problems.push(...wiringProblems(parts.wiring));
  if (parts.server !== undefined && !parts.server.ok) {
    const failure = parts.server.failure;
    problems.push({
      kind: "server",
      line: `gate: server does not start (${failure?.step ?? "start"}${failure?.detail ? `: ${failure.detail}` : ""})`,
      ...(failure?.hint === undefined ? {} : { fix: failure.hint }),
    });
  }
  if (!("error" in plan)) {
    if (plan.notCovered.length) {
      const shown = plan.notCovered.slice(0, SHOWN_FILES).join(", ");
      const more = plan.notCovered.length - SHOWN_FILES;
      problems.push({
        kind: "not-covered",
        line: `gate: not covered: ${shown}${more > 0 ? `, +${more} more` : ""}`,
        fix:
          plan.coverageSuggestions === undefined
            ? `add a state whose url renders ${plan.notCovered.length === 1 ? plan.notCovered[0] : "each file"}, or capture the states without one`
            : coverageGapFix({ suggestions: plan.coverageSuggestions }),
      });
    }
    if (
      plan.overBudget &&
      plan.estimateMs !== undefined &&
      plan.budgetMs !== undefined
    )
      problems.push({
        kind: "over-budget",
        line: `gate: over budget (est. ${formatDuration(plan.estimateMs)} of ${formatDuration(plan.budgetMs)} budget)`,
        fix: `raise checks.gate.budgetMs in .idiom/project.json above ${plan.estimateMs}, or run idiom check ${plan.flows[0] ?? "<flow>"} --since-baseline in nightly`,
      });
    const selected = new Set(plan.states.map((state) => state.flow));
    const unjudged = plan.baselines.filter(
      (entry) => selected.has(entry.flow) && entry.comparison === "none",
    );
    if (unjudged.length)
      problems.push({
        kind: "unjudged",
        line: `gate: unjudged: no baseline for ${unjudged.map((entry) => entry.flow).join(", ")}`,
        fix: unjudged
          .map((entry) => `idiom baseline record ${entry.flow}`)
          .join("; "),
      });
  }
  return problems;
}

/** The verdict: the first problem, else ready. */
export function gateDoctorVerdict(
  problems: GateDoctorProblem[],
  plan: GateDoctorPlan,
): GateDoctorReport["verdict"] {
  const first = problems[0];
  if (first !== undefined) return first;
  if ("error" in plan) return { kind: "ready", line: "gate: ready" };
  if (plan.skipped)
    return {
      kind: "ready",
      line: `gate: ready (no UI changes since ${plan.base}; the gate skips)`,
    };
  return {
    kind: "ready",
    line: `gate: ready (${plural(plan.states.length, "state")}, est. ${formatDuration(plan.estimateMs ?? 0)} of ${formatDuration(plan.budgetMs ?? 0)})`,
  };
}

const STARTUP_STEPS = new Set(["setup", "build", "start", "ready"]);

export async function runGateDoctor(options: {
  project?: string | undefined;
  cwd?: string | undefined;
  flow?: string | undefined;
  /** `--changed <base>`; default: the gate's own base. */
  changed?: string | undefined;
  /** Also start the configured server and time readiness. */
  start?: boolean | undefined;
  port?: number | undefined;
  dependencies?: GateDoctorDependencies | undefined;
}): Promise<GateDoctorReport> {
  const cwd = options.cwd ?? process.cwd();
  const start =
    options.project === undefined ? cwd : resolve(cwd, options.project);
  const { root, ...wiring } = await readGateWiring(start);
  const autobuild: GateWiringSource | undefined = wiring.sources.find(
    (source) => source.source === "autobuild",
  );
  const wrapper =
    autobuild?.resolves === "wrapper"
      ? await probeWrapper({
          command: autobuild.command,
          cwd: root,
          timeoutMs: options.dependencies?.wrapperTimeoutMs,
          environment: options.dependencies?.wrapperEnvironment,
        })
      : undefined;
  let plan: GateDoctorPlan;
  try {
    plan = summarizePlan(
      await planGate({
        project: options.project,
        cwd: options.cwd,
        flow: options.flow,
        base: options.changed,
        dependencies: options.dependencies?.gate,
      }),
    );
  } catch (error) {
    plan = {
      error:
        (error instanceof Error ? error.message : String(error)).split(
          "\n",
        )[0] ?? "",
      ...(error instanceof RunFailure ? { hint: error.hint } : {}),
    };
  }
  let server: GateDoctorServer | undefined;
  if (options.start === true) {
    const report = await runDoctor({
      flow: options.flow,
      project: options.project,
      cwd: options.cwd,
      port: options.port,
      surfaces: false,
      dependencies: options.dependencies?.doctor,
    });
    // Unreadable rulings don't stop the server; plain doctor reports them.
    const failed = report.steps.find(
      (step) => step.status === "fail" && step.id !== "rulings",
    );
    server = {
      ok: failed === undefined,
      ms: report.steps
        .filter((step) => STARTUP_STEPS.has(step.id))
        .reduce((sum, step) => sum + step.ms, 0),
      ...(failed === undefined
        ? {}
        : {
            failure: {
              step: failed.id,
              detail: failed.detail ?? "",
              hint: failed.hint ?? "",
            },
          }),
    };
  }
  const problems = gateDoctorProblems({
    wiring,
    wrapper,
    wrapperLabel: autobuild?.label,
    plan,
    server,
  });
  const verdict = gateDoctorVerdict(problems, plan);
  return {
    ready: verdict.kind === "ready",
    verdict,
    wiring,
    ...(wrapper === undefined ? {} : { wrapper }),
    plan,
    ...(server === undefined ? {} : { server }),
    problems,
  };
}

function wiringLine(source: GateWiringSource): string {
  const where =
    source.source === "autobuild"
      ? `${source.path} ${source.schema === "2.x" ? "[verify].commands" : "[commands].idiom-check"}`
      : source.path;
  const resolves =
    source.resolves === "wrapper"
      ? `wrapper: ${source.label}`
      : source.source === "github-action"
        ? "Idiom Action"
        : "Idiom CLI";
  const notes = [
    source.step === false ? "no [verify.idiom-check] step" : undefined,
    source.listed === false ? "not in [verify].steps" : undefined,
    source.stepKind === undefined
      ? undefined
      : `step kind ${source.stepKind}${source.skill ? `, skill ${source.skill}` : ""}`,
  ].filter((note) => note !== undefined);
  return `  ${where}: ${source.command} (${resolves})${notes.length ? `; ${notes.join("; ")}` : ""}`;
}

function wrapperLine(probe: WrapperProbe): string {
  const took = formatDuration(probe.ms);
  switch (probe.outcome) {
    case "accepts":
      return `Wrapper probe: \`${probe.command}\` accepts (exit 0, ${took})`;
    case "refuses":
      return `Wrapper probe: \`${probe.command}\` refuses (exit ${probe.exitCode}, ${took}): ${probe.message ?? "no output"}`;
    case "timeout":
      return `Wrapper probe: \`${probe.command}\` unverified: no answer in ${took}, stopped`;
    case "error":
      return `Wrapper probe: \`${probe.command}\` unverified: ${probe.message ?? "could not run"}`;
  }
}

/** The human report; the verdict and its Fix: line come last. */
export function renderGateDoctor(report: GateDoctorReport): string {
  const lines: string[] = ["Wiring:"];
  if (report.wiring.sources.length === 0) lines.push("  none found");
  for (const source of report.wiring.sources) lines.push(wiringLine(source));
  for (const problem of report.wiring.problems) lines.push(`  ! ${problem}`);
  if (report.wrapper !== undefined) lines.push(wrapperLine(report.wrapper));
  const { plan } = report;
  if ("error" in plan) lines.push(`Plan: could not plan: ${plan.error}`);
  else {
    lines.push(
      `Base: ${plan.base}${plan.baseReason ? ` (${plan.baseReason})` : ""}`,
    );
    const notCovered = new Set(plan.notCovered);
    if (plan.changedUiFiles.length === 0) lines.push("Changed UI files: none");
    else {
      lines.push("Changed UI files:");
      for (const file of plan.changedUiFiles)
        lines.push(
          `  ${file.path}: ${notCovered.has(file.path) || file.states.length === 0 ? "not covered" : file.states.join(", ")}`,
        );
    }
    for (const path of plan.notCovered)
      if (!plan.changedUiFiles.some((file) => file.path === path))
        lines.push(`  ${path}: not covered`);
    if (plan.coverageSuggestions !== undefined) {
      lines.push("Suggested states:");
      for (const line of coverageGapDetail({
        suggestions: plan.coverageSuggestions,
      }))
        lines.push(`  ${line}`);
    }
    if (!plan.skipped) {
      lines.push(
        `Selected: ${plan.states.length ? plan.states.map((state) => `${state.flow}/${state.state} (${state.rank})`).join(", ") : "none"}`,
      );
      if (plan.estimateMs !== undefined && plan.budgetMs !== undefined)
        lines.push(
          `Estimate: est. ${formatDuration(plan.estimateMs)} of ${formatDuration(plan.budgetMs)} budget${plan.noHistory ? " (no history)" : ""}${plan.skippedWork ? `; ${plan.skippedWork} item(s) trimmed` : ""}`,
        );
      if (plan.baselines.length)
        lines.push(
          `Baselines: ${plan.baselines.map((entry) => `${entry.flow}: ${entry.baseline ? "yes" : "no"}${entry.comparison ? ` (${entry.comparison})` : ""}`).join("; ")}`,
        );
    }
  }
  if (report.server !== undefined)
    lines.push(
      report.server.ok
        ? `Server: ready in ${formatDuration(report.server.ms)}`
        : `Server: failed at ${report.server.failure?.step ?? "start"}${report.server.failure?.detail ? `: ${report.server.failure.detail}` : ""}`,
    );
  lines.push("", report.verdict.line);
  if (report.verdict.fix !== undefined)
    lines.push(`Fix: ${report.verdict.fix}`);
  return `${lines.join("\n")}\n`;
}
