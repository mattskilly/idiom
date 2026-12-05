/**
 * `idiom turn-end`: what the Claude Code plugin's Stop hook runs when UI
 * changed this turn. It checks the change against the running app within a
 * budget and says whether anything blocks the agent from finishing. It never
 * throws, never blocks on a check it could not run, and allows a bounded
 * number of blocking rounds per epoch.
 */
import { createHash } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import {
  bareContext,
  createBudget,
  type HookContext,
  initialChanges,
  readState,
  recordTurnEnd,
  resolveContext,
  snapshot,
  type TurnEndRecord,
  turnEndDue,
} from "../../plugins/claude/hooks/lib.mjs";
import type { SummaryFinding } from "../baseline/summary.js";
import { isMissingBrowserError } from "../capture/browser-install.js";
import { serverAnswers } from "../capture/process.js";
import {
  type ChangedCheckResult,
  checkChanged,
} from "../commands/check-changed.js";
import { discoverRouteTopology, routeForFile } from "../coverage/routes.js";
import { RunFailure } from "../errors.js";
import { severityGateEligible } from "../findings/gate.js";
import { type Loosened, loosenedLine } from "../integrity/config.js";
import { integrityCheck } from "../integrity/run.js";
import {
  COMMON_DEV_PORTS,
  dirtyUiFiles,
  probeServer,
} from "../next/signals.js";
import {
  findOptionalProjectDirectory,
  resolveProjectArgument,
} from "../project.js";
import type { runQuick } from "../quick/run.js";
import type { ReviewDependencies } from "../review/run.js";
import { type Finding, findingSchema } from "../schemas/finding.js";
import { isWebFlow } from "../schemas/flow.js";
import {
  resolveTurnEndConfig,
  type TurnEndSettings,
} from "../schemas/project.js";
import { type ValidationResult, validateProject } from "../validation.js";
import { type TurnEndFailOn, turnEndBlocking } from "./turn-end-blocking.js";

export type TurnEndStatus =
  | "pass"
  | "fail"
  | "open"
  | "not-covered"
  | "deferred"
  | "skipped"
  | "reminder"
  | "idle";

export type TurnEndSkip =
  | "no-app"
  | "capture-error"
  | "timeout"
  | "busy-host"
  | "budget"
  | "not-run";

export type TurnEndFinding = {
  id: string;
  flow?: string | undefined;
  rule?: string | undefined;
  severity: string;
  where: string;
  selector?: string | undefined;
  measurement: string;
  fixedWhen: string[];
};

export type TurnEndResult = {
  status: TurnEndStatus;
  /** Whether the Stop hook blocks the agent with `reason`. */
  block: boolean;
  /** The one status line; empty only for `idle` and `reminder`. */
  line: string;
  reason?: string | undefined;
  skipped?: TurnEndSkip | undefined;
  findings?: TurnEndFinding[] | undefined;
  reportPaths?: string[] | undefined;
  round?: number | undefined;
  rounds?: number | undefined;
  open?: number | undefined;
  /** Check settings this change loosened; stated, never blocking. */
  loosened?: Loosened[] | undefined;
  mode: "project" | "bare";
};

export type TurnEndDependencies = {
  check?: typeof checkChanged | undefined;
  quick?: typeof runQuick | undefined;
  fetch?: typeof fetch | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  /** Shortens the hard deadline in tests. */
  deadlineMs?: number | undefined;
  /** Passed through to the real check. */
  capture?: ReviewDependencies | undefined;
  /** Ports the no-project probe tries (tests). */
  ports?: readonly number[] | undefined;
};

/** The hook's own last-resort timer is 112 s; the check's deadline always fires first. */
const MAX_DEADLINE_MS = 108_000;
const DEADLINE_SLACK_MS = 15_000;
/** How long a timed-out check gets to release what it owns. */
const SETTLE_GRACE_MS = 3_000;
const MAX_LISTED_FINDINGS = 8;
const MAX_REPORTS = 3;
const MAX_REASON = 4000;
const MAX_FILES = 5;
const MAX_ROUTES = 3;
const BARE_REPORTS_KEPT = 5;

const enabled = (value: string | undefined): boolean =>
  value !== undefined && value !== "" && value !== "0";
const clean = (value: string): string => value.replace(/[\r\n\t]+/g, " ");
const firstLine = (value: string, max = 160): string =>
  clean(value.split(/\r?\n/)[0] ?? "").slice(0, max);
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

export async function runTurnEnd(
  options: { cwd: string; project?: string | undefined; session: string },
  dependencies: TurnEndDependencies = {},
): Promise<TurnEndResult> {
  let mode: TurnEndResult["mode"] = "project";
  try {
    const start = resolveProjectArgument(options.project, options.cwd);
    const projectDirectory = await findOptionalProjectDirectory(start);
    if (projectDirectory === undefined) {
      mode = "bare";
      return await bareTurnEnd(start, options.session, dependencies);
    }
    return await projectTurnEnd(projectDirectory, options, dependencies);
  } catch (error) {
    return skipped(mode, "capture-error", captureErrorLine(error));
  }
}

function skipped(
  mode: TurnEndResult["mode"],
  reason: TurnEndSkip,
  line: string,
): TurnEndResult {
  return {
    status: reason === "busy-host" ? "deferred" : "skipped",
    block: false,
    line,
    skipped: reason,
    mode,
  };
}

function captureErrorLine(error: unknown): string {
  const message =
    error instanceof RunFailure
      ? error.headline
      : error instanceof Error
        ? error.message
        : String(error);
  if (isMissingBrowserError(error))
    return "idiom: SKIPPED: capture error: no browser installed; run `npx @mattskilly/idiom quick <url>` once (or `npx playwright install chromium`)";
  return `idiom: SKIPPED: capture error: ${firstLine(message)}`;
}

const timeoutLine = (ms: number) =>
  `idiom: SKIPPED: timeout after ${Math.round(ms / 1000)}s; UI changes not checked`;

/** Run `task` under a hard deadline; a timed-out task gets a short grace to clean up. */
async function withDeadline<T>(
  ms: number,
  task: (signal: AbortSignal) => Promise<T>,
): Promise<
  { value: T } | { error: unknown } | { timedOut: true; elapsedMs: number }
> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<"timeout">((done) => {
    timer = setTimeout(() => {
      controller.abort(new Error(`turn-end deadline of ${ms}ms reached`));
      done("timeout");
    }, ms);
  });
  const running = Promise.resolve()
    .then(() => task(controller.signal))
    .then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
  const first = await Promise.race([running, expired]);
  clearTimeout(timer);
  if (first === "timeout") {
    let grace: NodeJS.Timeout | undefined;
    await Promise.race([
      running,
      new Promise((done) => {
        grace = setTimeout(done, SETTLE_GRACE_MS);
        grace.unref();
      }),
    ]);
    clearTimeout(grace);
    return { timedOut: true, elapsedMs: ms };
  }
  if ("error" in first && controller.signal.aborted)
    return { timedOut: true, elapsedMs: ms };
  return first;
}

function deadlineFor(
  settings: TurnEndSettings,
  dependencies: TurnEndDependencies,
): number {
  return (
    dependencies.deadlineMs ??
    Math.min(settings.budgetMs + DEADLINE_SLACK_MS, MAX_DEADLINE_MS)
  );
}

function toFinding(
  finding: SummaryFinding | Finding,
  flow?: string,
): TurnEndFinding {
  const summary =
    "where" in finding
      ? finding
      : {
          id: finding.id,
          rule: finding.rule,
          severity: finding.severity,
          where: `${finding.state}/${finding.viewport}${finding.colorScheme === undefined ? "" : `/${finding.colorScheme}`}`,
          selector:
            typeof finding.verification.params?.selector === "string"
              ? finding.verification.params.selector
              : undefined,
          problem: finding.explanation,
          basisDetails: finding.basisDetails,
          fix: Array.isArray(finding.acceptance)
            ? finding.acceptance
            : finding.acceptance.doneWhen,
        };
  return {
    id: summary.id,
    ...(flow === undefined ? {} : { flow }),
    ...(summary.rule === undefined ? {} : { rule: summary.rule }),
    severity: summary.severity,
    where: summary.where,
    ...(summary.selector === undefined ? {} : { selector: summary.selector }),
    measurement: clean(summary.basisDetails?.summary ?? summary.problem).slice(
      0,
      300,
    ),
    fixedWhen: summary.fix.map(clean),
  };
}

/** The status line's state count: distinct `flow/state` among the findings. */
function failingStates(findings: readonly TurnEndFinding[]): number {
  return new Set(
    findings.map(
      (finding) => `${finding.flow ?? ""}\0${finding.where.split("/")[0]}`,
    ),
  ).size;
}

/** A flow with selected states that turn end cannot run against the running app. */
export type NotRunFlow = { flow: string; reason: string };

/** Reasons `flowEligible` gives end with this, so the runner can tell them from other skips. */
const NOT_RUN_AT_TURN_END = "not run at turn end";

/** The one status line for each outcome. */
export function turnEndLine(
  outcome:
    | {
        kind: "pass";
        states: number;
        unjudged?: string[];
        notRun?: NotRunFlow[];
      }
    | {
        kind: "fail";
        failing: number;
        states: number;
        notReached?: number | undefined;
        unjudged?: string[];
        notRun?: NotRunFlow[];
      }
    | {
        kind: "open";
        open: number;
        rounds: number;
        report?: string | undefined;
      }
    | { kind: "not-covered"; files: string[] }
    | { kind: "budget"; checked: number; selected: number }
    | { kind: "busy-host"; timedOut: number }
    | { kind: "no-app"; url: string },
): string {
  const unjudged = (flows: string[] | undefined) =>
    (flows ?? [])
      .map(
        (flow) =>
          `; unjudged: ${clean(flow)} (no baseline; idiom baseline advance ${clean(flow)})`,
      )
      .join("");
  const notRun = (flows: NotRunFlow[] | undefined) =>
    (flows ?? [])
      .map(({ flow, reason }) => `; not run: ${clean(flow)} (${clean(reason)})`)
      .join("");
  switch (outcome.kind) {
    case "pass":
      return `idiom: PASS ${plural(outcome.states, "state")}${unjudged(outcome.unjudged)}${notRun(outcome.notRun)}`;
    case "fail":
      return `idiom: FAIL ${outcome.failing} of ${plural(outcome.states, "state")}${outcome.notReached ? `; DEFERRED: budget (${outcome.notReached} not reached)` : ""}${unjudged(outcome.unjudged)}${notRun(outcome.notRun)}`;
    case "open":
      return `idiom: OPEN ${plural(outcome.open, "finding")} after ${plural(outcome.rounds, "round")}${outcome.report === undefined ? "" : `; report: ${clean(outcome.report)}`}`;
    case "not-covered": {
      const files = outcome.files.map(clean);
      return files.length
        ? `idiom: NOT COVERED: ${files.slice(0, MAX_FILES).join(", ")}${files.length > MAX_FILES ? `, +${files.length - MAX_FILES} more` : ""}`
        : "idiom: NOT COVERED: no state renders the changed files";
    }
    case "budget":
      return `idiom: DEFERRED: budget (checked ${outcome.checked} of ${plural(outcome.selected, "state")})`;
    case "busy-host":
      return `idiom: DEFERRED: busy host (${plural(outcome.timedOut, "state")} timed out); UI changes not checked`;
    case "no-app":
      return `idiom: SKIPPED: no app answering at ${clean(outcome.url)}; UI changes not checked`;
  }
}

/** The block reason the agent reads: findings, how each counts as fixed, reports, what to do. */
export function turnEndReason(options: {
  line: string;
  round: number;
  rounds: number;
  findings: readonly TurnEndFinding[];
  reportPaths: readonly string[];
  bare?: boolean;
}): string {
  const head = [
    clean(options.line),
    `Round ${options.round} of ${options.rounds}.`,
  ];
  const blocks = options.findings.map((finding) => [
    `- ${[
      finding.id,
      finding.rule,
      finding.severity,
      finding.where,
      finding.selector,
    ]
      .filter((part): part is string => part !== undefined && part !== "")
      .map(clean)
      .join(" · ")}`,
    `  ${clean(finding.measurement)}`,
    `  Fixed when: ${finding.fixedWhen.map(clean).join("; ") || "the finding no longer appears"}`,
  ]);
  const report = options.reportPaths.length
    ? [
        `Report: ${options.reportPaths.slice(0, MAX_REPORTS).map(clean).join(", ")}`,
      ]
    : [];
  const instructions = options.bare
    ? [
        "No project baseline: these were measured on the page as it is now and may predate your change. Fix what your change caused and tell the user about the rest.",
        "Fix these, then finish. To check changes against a baseline next time, run `idiom init`.",
      ]
    : [
        'Fix these, then run `idiom check --changed` (or idiom_check with changed: true) to confirm before you finish. If the user has told you to ship despite a finding, record an acknowledgement with their words (at least 12 characters): idiom decide --finding <id> --ack "User requested ship anyway" --reason "<the user\'s words>". Only record this acknowledgement on explicit user instruction. An accept means a repair is worth doing and does not waive it. Continuing Stops re-check repairs within the configured round limit.',
      ];
  // Over the cap, drop whole findings from the end and say how many; the
  // status, round, report path and instructions always stay.
  const compose = (listed: number) =>
    [
      ...head,
      ...blocks.slice(0, listed).flat(),
      ...(options.findings.length > listed
        ? [`+${options.findings.length - listed} more in the report`]
        : []),
      ...report,
      ...instructions,
    ].join("\n");
  let listed = Math.min(blocks.length, MAX_LISTED_FINDINGS);
  let reason = compose(listed);
  while (reason.length > MAX_REASON && listed > 0) {
    listed -= 1;
    reason = compose(listed);
  }
  return reason.slice(0, MAX_REASON);
}

type Classified =
  | { kind: "busy-host"; timedOut: number }
  | {
      kind: "fail";
      findings: TurnEndFinding[];
      failing: number;
      states: number;
      notReached: number;
      unjudged: string[];
      notRun: NotRunFlow[];
      reportPaths: string[];
    }
  | { kind: "budget"; checked: number; selected: number }
  | { kind: "capture-error"; message: string }
  | { kind: "not-run"; flow: string; reason: string }
  | { kind: "not-covered"; files: string[] }
  | {
      kind: "pass";
      states: number;
      unjudged: string[];
      notRun: NotRunFlow[];
    };

/** Map a changed check to one outcome. Never reads `summary.verdict` (host and budget both set it). */
export function classifyChangedCheck(
  result: ChangedCheckResult,
  failOn: TurnEndFailOn,
  cwd: string,
): Classified {
  const checked = result.checks.flatMap((entry) =>
    entry.status === "checked" ? [entry] : [],
  );
  const timedOut = new Set(
    checked.flatMap((entry) =>
      (entry.summary.timedOutTuples ?? []).map(
        (tuple) => `${entry.flow}\0${tuple.state}`,
      ),
    ),
  );
  if (timedOut.size > 0) return { kind: "busy-host", timedOut: timedOut.size };
  const selectedFlows = new Set(
    result.selection.selected.map((state) => state.flow),
  );
  const notRun = result.checks.flatMap((entry) =>
    entry.status === "not-checked" &&
    selectedFlows.has(entry.flow) &&
    entry.reason.endsWith(NOT_RUN_AT_TURN_END)
      ? [
          {
            flow: entry.flow,
            reason: entry.reason
              .slice(0, -NOT_RUN_AT_TURN_END.length)
              .replace(/[;,\s]+$/, ""),
          },
        ]
      : [],
  );
  const { blocking, unjudgedFlows } = turnEndBlocking(checked, failOn);
  const budgetStates = new Set(
    checked.flatMap((entry) =>
      (entry.summary.budgetTuples ?? []).map(
        (tuple) => `${entry.flow}\0${tuple.state}`,
      ),
    ),
  );
  const budgetReached =
    result.budget?.reached === true || budgetStates.size > 0;
  const notReached = budgetReached
    ? (result.budget?.notReached.length ?? budgetStates.size)
    : 0;
  const reportPaths = [
    ...new Set(
      checked
        .filter((entry) =>
          blocking.some((blocked) => blocked.flow === entry.flow),
        )
        .map((entry) => displayed(cwd, entry.summary.reportPath)),
    ),
  ];
  if (blocking.length > 0) {
    const findings = blocking.map(({ flow, finding }) =>
      toFinding(finding, flow),
    );
    return {
      kind: "fail",
      findings,
      failing: failingStates(findings),
      states: result.checkedStates,
      notReached,
      unjudged: unjudgedFlows,
      notRun,
      reportPaths,
    };
  }
  if (budgetReached)
    return {
      kind: "budget",
      checked: result.checkedStates,
      selected: result.selection.selected.length,
    };
  const failure = checked
    .flatMap((entry) => entry.summary.captureFailures ?? [])
    .at(0);
  if (failure !== undefined)
    return { kind: "capture-error", message: failure.message };
  // States were selected but none could run here (a flow that needs its own build).
  const firstNotRun = result.checks.find(
    (entry) => entry.status === "not-checked",
  );
  if (
    result.selection.selected.length > 0 &&
    checked.length === 0 &&
    firstNotRun?.status === "not-checked"
  )
    return {
      kind: "not-run",
      flow: firstNotRun.flow,
      reason: firstNotRun.reason,
    };
  if (result.selection.selected.length === 0 || result.checkedStates === 0)
    return {
      kind: "not-covered",
      files: result.selection.files
        .filter(
          (file) => file.kind !== "non-ui" && file.kind !== "documentation",
        )
        .map((file) => file.path),
    };
  return {
    kind: "pass",
    states: result.checkedStates,
    unjudged: unjudgedFlows,
    notRun,
  };
}

function displayed(cwd: string, path: string): string {
  const absolute = resolve(cwd, path);
  const local = relative(cwd, absolute);
  return local.startsWith("..") ? absolute : local;
}

const MAX_LOOSENED_LISTED = 3;
const LOOSENED_DEADLINE_MS = 3_000;

/** `; config loosened: <path> <from> → <to> (<rules> unjudged)`, at most three. */
export function loosenedClause(loosened: readonly Loosened[]): string {
  const listed = loosened
    .slice(0, MAX_LOOSENED_LISTED)
    .map(
      (entry) =>
        `; ${clean(loosenedLine(entry))} (${entry.rules.map(clean).join(", ")} unjudged)`,
    )
    .join("");
  return loosened.length > MAX_LOOSENED_LISTED
    ? `${listed}, +${loosened.length - MAX_LOOSENED_LISTED} more`
    : listed;
}

/** State a loosened config on a result that prints a line; never changes `block`. */
function withLoosened(
  result: TurnEndResult,
  loosened: readonly Loosened[],
): TurnEndResult {
  if (loosened.length === 0 || result.line === "") return result;
  const line = `${result.line}${loosenedClause(loosened)}`;
  const sentence = `You loosened a check this turn (${loosened.map((entry) => clean(loosenedLine(entry)).replace(/^config loosened: /, "")).join("; ")}). Revert it unless the user asked for it; only a person can ratify it.`;
  return {
    ...result,
    line,
    ...(result.reason === undefined
      ? {}
      : {
          reason:
            `${result.reason.replace(clean(result.line), line)}\n${sentence}`.slice(
              0,
              MAX_REASON,
            ),
        }),
    loosened: [...loosened],
  };
}

async function projectTurnEnd(
  projectDirectory: string,
  options: { cwd: string; project?: string | undefined; session: string },
  dependencies: TurnEndDependencies,
): Promise<TurnEndResult> {
  const mode = "project" as const;
  const env = dependencies.env ?? process.env;
  const reminder: TurnEndResult = {
    status: "reminder",
    block: false,
    line: "",
    mode,
  };
  // The hook's rule: no flow manifest means nothing to check yet.
  const manifests = await readdir(
    join(projectDirectory, ".idiom", "flows"),
  ).catch(() => [] as string[]);
  if (!manifests.some((name) => name.endsWith(".json"))) return reminder;
  let validated: ValidationResult;
  try {
    validated = await validateProject({
      project: projectDirectory,
      cwd: options.cwd,
    });
  } catch (error) {
    return skipped(mode, "capture-error", captureErrorLine(error));
  }
  // Check settings loosened against the base: computed at most once, only
  // for an outcome that prints a line, and never for longer than 3 s.
  let known: { repository: string; base: string } | undefined;
  let memo: Promise<Loosened[]> | undefined;
  const loosenedNow = () => {
    memo ??= boundedLoosened(
      integrityCheck({
        projectDirectory: validated.projectDirectory,
        stateDirectory: validated.stateProjectDirectory,
        cwd: options.cwd,
        vendored: false,
        ...(known ?? {}),
        actor: { env },
      }).then((result) => result.loosened),
    );
    return memo;
  };
  const finish = async (result: TurnEndResult) =>
    result.line === "" ? result : withLoosened(result, await loosenedNow());
  const settings = resolveTurnEndConfig(validated.project);
  if (enabled(env.IDIOM_NO_TURN_END) || validated.flows.length === 0)
    return { status: "reminder", block: false, line: "", mode };
  // The loop switched off: say so when this change is what switched it (or
  // loosened anything else); otherwise exactly as before.
  const loopOff = !settings.enabled
    ? "reminder"
    : validated.project.agent?.hooks === false
      ? "idle"
      : undefined;
  if (loopOff !== undefined) {
    const loosened = await loosenedNow();
    if (loosened.length === 0)
      return { status: loopOff, block: false, line: "", mode };
    return {
      status: "reminder",
      block: false,
      line: `idiom: turn-end check is off${loosenedClause(loosened)}`,
      loosened,
      mode,
    };
  }
  const tracked = await trackedTree(validated.projectDirectory);
  if (tracked === undefined)
    return { status: "idle", block: false, line: "", mode };
  const { context, digest, initial, state } = tracked;
  if (!turnEndDue(state, digest, initial, options.session))
    return { status: "idle", block: false, line: "", mode };
  const persistence: Persistence = {
    digest,
    read: async () => {
      const after = await trackedTree(validated.projectDirectory);
      return after === undefined
        ? undefined
        : {
            published:
              !Object.hasOwn(after.state.sessions, options.session) &&
              !(after.state.check?.open ?? 0) &&
              after.state.check?.digest === digest,
          };
    },
    write: async (update) => {
      const budget = createBudget(5000);
      try {
        return await recordTurnEnd(context, options.session, update, budget);
      } finally {
        budget.close();
      }
    },
  };
  const skip = async (result: TurnEndResult) =>
    finish(await settleSkipped(result, persistence));
  const readyUrl = validated.project.server.readyUrl;
  if (!(await serverAnswers(readyUrl, { fetch: dependencies.fetch })))
    return skip(
      skipped(mode, "no-app", turnEndLine({ kind: "no-app", url: readyUrl })),
    );
  const deadline = deadlineFor(settings, dependencies);
  const check = dependencies.check ?? checkChanged;
  const outcome = await withDeadline(deadline, (signal) =>
    check({
      changed: true,
      cwd: options.cwd,
      project: validated.projectDirectory,
      reuseServer: true,
      budget: { ms: settings.budgetMs },
      baseCapture: false,
      flowEligible: (flow) =>
        !isWebFlow(flow)
          ? "not a web flow; not run at turn end"
          : flow.server === "production"
            ? "needs its own build; not run at turn end"
            : undefined,
      dependencies: {
        ...dependencies.capture,
        capture: {
          ...dependencies.capture?.capture,
          signal:
            dependencies.capture?.capture?.signal === undefined
              ? signal
              : AbortSignal.any([signal, dependencies.capture.capture.signal]),
        },
      },
    }),
  );
  if ("timedOut" in outcome)
    return skip(skipped(mode, "timeout", timeoutLine(outcome.elapsedMs)));
  if ("error" in outcome)
    return skip(
      skipped(mode, "capture-error", captureErrorLine(outcome.error)),
    );
  // The check already resolved the base: reuse it.
  const git = outcome.value.selection.git as
    | { repository?: unknown; resolvedBase?: unknown }
    | undefined;
  if (
    typeof git?.repository === "string" &&
    typeof git.resolvedBase === "string"
  )
    known = { repository: git.repository, base: git.resolvedBase };
  const classified = classifyChangedCheck(
    outcome.value,
    settings.failOn,
    options.cwd,
  );
  return finish(await settle(mode, classified, settings, persistence));
}

/** The loosenings, or none when the comparison fails or outlives its cap. */
async function boundedLoosened(task: Promise<Loosened[]>): Promise<Loosened[]> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      task.catch(() => [] as Loosened[]),
      new Promise<Loosened[]>((resolve) => {
        timer = setTimeout(() => resolve([]), LOOSENED_DEADLINE_MS);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The hook's view of a project tree: context, current digest and state. */
async function trackedTree(projectDirectory: string): Promise<
  | {
      context: HookContext;
      digest: string;
      initial: boolean;
      state: Awaited<ReturnType<typeof readState>>;
    }
  | undefined
> {
  const budget = createBudget(5000);
  try {
    const context = await resolveContext(projectDirectory, budget);
    if (context === undefined) return undefined;
    const state = await readState(context, budget);
    const current = await snapshot(
      context,
      budget,
      state.pending.map((entry) => entry.path),
      state.overflow === true,
    );
    const initial =
      state.check || state.pending.length
        ? false
        : await initialChanges(context, current, budget);
    return { context, digest: current.digest, initial, state };
  } finally {
    budget.close();
  }
}

type Persistence = {
  /** The tree this attempt actually checked, captured before any check work. */
  digest: string;
  read: () => Promise<{ published: boolean } | undefined>;
  write: (
    update: (previous: TurnEndRecord | undefined) => TurnEndRecord | undefined,
  ) => Promise<boolean>;
};

/** Settle scheduling only: skipped coverage never publishes a successful check. */
async function settleSkipped(
  result: TurnEndResult,
  persistence: Persistence,
): Promise<TurnEndResult> {
  await persistence.write((previous) => ({
    rounds: previous?.rounds ?? 0,
    open: previous?.open ?? 0,
    digest: persistence.digest,
    settled: true,
  }));
  return result;
}

/** Apply rounds, record the attempted tree and build the result. */
async function settle(
  mode: TurnEndResult["mode"],
  classified: Classified,
  settings: Pick<TurnEndSettings, "rounds">,
  persistence: Persistence,
  bare = false,
): Promise<TurnEndResult> {
  switch (classified.kind) {
    case "busy-host":
      return settleSkipped(
        skipped(
          mode,
          "busy-host",
          turnEndLine({ kind: "busy-host", timedOut: classified.timedOut }),
        ),
        persistence,
      );
    case "capture-error":
      return settleSkipped(
        skipped(
          mode,
          "capture-error",
          `idiom: SKIPPED: capture error: ${firstLine(classified.message)}`,
        ),
        persistence,
      );
    case "not-run":
      return settleSkipped(
        skipped(
          mode,
          "not-run",
          `idiom: SKIPPED: ${clean(classified.flow)}: ${clean(classified.reason)}; UI changes not checked`,
        ),
        persistence,
      );
    case "budget":
      return settleSkipped(
        {
          status: "deferred",
          block: false,
          line: turnEndLine(classified),
          skipped: "budget",
          mode,
        },
        persistence,
      );
  }
  const { digest } = persistence;
  if (classified.kind === "fail") {
    const open = classified.findings.length;
    let round = 0;
    let block = false;
    // Derive the count inside the mutation: an overlapping check or fallback
    // cannot reset or spend a round based on an old snapshot.
    const recorded = await persistence.write((previous) => {
      const used = previous?.rounds ?? 0;
      block = used < settings.rounds;
      round = block ? used + 1 : used;
      return { rounds: round, open, digest, settled: !block };
    });
    if (recorded && block)
      return failResult(mode, classified, round, settings.rounds, bare);
    return {
      status: "open",
      block: false,
      line: recorded
        ? turnEndLine({
            kind: "open",
            open,
            rounds: settings.rounds,
            report: classified.reportPaths[0],
          })
        : `idiom: OPEN ${plural(open, "finding")}; round state unavailable; UI acceptance not confirmed`,
      findings: classified.findings,
      reportPaths: classified.reportPaths,
      open,
      rounds: settings.rounds,
      mode,
    };
  }
  const after = await persistence.read();
  // A genuine passing publication already started a new epoch. Otherwise
  // settle exactly the attempted digest, even if a newer edit is now present.
  if (!(classified.kind === "pass" && after?.published))
    await persistence.write((record) => ({
      rounds: bare && classified.kind === "pass" ? 0 : (record?.rounds ?? 0),
      open: 0,
      digest,
      settled: true,
    }));
  return {
    status: classified.kind,
    block: false,
    line: turnEndLine(classified),
    open: 0,
    mode,
  };
}

function failResult(
  mode: TurnEndResult["mode"],
  classified: Extract<Classified, { kind: "fail" }>,
  round: number,
  rounds: number,
  bare: boolean,
): TurnEndResult {
  const line = turnEndLine({
    kind: "fail",
    failing: classified.failing,
    states: classified.states,
    notReached: classified.notReached,
    unjudged: classified.unjudged,
    notRun: classified.notRun,
  });
  return {
    status: "fail",
    block: true,
    line,
    reason: turnEndReason({
      line,
      round,
      rounds,
      findings: classified.findings,
      reportPaths: classified.reportPaths,
      bare,
    }),
    findings: classified.findings,
    reportPaths: classified.reportPaths,
    round,
    rounds,
    open: classified.findings.length,
    mode,
  };
}

/* ------------------------------------------------------------------ */
/* No project: `idiom quick` on the routes this turn touched.          */
/* ------------------------------------------------------------------ */

type BareSession = TurnEndRecord & { at: number };
type BareState = { version: 1; sessions: Record<string, BareSession> };

async function gitTop(cwd: string): Promise<string | undefined> {
  const { execFile } = await import("node:child_process");
  return new Promise((done) =>
    execFile(
      "git",
      ["--no-optional-locks", "rev-parse", "--show-toplevel"],
      { cwd, encoding: "utf8", timeout: 5000 },
      (error, stdout) => done(error ? undefined : stdout.trim() || undefined),
    ),
  );
}

function bareDataDirectory(env: NodeJS.ProcessEnv, tree: string) {
  const root = join(
    env.CLAUDE_PLUGIN_DATA || join(tmpdir(), "idiom"),
    "turn-end",
  );
  const key = createHash("sha256").update(tree).digest("hex").slice(0, 16);
  return { root, state: join(root, `${key}.json`), reports: join(root, key) };
}

async function readBareState(path: string): Promise<BareState> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8"));
    if (
      parsed?.version === 1 &&
      parsed.sessions &&
      typeof parsed.sessions === "object" &&
      !Array.isArray(parsed.sessions)
    )
      return parsed as BareState;
  } catch {
    /* Missing or corrupt: start fresh. */
  }
  return { version: 1, sessions: Object.create(null) };
}

async function writeBareState(path: string, state: BareState): Promise<void> {
  const week = Date.now() - 7 * 86_400_000;
  const sessions = Object.entries(state.sessions)
    .filter(([, entry]) => typeof entry?.at === "number" && entry.at > week)
    .sort((left, right) => right[1].at - left[1].at)
    .slice(0, 64);
  const serialized = `${JSON.stringify({ version: 1, sessions: Object.fromEntries(sessions) })}\n`;
  const directory = resolve(path, "..");
  await mkdir(directory, { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temporary, serialized);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

async function pruneReports(directory: string): Promise<void> {
  try {
    const entries = (await readdir(directory)).sort();
    await Promise.all(
      entries
        .slice(0, Math.max(0, entries.length - BARE_REPORTS_KEPT))
        .map((entry) =>
          rm(join(directory, entry), { recursive: true, force: true }),
        ),
    );
  } catch {
    /* Nothing to prune. */
  }
}

/** Concrete routes (no dynamic segment) owned by the changed files, at most three. */
async function touchedRoutes(tree: string, files: string[]): Promise<string[]> {
  const { roots } = await discoverRouteTopology(tree);
  const routes = new Set<string>();
  for (const file of files)
    for (const root of roots) {
      const route = routeForFile(root, resolve(tree, file));
      if (route !== undefined && !route.includes("[")) routes.add(route);
    }
  return [...routes].slice(0, MAX_ROUTES);
}

async function bareTurnEnd(
  start: string,
  session: string,
  dependencies: TurnEndDependencies,
): Promise<TurnEndResult> {
  const mode = "bare" as const;
  const idle: TurnEndResult = { status: "idle", block: false, line: "", mode };
  const env = dependencies.env ?? process.env;
  if (enabled(env.IDIOM_NO_TURN_END)) return idle;
  const top = await gitTop(start);
  if (top === undefined) return idle;
  const fetcher = dependencies.fetch;
  const supplied = env.IDIOM_TURN_END_ORIGIN;
  const origin =
    (supplied !== undefined &&
    /^https?:\/\/[^/]+$/.test(supplied) &&
    (await probeServer([`${supplied}/`], { fetch: fetcher })) !== undefined
      ? supplied
      : undefined) ??
    (
      await probeServer(
        (dependencies.ports ?? COMMON_DEV_PORTS).map(
          (port) => `http://localhost:${port}/`,
        ),
        { fetch: fetcher },
      )
    )?.replace(/\/$/, "");
  if (origin === undefined) return idle;
  const files = await dirtyUiFiles(top);
  const routes = await touchedRoutes(top, files);
  if (routes.length === 0) return idle;
  const data = bareDataDirectory(env, top);
  const digestOf = async () => {
    const budget = createBudget(5000);
    try {
      return (await snapshot(bareContext(top), budget)).digest;
    } finally {
      budget.close();
    }
  };
  const state = await readBareState(data.state);
  const entry = Object.hasOwn(state.sessions, session)
    ? state.sessions[session]
    : undefined;
  const digest = await digestOf();
  const due =
    !(entry?.settled === true && entry.digest === digest) &&
    (entry === undefined || entry.digest !== digest || entry.open > 0);
  if (!due) return idle;
  const persistence: Persistence = {
    digest,
    read: async () => ({ published: false }),
    write: async (update) => {
      try {
        const latest = await readBareState(data.state);
        const previous = Object.hasOwn(latest.sessions, session)
          ? latest.sessions[session]
          : undefined;
        const next = update(previous);
        if (next === undefined) delete latest.sessions[session];
        else
          Object.defineProperty(latest.sessions, session, {
            value: { ...next, at: Date.now() },
            enumerable: true,
            configurable: true,
            writable: true,
          });
        await writeBareState(data.state, latest);
        return true;
      } catch {
        return false;
      }
    },
  };
  const settings = resolveTurnEndConfig(undefined);
  const quick =
    dependencies.quick ?? (await import("../quick/run.js")).runQuick;
  const out = join(
    data.reports,
    "reports",
    new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-"),
  );
  const outcome = await withDeadline(
    deadlineFor(settings, dependencies),
    (signal) =>
      quick({
        urls: routes.map((route) => `${origin}${route}`),
        probe: false,
        cwd: top,
        out,
        dependencies: { signal },
      }),
  );
  await pruneReports(join(data.reports, "reports"));
  if ("timedOut" in outcome)
    return settleSkipped(
      skipped(mode, "timeout", timeoutLine(outcome.elapsedMs)),
      persistence,
    );
  if ("error" in outcome)
    return settleSkipped(
      skipped(mode, "capture-error", captureErrorLine(outcome.error)),
      persistence,
    );
  const result = outcome.value;
  let findings: Finding[];
  try {
    findings = (
      result.findings ??
      findingSchema
        .array()
        .parse(JSON.parse(await readFile(result.findingsPath, "utf8")))
    ).filter((finding) => severityGateEligible(finding, settings.failOn));
  } catch (error) {
    return settleSkipped(
      skipped(mode, "capture-error", captureErrorLine(error)),
      persistence,
    );
  }
  const reportPaths = [result.reportPath];
  const states = new Set(findings.map((finding) => `${finding.state}`));
  const classified: Classified =
    findings.length > 0
      ? {
          kind: "fail",
          findings: findings.map((finding) => toFinding(finding)),
          failing: states.size,
          states: routes.length,
          notReached: 0,
          unjudged: [],
          notRun: [],
          reportPaths,
        }
      : result.captureFailures.length > 0
        ? {
            kind: "capture-error",
            message: result.captureFailures[0]?.message ?? "capture failed",
          }
        : { kind: "pass", states: routes.length, unjudged: [], notRun: [] };
  return settle(mode, classified, settings, persistence, true);
}
