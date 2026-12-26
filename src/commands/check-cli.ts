/**
 * The shared exit path for `idiom check`'s three CLI branches. It owns the
 * options type, cross-flag validation, the `--summary-md` writer, keeping
 * runs on every exit, gate condition recording and the exit rungs the
 * branches share. The branches are `check-cli-gate.ts` (`--gate`),
 * `check-cli-changed.ts` (`--changed`) and `check-cli-flow.ts` (a named
 * flow); the engines they call are `check.ts`, `check-gate.ts` and
 * `check-changed.ts`.
 */
import { rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { probeReachLine } from "../coverage/probe.js";
import { DeferredCheck, IdiomError, RunFailure } from "../errors.js";
import type { DesignVerdict } from "../interface/contracts.js";
import { jsonPayload } from "../interface/version.js";
import {
  findOptionalProjectDirectory,
  resolveProjectArgument,
} from "../project.js";
import {
  type KeepBuildRunsDependencies,
  keepBuildRuns,
} from "../report/kept-runs.js";
import {
  renderSummaryMarkdown,
  type SummaryChecked,
  summaryLinker,
  writeSummaryMarkdown,
} from "../report/summary-md.js";
import type { ReviewDependencies } from "../review/run.js";
import { type StressProfile, stressProfiles } from "../schemas/project.js";
import { isStressProfile } from "../stress/select.js";
import type { ClearedScope, Condition } from "../unattended/condition.js";
import { reportConditions } from "../unattended/file.js";
import type { UpdateNotice } from "../update/notice.js";
import { loadProjectContext } from "../validation.js";
import { IDIOM_VERSION } from "../version.js";
import type { CheckSummary } from "./check.js";
import type { ChangedCheckResult } from "./check-changed.js";
import type { checkGate } from "./check-gate.js";
import { aggregateProbeCoverage } from "./check-json.js";
import {
  expectBaseFailure,
  resolveTested,
  type TestedCommit,
  type TestedDependencies,
  testedText,
} from "./check-tested.js";

/** `idiom check`'s parsed options. */
export type CheckCliOptions = {
  summaryMd?: string;
  artifactUrl?: string;
  changed?: true | string;
  stress?: true | string;
  ref?: string;
  expectBase?: string;
  gate?: boolean;
  planOnly?: boolean;
  budget?: number;
  handoff?: string;
  reuseServer?: boolean;
  refreshDesign?: boolean;
  probeBudget?: number;
  isolatedRegistry?: boolean;
  from?: string;
  latest?: boolean;
  prod?: boolean;
  port?: number;
  baseline?: string;
  baselineFile?: string;
  sinceBaseline?: boolean;
  emitTickets?: string;
  advisory?: boolean;
  json?: boolean;
  ungrouped?: boolean;
  top?: number;
  all?: boolean;
  states?: string;
  viewports?: string;
  schemes?: string;
  failOnJudged: boolean;
  deferred: "fail" | "warn";
  failOn: "blocker" | "major" | "minor" | "never";
};

/** Test seam for keeping a linked worktree's check runs in the primary checkout. */
export type CheckKeptRunsDependencies = {
  gitTopology?: import("../verify/baseline.js").GitTopology | undefined;
  copy?: KeepBuildRunsDependencies["copy"];
  lockWaitMs?: number | undefined;
  now?: (() => Date) | undefined;
};

/** What `check` needs from the program: writers, notices and test seams. */
export type CheckContext = {
  cwd: string | undefined;
  writeOut: (message: string) => void;
  writeErr: (message: string) => void;
  /** Spreads `update` into a JSON result only when a newer version exists. */
  withUpdate: <T extends object>(
    value: T,
  ) => Promise<T | (T & { update: UpdateNotice })>;
  review: ReviewDependencies;
  integrity: Parameters<typeof checkGate>[0]["integrityDependencies"];
  keptRuns: CheckKeptRunsDependencies | undefined;
  /** Test seam for resolving the tested commit. */
  tested: TestedDependencies | undefined;
};

/** One `check` invocation as a branch sees it, after validation. */
export type CheckRun = {
  context: CheckContext;
  flow: string | undefined;
  options: CheckCliOptions;
  project: string | undefined;
  changed: true | string | undefined;
  stress: true | StressProfile | undefined;
  summaryCwd: string;
  /** HEAD and its distance from the base, resolved before the branch ran. */
  tested: TestedCommit;
  writeSummary(
    verdict: DesignVerdict,
    checkedFlows: readonly SummaryChecked[],
    base?: string,
    head?: string,
  ): Promise<void>;
  /** The finished run directories to keep, whatever the exit after this. */
  keep(runDirectories: readonly string[]): void;
};

/**
 * Validates the flags, prepares the summary file, then runs one branch. A
 * finished run in a linked worktree is also kept in the primary checkout,
 * whatever the exit; a run that never finished keeps nothing.
 */
export async function runCheck(
  context: CheckContext,
  input: {
    flow: string | undefined;
    options: CheckCliOptions;
    project: string | undefined;
  },
  branch: (run: CheckRun) => Promise<void>,
): Promise<void> {
  const { flow, options, project } = input;
  const { writeErr } = context;
  let keptRunDirectories: readonly string[] = [];
  try {
    const changed = options.changed;
    const stress = checkStressOption(options);
    if (
      options.ref !== undefined &&
      (options.from !== undefined ||
        options.latest ||
        changed !== undefined ||
        options.gate ||
        options.reuseServer)
    )
      throw new IdiomError(
        "--ref cannot be combined with --from, --latest, --changed, --gate or --reuse-server; it requires a fresh named-flow capture",
      );
    if (
      options.budget !== undefined &&
      options.gate !== true &&
      changed === undefined
    )
      throw new IdiomError("--budget requires --gate or --changed");
    // A bare number parses as milliseconds; a sub-second run budget is
    // never what a fresh --changed capture means (`--budget 30` → 30m?).
    if (
      options.gate !== true &&
      changed !== undefined &&
      options.budget !== undefined &&
      options.budget < 1000
    )
      throw new IdiomError(
        `--budget ${options.budget} is ${options.budget}ms; give a unit, e.g. --budget ${options.budget}m`,
      );
    if (options.expectBase !== undefined && testsOtherCommit(options))
      throw new IdiomError(
        "--expect-base cannot be combined with --from, --latest or --ref; it is about the working tree's HEAD",
      );
    if (options.planOnly === true && options.gate !== true)
      throw new IdiomError("--plan-only requires --gate");
    if (options.artifactUrl !== undefined) {
      if (options.summaryMd === undefined)
        throw new IdiomError("--artifact-url requires --summary-md");
      let protocol: string | undefined;
      try {
        protocol = new URL(options.artifactUrl).protocol;
      } catch {
        protocol = undefined;
      }
      if (protocol !== "http:" && protocol !== "https:")
        throw new IdiomError(
          `--artifact-url must be an http(s) URL: ${options.artifactUrl}`,
        );
    }
    if (options.summaryMd !== undefined && options.planOnly === true)
      throw new IdiomError(
        "--summary-md cannot be combined with --plan-only; it summarizes a check that ran",
      );
    const summaryCwd = context.cwd ?? process.cwd();
    const summaryFile =
      options.summaryMd === undefined
        ? undefined
        : resolve(summaryCwd, options.summaryMd);
    // A run that cannot happen never leaves an older verdict behind.
    if (summaryFile !== undefined) await rm(summaryFile, { force: true });
    const writeSummary = async (
      verdict: DesignVerdict,
      checkedFlows: readonly SummaryChecked[],
      base?: string,
      head?: string,
    ) => {
      if (summaryFile === undefined) return;
      try {
        await writeSummaryMarkdown(
          summaryFile,
          renderSummaryMarkdown({
            verdict,
            checked: checkedFlows,
            base,
            head,
            link: summaryLinker({
              summaryFile,
              cwd: summaryCwd,
              artifactUrl: options.artifactUrl,
            }),
            idiomVersion: IDIOM_VERSION,
          }),
        );
      } catch (error) {
        writeErr(
          `Warning: summary could not be written: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };
    if (options.handoff !== undefined) {
      if (options.gate !== true)
        throw new IdiomError("--handoff requires --gate");
      if (options.planOnly === true)
        throw new IdiomError(
          "--handoff cannot be combined with --plan-only; it records gate runs",
        );
      if (options.failOn === "never")
        throw new IdiomError(
          "--handoff needs a severity gate; drop --fail-on never",
        );
    }
    const { tested, refusal } = await resolveTested({
      directory: await checkDirectory(project, context.cwd),
      expectBase: options.expectBase,
      ...context.tested,
    });
    if (refusal !== undefined)
      await withFailureJson(options.json, flow, context.writeOut, async () => {
        throw expectBaseFailure(refusal, options.expectBase ?? "");
      });
    // Before any capture, so a log names the commit even if the run dies. A
    // stored or --ref run tests another commit; its branch prints that one.
    if (!testsOtherCommit(options) && options.planOnly !== true)
      writeErr(`tested: ${testedText(tested)}`);
    await branch({
      context,
      flow,
      options,
      project,
      changed,
      stress,
      summaryCwd,
      tested,
      writeSummary,
      keep: (runDirectories) => {
        keptRunDirectories = runDirectories;
      },
    });
  } finally {
    await keepCheckRuns(context, keptRunDirectories);
  }
}

/** `--from`, `--latest` and `--ref` check a commit other than HEAD's tree. */
export function testsOtherCommit(options: CheckCliOptions): boolean {
  return (
    options.from !== undefined ||
    options.latest === true ||
    options.ref !== undefined
  );
}

/** The project directory, else where the search began: the engine reports a missing project. */
async function checkDirectory(
  project: string | undefined,
  cwd: string | undefined,
): Promise<string> {
  const start = resolveProjectArgument(project, cwd);
  return (await findOptionalProjectDirectory(start)) ?? start;
}

/** Keep finished check runs from a linked worktree; never throws. */
async function keepCheckRuns(
  context: CheckContext,
  runDirectories: readonly string[],
): Promise<void> {
  const directories = runDirectories.filter((directory) => directory !== "");
  const first = directories[0];
  if (first === undefined) return;
  // <project>/.idiom/reports/<runId>
  const projectDirectory = dirname(dirname(dirname(resolve(first))));
  await keepBuildRuns({
    projectDirectory,
    runDirectories: directories,
    config: async () =>
      (await loadProjectContext({ project: projectDirectory })).project
        .buildRuns,
    gitTopology: context.keptRuns?.gitTopology,
    now: context.keptRuns?.now,
    warn: context.writeErr,
    dependencies: {
      copy: context.keptRuns?.copy,
      lockWaitMs: context.keptRuns?.lockWaitMs,
    },
  });
}

/**
 * Records the gate's unattended conditions and writes their messages, plus
 * the line of each vendored-file condition (advisory; the verdict line
 * states a loosening). Only the gate records conditions.
 */
export async function recordGateConditions(
  run: CheckRun,
  input: {
    projectDirectory: string;
    config?: Parameters<typeof reportConditions>[0]["config"];
    observed: readonly Condition[];
    cleared: readonly ClearedScope[];
  },
): ReturnType<typeof reportConditions> {
  const { context } = run;
  const report = await reportConditions({
    mode: "gate",
    projectDirectory: input.projectDirectory,
    ...(input.config === undefined ? {} : { config: input.config }),
    observed: input.observed,
    cleared: input.cleared,
    environment: context.review.environment,
    now: context.review.now?.(),
  });
  for (const message of report.messages) context.writeErr(message);
  for (const condition of report.conditions)
    if (condition.cause === "vendored") context.writeErr(condition.line);
  return report;
}

/** A flow whose baseline could not be recorded fails the check (exit 1). */
export function failOnUnrecordedBaseline(
  entries: readonly { summary: CheckSummary }[],
  writeErr: (message: string) => void,
): void {
  if (!entries.some((entry) => entry.summary.baselineNotRecorded)) return;
  for (const entry of entries)
    if (entry.summary.baselineNotRecorded)
      writeErr(entry.summary.baselineNotRecorded.message);
  throw new PartialCheckFailure();
}

/**
 * With --json, a run that could not happen still prints machine-readable
 * output on stdout; the failure is then rethrown for stderr and the exit code.
 */
export class PartialCheckFailure extends Error {}

export async function withFailureJson<T>(
  json: boolean | undefined,
  flow: string | undefined,
  writeOut: (message: string) => void,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (json === true && error instanceof RunFailure)
      writeOut(
        jsonPayload({
          ...(flow === undefined ? {} : { flow }),
          failure: error.failureJson(),
        }),
      );
    throw error;
  }
}

/** One `probe coverage:` line over every checked flow, when any probed. */
export function probeCoverageAggregateLine(
  checked: Array<{ summary: CheckSummary }>,
): string[] {
  const reach = aggregateProbeCoverage(checked);
  return reach === undefined ? [] : [probeReachLine(reach).line];
}

export function handleDeferral(
  deferred: boolean,
  policy: "fail" | "warn",
  write: (message: string) => void,
  reason: "host" | "budget" | "probe" = "host",
): void {
  if (!deferred) return;
  if (policy !== "warn") throw new DeferredCheck();
  write(
    reason === "probe"
      ? "Warning: the interaction probe reached none of the flow's controls; probe-dependent rules not judged (deferred). Continuing severity gates because --deferred warn was selected."
      : `Warning: ${reason === "budget" ? "budget reached" : "host busy"}; review is incomplete (deferred). Continuing severity gates because --deferred warn was selected.`,
  );
}

/** "probe" when every deferral among these summaries is a probe that reached nothing. */
export function deferralReason(
  summaries: ReadonlyArray<
    Pick<
      CheckSummary,
      "verdict" | "probeNotJudged" | "timedOutTuples" | "budgetTuples"
    >
  >,
): "host" | "budget" | "probe" {
  const deferred = summaries.filter(
    (summary) => summary.verdict === "deferred",
  );
  if (deferred.some((summary) => summary.budgetTuples?.length)) return "budget";
  return deferred.length > 0 &&
    deferred.every(
      (summary) =>
        summary.probeNotJudged !== undefined && !summary.timedOutTuples?.length,
    )
    ? "probe"
    : "host";
}

/** `check --changed`'s stderr line when its run budget ran out. */
export function budgetReachedLine(
  output: Pick<ChangedCheckResult, "budget" | "checkedStates" | "selection">,
): string {
  const notReached = output.budget?.notReached ?? [];
  return `budget reached: checked ${output.checkedStates} of ${output.selection.selected.length} states; not reached: ${notReached.map((state) => `${state.flow}/${state.state}`).join(", ")}`;
}

/**
 * `check --stress [profile]`: the flag as a profile, `true` for the
 * configured list, or undefined. An unknown value is often the flow the
 * optional argument swallowed; refused with the flags it cannot meet.
 */
export function checkStressOption(options: {
  stress?: true | string | undefined;
  gate?: boolean | undefined;
  changed?: true | string | undefined;
  from?: string | undefined;
  latest?: boolean | undefined;
  ref?: string | undefined;
}): true | StressProfile | undefined {
  const { stress } = options;
  if (stress === undefined) return undefined;
  if (stress !== true && !isStressProfile(stress))
    throw new IdiomError(
      `--stress: unknown profile ${JSON.stringify(stress)}; use one of ${stressProfiles.join(", ")}, or none for all (put the flow before --stress: idiom check <flow> --stress)`,
    );
  if (options.gate === true || options.changed !== undefined)
    throw new IdiomError(
      `--stress cannot be combined with ${options.gate === true ? "--gate" : "--changed"}; set "checks": { "stress": { "gate": true } } in .idiom/project.json to run stress profiles in every check and gate`,
    );
  const stored = [
    options.from !== undefined && "--from",
    options.latest === true && "--latest",
    options.ref !== undefined && "--ref",
  ].filter(Boolean);
  if (stored.length > 0)
    throw new IdiomError(
      `--stress cannot be combined with ${stored.join(", ")}; it needs a fresh capture of the working tree`,
    );
  return stress;
}
