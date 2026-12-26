import { readFile } from "node:fs/promises";
import { basename, relative, resolve } from "node:path";
import type { GitRead } from "../changed/git.js";
import { type DesignCoverage, designCoverageLine } from "../coverage/design.js";
import {
  type ProbeReach,
  type ProbeRetry,
  probeNotJudgedFix,
  probeNotJudgedLine,
  probeReachLine,
} from "../coverage/probe.js";
import type { FigmaDependencies } from "../design/figma/client.js";
import { type DigestFlow, digestFlows } from "../digest/build.js";
import { renderDigest } from "../digest/render.js";
import { IdiomError, RunFailure, type RunFailureJson } from "../errors.js";
import { resolveAutobuildTracker } from "../nightly/autobuild.js";
import {
  type CheckoutRecord,
  checkoutLine,
  type FetchBase,
  resolveCheckout,
  staleWarning,
} from "../nightly/checkout.js";
import {
  fileNightly,
  type NightlyFilingResult,
  type NightlyOutcome,
  type NightlySeverity,
  type NightlySink,
} from "../nightly/file.js";
import { ledgerPath } from "../nightly/ledger.js";
import type { ReviewDependencies } from "../review/run.js";
import { findingSchema } from "../schemas/finding.js";
import {
  checkFigmaDrift,
  type FigmaDriftCheck,
  renderFigmaDrift,
} from "../system/figma-drift.js";
import { findAutobuildRoot } from "../tickets/target.js";
import {
  appStartKey,
  type ClearedScope,
  type Condition,
  clearedScopes,
  conditionLine,
  fromBaseline,
  fromBrokenCoverage,
  fromProbeCoverage,
  fromRunFailure,
  mergeAppStart,
  oneLine,
  probeCleared,
  rebaseFix,
} from "../unattended/condition.js";
import { type ConditionOutcome, reportConditions } from "../unattended/file.js";
import { validateProject } from "../validation.js";
import { executableOnPath } from "../wiring/detect.js";
import {
  type ClusterInputs,
  checkWithReview,
  clusterInputsFromCheck,
} from "./check.js";

export const NIGHTLY_DEFAULT_SEVERITY: NightlySeverity = "major";
export const NIGHTLY_DEFAULT_LABELS = ["idiom"] as const;
export const NIGHTLY_DEFAULT_OUT = ".idiom/reports/nightly";

export type NightlyTracker = "auto" | "autobuild" | "directory";

export type NightlyOptions = {
  flows?: string[] | undefined;
  project?: string | undefined;
  cwd?: string | undefined;
  severity?: NightlySeverity | undefined;
  labels?: string[] | undefined;
  tracker?: NightlyTracker | undefined;
  out?: string | undefined;
  /** The create-state when `ab ticket states` is unavailable; overrides nightly.triageState. */
  triageState?: string | undefined;
  dryRun?: boolean | undefined;
  probeBudgetMs?: number | undefined;
  isolatedRegistry?: boolean | undefined;
  /** Check and file nothing when HEAD is behind the base; overrides nightly.requireCurrent. */
  requireCurrent?: boolean | undefined;
  /** File findings even when HEAD is behind the base. */
  fileStale?: boolean | undefined;
  dependencies?:
    | (ReviewDependencies & {
        /** The per-flow check; tests inject one over stored captures. */
        check?: typeof checkWithReview | undefined;
        now?: (() => Date) | undefined;
        /** Git reads and the base fetch for the checkout record. */
        git?: GitRead | undefined;
        fetch?: FetchBase | undefined;
        /** The Figma API for the token drift check; tests record it. */
        figma?: FigmaDependencies | undefined;
      })
    | undefined;
};

/** The checkout record, with the stale warning when HEAD is behind. */
export type NightlyCheckout = CheckoutRecord & { warning?: string | undefined };

export type NightlyFlowResult = {
  flow: string;
  status: "checked" | "failed";
  /** New findings since the baseline, before the severity filter. */
  newFindings: number;
  /** Host busy: some coordinates were not reviewed. */
  deferred?: boolean | undefined;
  /** How many states were compared with a design. */
  design?: DesignCoverage | undefined;
  /** In-scope probe reach; absent when nothing was probed. */
  probeCoverage?: ProbeReach | undefined;
  /** The probe reached none of its candidates: probe-dependent rules not judged. */
  probeNotJudged?:
    | { candidates: number; waitDisabled?: true | undefined }
    | undefined;
  /** The first capture's probe reached nothing under host load; it waited and retried. */
  probeRetry?: ProbeRetry | undefined;
  error?: RunFailureJson | undefined;
};

/** A requested flow that was not checked, and why. */
export type NightlyUnchecked = { flow: string; cause: string; detail: string };

export type NightlyResult = {
  flows: NightlyFlowResult[];
  /** Requested flows that were not checked; any entry makes the CLI exit 2. */
  unchecked: NightlyUnchecked[];
  /** The requested sink; "autobuild" when filing was skipped. */
  sink: NightlySink["kind"];
  /**
   * What filing did with the tracker: filed, fell back to proposals, or
   * skipped; held when the checkout is behind its base.
   */
  filing: { status: NightlyFilingStatus["status"] | "held"; reason?: string };
  /** The HEAD this run checked and how far it is from the base. */
  checkout?: NightlyCheckout | undefined;
  /** nightly.requireCurrent refused a stale checkout: nothing was checked. */
  refused?: true | undefined;
  severity: NightlySeverity;
  labels: string[];
  triageState?: string | undefined;
  outDirectory?: string | undefined;
  ledgerPath: string;
  dryRun: boolean;
  belowSeverity: number;
  outcomes: NightlyOutcome[];
  digest: DigestFlow[];
  /** Setup breaks this run hit: the app, a baseline, a broken expectation. */
  conditions: Array<{
    key: string;
    cause: string;
    line: string;
    /** Recorded for doctor only: no exit change, no ticket. */
    advisory?: true | undefined;
  }>;
  /** What filing did with each condition. */
  conditionOutcomes: ConditionOutcome[];
  /** stderr notes from recording or filing conditions. */
  conditionMessages: string[];
  /**
   * Figma files whose variables changed since `system --learn`; advisory
   * only, never a condition, filing or exit change. Present only when the
   * project records a Figma source.
   */
  figmaDrift?: FigmaDriftCheck[] | undefined;
};

/**
 * `idiom nightly`: check every flow against its baseline and file each new
 * finding cluster at or above the severity as a triage ticket, or update the
 * one already filed. Tools propose, humans promote: nothing leaves triage.
 */
export async function nightlyCommand(
  options: NightlyOptions,
): Promise<NightlyResult> {
  const validated = await validateProject({
    project: options.project,
    cwd: options.cwd,
  });
  const { projectDirectory } = validated;
  const ids = new Set<string>();
  for (const { file, flow } of validated.flows) {
    if (basename(file, ".json") !== flow.id || ids.has(flow.id))
      throw new IdiomError(
        `${file}: filename must match its unique manifest id ${JSON.stringify(flow.id)}`,
      );
    ids.add(flow.id);
  }
  const requested = options.flows ?? [];
  for (const flow of requested)
    if (!ids.has(flow))
      throw new IdiomError(
        `unknown flow ${JSON.stringify(flow)}; flows: ${[...ids].sort().join(", ")}`,
      );
  const flows =
    requested.length === 0 ? [...ids].sort() : [...new Set(requested)];
  if (flows.length === 0)
    throw new IdiomError("no flows to check; add one under .idiom/flows/");
  // Every refusal happens here, before any capture. An unusable tracker is
  // a verdict, not a refusal: the checks and the digest still run.
  const filing = await resolveFiling({
    validated,
    options,
    environment: options.dependencies?.environment ?? process.env,
  });
  const { severity, labels, outDirectory, sink } = filing;
  const record = await resolveCheckout({
    directory: projectDirectory,
    base: validated.project.nightly?.base,
    git: options.dependencies?.git,
    fetch: options.dependencies?.fetch,
  });
  const warning = staleWarning(record);
  const checkout: NightlyCheckout | undefined =
    record === undefined
      ? undefined
      : { ...record, ...(warning === undefined ? {} : { warning }) };
  const requireCurrent =
    options.requireCurrent ??
    validated.project.nightly?.requireCurrent === true;
  if (warning !== undefined && requireCurrent)
    // Nothing observed, so no condition is recorded or cleared.
    return {
      flows: [],
      unchecked: flows.map((flow) => ({
        flow,
        cause: "stale-checkout",
        detail: warning,
      })),
      sink: sink.sink?.kind ?? "autobuild",
      filing: {
        status: "held",
        reason:
          "checkout is behind its base; nothing checked (nightly.requireCurrent)",
      },
      checkout,
      refused: true,
      severity,
      labels,
      ledgerPath: filing.ledgerPath,
      dryRun: options.dryRun === true,
      belowSeverity: 0,
      outcomes: [],
      digest: [],
      conditions: [],
      conditionOutcomes: [],
      conditionMessages: [],
    };
  // A stale checkout's findings may already be fixed on the base: hold
  // filing unless --file-stale.
  const hold = warning !== undefined && options.fileStale !== true;
  const check = options.dependencies?.check ?? checkWithReview;
  const results: NightlyFlowResult[] = [];
  const unchecked: NightlyUnchecked[] = [];
  const inputs: ClusterInputs[] = [];
  const observed: Condition[] = [];
  const cleared: ClearedScope[] = [];
  let appStarted = false;
  const flowFile = (id: string) => {
    const file = validated.flows.find((entry) => entry.flow.id === id)?.file;
    return file === undefined ? undefined : relative(projectDirectory, file);
  };
  let signalled = false;
  for (const flow of flows) {
    // A flow stopped by a signal starts no further flow.
    if (signalled) {
      unchecked.push({
        flow,
        cause: "interrupted",
        detail: "run interrupted before this flow started",
      });
      continue;
    }
    try {
      const { summary, review } = await check({
        flow,
        salvageInterrupted: true,
        project: projectDirectory,
        cwd: options.cwd,
        sinceBaseline: true,
        probeBudgetMs: options.probeBudgetMs,
        isolatedRegistry: options.isolatedRegistry,
        recordAgentCheck: false,
        ...(record === undefined ? {} : { checkout: record }),
        dependencies: options.dependencies,
      });
      if (summary.interruption?.reason === "signal") signalled = true;
      const findings = findingSchema
        .array()
        .parse(JSON.parse(await readFile(review.findingsPath, "utf8")));
      inputs.push(clusterInputsFromCheck(summary, review, findings));
      appStarted = true;
      const baseline = fromBaseline({
        mode: "nightly",
        flow,
        baseline: summary.baseline,
      });
      if (baseline !== undefined) observed.push(baseline);
      observed.push(
        ...fromBrokenCoverage({
          mode: "nightly",
          flow,
          broken: summary.brokenCoverage,
          flowFile: flowFile(flow),
        }),
      );
      // Low probe reach is advisory: recorded for doctor, never an exit. Zero
      // reach is an unjudged verdict; the summary's deferral carries exit 3.
      const probe = fromProbeCoverage({
        mode: "nightly",
        flow,
        reach: summary.probeCoverage,
        retry: summary.probeRetry,
        waitDisabled: summary.probeNotJudged?.waitDisabled,
      });
      if (probe !== undefined) observed.push(probe);
      cleared.push(...probeCleared({ flow, reach: summary.probeCoverage }));
      cleared.push(
        ...clearedScopes({
          flow,
          summary,
          legacyColorScheme: validated.project.capture.colorScheme,
          baselineUsable:
            summary.baseline !== undefined && baseline === undefined,
        }),
      );
      results.push({
        flow,
        status: "checked",
        newFindings: summary.findings.length,
        ...(summary.verdict === "deferred" || summary.erroredStates?.length
          ? { deferred: true }
          : {}),
        ...(summary.coverage?.designCoverage === undefined
          ? {}
          : { design: summary.coverage.designCoverage }),
        ...(summary.probeCoverage === undefined
          ? {}
          : { probeCoverage: summary.probeCoverage }),
        ...(summary.probeNotJudged === undefined
          ? {}
          : {
              probeNotJudged: {
                candidates: summary.probeNotJudged.candidates,
                ...(summary.probeNotJudged.waitDisabled
                  ? { waitDisabled: true as const }
                  : {}),
              },
            }),
        ...(summary.probeRetry === undefined
          ? {}
          : { probeRetry: summary.probeRetry }),
      });
    } catch (error) {
      // One flow that cannot run never stops the others from filing.
      if (!(error instanceof RunFailure)) throw error;
      const condition = fromRunFailure(error, { mode: "nightly", flow });
      if (condition !== undefined) observed.push(condition);
      unchecked.push({
        flow,
        cause: error.cause,
        detail: oneLine(
          rebaseFix(error) === undefined
            ? error.headline
            : `${error.headline}; Fix: ${rebaseFix(error)}`,
        ),
      });
      results.push({
        flow,
        status: "failed",
        newFindings: 0,
        error: error.failureJson(),
      });
    }
  }
  const filed: NightlyFilingResult =
    sink.sink === undefined || hold
      ? {
          ledgerPath: filing.ledgerPath,
          dryRun: options.dryRun === true,
          belowSeverity: 0,
          outcomes: [],
        }
      : await fileNightly({
          project: projectDirectory,
          cwd: options.cwd,
          isolatedRegistry: options.isolatedRegistry,
          ledgerPath: filing.ledgerPath,
          inputs,
          severity,
          labels,
          sink: sink.sink,
          dryRun: options.dryRun,
          now: options.dependencies?.now,
        });
  const trackerSink =
    sink.sink?.kind === "autobuild" && !hold ? sink.sink : undefined;
  if (appStarted) cleared.push({ key: appStartKey() });
  const conditions =
    options.dryRun === true
      ? {
          conditions: mergeAppStart(observed).map((condition) => ({
            key: condition.key,
            cause: condition.cause,
            line: conditionLine(condition),
            ...(condition.advisory === true ? { advisory: true as const } : {}),
          })),
          outcomes: [],
          messages: [],
        }
      : await reportConditions({
          mode: "nightly",
          projectDirectory: validated.stateProjectDirectory ?? projectDirectory,
          config: validated.project.unattended,
          observed,
          cleared,
          environment: options.dependencies?.environment,
          now: options.dependencies?.now?.(),
          ...(trackerSink === undefined
            ? {}
            : {
                tracker: trackerSink.tracker,
                triageState: trackerSink.triageState,
              }),
          // A directory sink, or skipped or held filing, records for doctor
          // but files nothing.
          file: trackerSink !== undefined,
        });
  const digest: DigestFlow[] = [];
  for (const result of results) {
    if (result.status !== "checked") continue;
    try {
      digest.push(
        ...(await digestFlows({
          project: projectDirectory,
          cwd: options.cwd,
          flow: result.flow,
        })),
      );
    } catch {
      // The digest is a summary; a flow without one still filed.
    }
  }
  let figmaDrift: FigmaDriftCheck[] | undefined;
  if (validated.project.design.sources?.some((s) => s.kind === "figma"))
    try {
      figmaDrift = await checkFigmaDrift(projectDirectory, validated.project, {
        figma: {
          env: options.dependencies?.environment,
          ...options.dependencies?.figma,
        },
      });
    } catch {
      // Advisory: a broken drift check never changes the night.
    }
  return {
    ...(figmaDrift === undefined ? {} : { figmaDrift }),
    flows: results,
    unchecked,
    sink: sink.sink?.kind ?? "autobuild",
    filing: hold
      ? {
          status: "held",
          reason: `${warning}; pass --file-stale to file anyway`,
        }
      : {
          status: sink.filing.status,
          ...(sink.filing.reason === undefined
            ? {}
            : { reason: sink.filing.reason }),
        },
    ...(checkout === undefined ? {} : { checkout }),
    severity,
    labels,
    ...(trackerSink !== undefined
      ? { triageState: trackerSink.triageState }
      : sink.sink?.kind === "directory"
        ? { outDirectory }
        : {}),
    ledgerPath: filed.ledgerPath,
    dryRun: filed.dryRun,
    belowSeverity: filed.belowSeverity,
    outcomes: filed.outcomes,
    digest,
    conditions: conditions.conditions,
    conditionOutcomes: conditions.outcomes,
    conditionMessages: conditions.messages,
  };
}

export type NightlyFilingStatus =
  /** reason: set when state discovery failed and a configured state is used. */
  | { status: "filed"; reason?: string | undefined }
  /** `--tracker auto` with an unusable tracker: proposals instead. */
  | { status: "fallback"; reason: string }
  /** `--tracker autobuild` with an unusable tracker: nothing filed. */
  | { status: "skipped"; reason: string };

export type ResolvedSink =
  | {
      sink: NightlySink;
      filing: Extract<NightlyFilingStatus, { status: "filed" | "fallback" }>;
    }
  | {
      sink: undefined;
      filing: Extract<NightlyFilingStatus, { status: "skipped" }>;
    };

export type ResolvedFiling = {
  severity: NightlySeverity;
  labels: string[];
  outDirectory: string;
  sink: ResolvedSink;
  /** The shared filed-tickets ledger in the primary project. */
  ledgerPath: string;
};

/** A filing whose sink is usable as resolved: no fallback, no skip. */
export type UsableFiling = Omit<ResolvedFiling, "sink"> & {
  sink: { sink: NightlySink };
};

/**
 * `idiom watch` refuses an unusable tracker before it starts, as it always
 * has; nightly reports the verdict and checks anyway.
 */
export function requireUsableFiling(filing: ResolvedFiling): UsableFiling {
  const { sink } = filing;
  if (sink.filing.status !== "filed" || sink.sink === undefined)
    throw new IdiomError(sink.filing.reason ?? "the tracker is unusable");
  return { ...filing, sink: { sink: sink.sink } };
}

/**
 * Nightly's filing configuration: severity, labels, proposal directory,
 * sink and ledger. `idiom watch` files through the same resolution, so a
 * finding either one filed is recognised by the other.
 */
export async function resolveFiling(input: {
  validated: Pick<
    Awaited<ReturnType<typeof validateProject>>,
    "projectDirectory" | "stateProjectDirectory" | "project"
  >;
  options: {
    severity?: NightlySeverity | undefined;
    labels?: string[] | undefined;
    tracker?: NightlyTracker | undefined;
    out?: string | undefined;
    cwd?: string | undefined;
    triageState?: string | undefined;
  };
  environment: NodeJS.ProcessEnv;
}): Promise<ResolvedFiling> {
  const { validated, options } = input;
  const { projectDirectory } = validated;
  const config = validated.project.nightly;
  const severity =
    options.severity ?? config?.severity ?? NIGHTLY_DEFAULT_SEVERITY;
  const labels = [
    ...new Set(
      options.labels !== undefined && options.labels.length > 0
        ? options.labels
        : (config?.labels ?? NIGHTLY_DEFAULT_LABELS),
    ),
  ];
  for (const label of labels)
    if (!/^[A-Za-z0-9][A-Za-z0-9:._-]*$/.test(label))
      throw new IdiomError(
        `invalid label ${JSON.stringify(label)}: start with a letter or digit and use only letters, digits, :, ., _ or -`,
      );
  const outDirectory =
    options.out !== undefined
      ? resolve(options.cwd ?? process.cwd(), options.out)
      : resolve(projectDirectory, config?.out ?? NIGHTLY_DEFAULT_OUT);
  const sink = await resolveSink({
    tracker: options.tracker ?? "auto",
    projectDirectory,
    outDirectory,
    environment: input.environment,
    triageState:
      options.triageState !== undefined
        ? { name: options.triageState, source: "--triage-state" }
        : config?.triageState !== undefined
          ? { name: config.triageState, source: "nightly.triageState" }
          : undefined,
  });
  return {
    severity,
    labels,
    outDirectory,
    sink,
    ledgerPath: ledgerPath(validated.stateProjectDirectory ?? projectDirectory),
  };
}

/**
 * Where nightly files. Never throws: a tracker that cannot be used is a
 * verdict (`fallback` under auto, `skipped` under autobuild), so the checks
 * and the digest run either way.
 */
export async function resolveSink(options: {
  tracker: NightlyTracker;
  projectDirectory: string;
  outDirectory: string;
  environment: NodeJS.ProcessEnv;
  /** A configured create-state and where it came from. */
  triageState?:
    | { name: string; source: "--triage-state" | "nightly.triageState" }
    | undefined;
}): Promise<ResolvedSink> {
  const directory: NightlySink = {
    kind: "directory",
    out: options.outDirectory,
  };
  const unusable = (reason: string): ResolvedSink =>
    options.tracker === "auto"
      ? { sink: directory, filing: { status: "fallback", reason } }
      : { sink: undefined, filing: { status: "skipped", reason } };
  if (options.tracker === "directory")
    return { sink: directory, filing: { status: "filed" } };
  const root = await findAutobuildRoot(options.projectDirectory);
  const ab =
    root !== undefined &&
    (await executableOnPath("ab", { environment: options.environment }));
  if (root === undefined || !ab) {
    // Auto in a project without autobuild is the directory, quietly.
    if (options.tracker === "auto")
      return { sink: directory, filing: { status: "filed" } };
    return unusable(
      root === undefined
        ? `--tracker autobuild needs an autobuild project (no autobuild.toml above ${options.projectDirectory}); use --tracker directory to write proposals to ${options.outDirectory}`
        : "--tracker autobuild needs the autobuild CLI (ab) on PATH; use --tracker directory to write proposals instead",
    );
  }
  const tracker = await resolveAutobuildTracker({
    root,
    environment: options.environment,
  });
  const configured = options.triageState;
  let triageStates: string[] | undefined;
  let discovery: string;
  try {
    triageStates = await tracker.triageStates();
    discovery =
      "no autobuild ticket state has the triage role (ab ticket states --json)";
  } catch (error) {
    discovery = oneLine(error instanceof Error ? error.message : String(error));
  }
  if (triageStates !== undefined && triageStates.length > 0) {
    if (configured !== undefined && !triageStates.includes(configured.name))
      return unusable(
        `${configured.source} ${JSON.stringify(configured.name)} is not a triage-role state (triage states: ${triageStates.join(", ")})`,
      );
    const triageState = configured?.name ?? (triageStates[0] as string);
    return {
      sink: { kind: "autobuild", tracker, triageState, triageStates },
      filing: { status: "filed" },
    };
  }
  if (configured === undefined) return unusable(discovery);
  // No discovery: file into the named state; the ledger keeps updating by id.
  return {
    sink: { kind: "autobuild", tracker, triageState: configured.name },
    filing: {
      status: "filed",
      reason: `ticket states unavailable (${discovery}); filing into ${configured.name} from ${configured.source}, without in-progress detection`,
    },
  };
}

const outcomeVerb: Record<NightlyOutcome["kind"], string> = {
  created: "filed",
  updated: "updated",
  unchanged: "unchanged",
  "in-progress": "left alone (in progress)",
  "reopened-as-new": "reappeared; filed",
  "refiled-missing": "ticket missing; refiled",
  conflict: "conflict",
  skipped: "skipped",
  error: "error",
};

function outcomeLine(outcome: NightlyOutcome, dryRun: boolean): string {
  const ids = outcome.findingIds.join(", ");
  const would = dryRun ? "would be " : "";
  switch (outcome.kind) {
    case "conflict":
      return `${ids}: conflict — matches ${(outcome.tickets ?? []).join(", ")}; filed nothing`;
    case "skipped":
      return `${ids}: skipped (${outcome.reason})`;
    case "error":
      return `${ids}: error — ${outcome.message}`;
    case "in-progress":
      return `${ids}: ${outcomeVerb[outcome.kind]} — ${outcome.ticket}${outcome.ticketState === undefined ? "" : ` in ${outcome.ticketState}`}`;
    default: {
      const where = [
        outcome.ticket,
        outcome.state === undefined ? undefined : `in ${outcome.state}`,
        outcome.replaced === undefined
          ? undefined
          : `replacing ${outcome.replaced}`,
      ]
        .filter((part) => part !== undefined)
        .join(" ");
      return `${ids}: ${would}${outcomeVerb[outcome.kind]}${where === "" ? "" : ` ${where}`} — ${JSON.stringify(outcome.title)} [${(outcome.labels ?? []).join(", ")}]`;
    }
  }
}

export function renderNightly(result: NightlyResult): string {
  const count = (kind: NightlyOutcome["kind"]) =>
    result.outcomes.filter((outcome) => outcome.kind === kind).length;
  const target =
    result.triageState !== undefined
      ? `autobuild triage (${result.triageState})`
      : `proposals in ${result.outDirectory}`;
  const { filing } = result;
  const warning = result.checkout?.warning;
  const notChecked =
    result.unchecked.length === 0
      ? []
      : [
          `not checked: ${result.unchecked.map((entry) => `${entry.flow} (${entry.cause}: ${entry.detail})`).join(", ")}`,
        ];
  if (result.refused === true)
    return [...(warning === undefined ? [] : [warning]), ...notChecked].join(
      "\n",
    );
  const held = filing.status === "held";
  const skipped = filing.status === "skipped" || held;
  const figma = renderFigmaDrift(result.figmaDrift);
  return [
    // A stale checkout leads, then the filing verdict, then unchecked flows,
    // so the run can never read as a clean night.
    ...(warning === undefined ? [] : [warning]),
    ...(held
      ? [`filing held: ${filing.reason}`]
      : filing.status === "fallback"
        ? [
            `filing: autobuild tracker unusable (${filing.reason}); ${result.dryRun ? "would write" : "wrote"} proposals to ${result.outDirectory}`,
          ]
        : skipped
          ? [`filing skipped: ${filing.reason}`]
          : []),
    ...notChecked,
    ...result.flows
      .filter((flow) => flow.status === "checked")
      .flatMap((flow) => [
        `${flow.flow}: ${flow.newFindings} new finding(s)${flow.probeNotJudged !== undefined ? "; unjudged (probe reached nothing)" : flow.deferred ? "; deferred (host busy), incomplete" : ""}`,
        ...(flow.design === undefined
          ? []
          : [`  design: ${designCoverageLine(flow.design)}`]),
        ...(flow.probeCoverage === undefined
          ? []
          : [`  ${probeReachLine(flow.probeCoverage).line}`]),
        ...(flow.probeRetry === undefined
          ? []
          : [
              `  probe waited ${Number((flow.probeRetry.waitedMs / 1000).toFixed(1))}s for an idle host and retried (load ${nightlyLoad(flow.probeRetry.firstLoad ?? flow.probeRetry.loadBefore)} → ${nightlyLoad(flow.probeRetry.loadAfter)})`,
            ]),
        ...(flow.probeNotJudged === undefined
          ? []
          : [
              `  coverage gap: ${probeNotJudgedLine(flow.probeNotJudged.candidates)}. Fix: ${probeNotJudgedFix(flow.probeRetry, { waitDisabled: flow.probeNotJudged.waitDisabled })}`,
            ]),
      ]),
    ...result.conditions
      .filter((condition) => condition.advisory === true)
      .map((condition) => `warning: ${condition.line}`),
    ...(filing.status === "filed" && filing.reason !== undefined
      ? [`note: ${filing.reason}`]
      : []),
    ...(skipped
      ? []
      : [
          `${result.dryRun ? "Dry run — " : ""}Filing at ${result.severity} and above to ${target}: ${count("created") + count("reopened-as-new") + count("refiled-missing")} filed, ${count("updated")} updated, ${count("unchanged")} unchanged, ${count("in-progress")} in progress, ${count("skipped")} skipped, ${count("conflict")} conflict(s), ${count("error")} error(s)${result.belowSeverity > 0 ? `; ${result.belowSeverity} below ${result.severity}` : ""}`,
        ]),
    ...result.outcomes.map((outcome) => outcomeLine(outcome, result.dryRun)),
    ...result.conditionOutcomes.map(conditionOutcomeLine),
    ...(result.dryRun || held
      ? []
      : [`Ledger: ${result.ledgerPath} (commit it)`]),
    ...(result.digest.length === 0
      ? []
      : [
          "",
          // The digest opens with what was checked, and says so when stale.
          ...(result.checkout === undefined
            ? []
            : [checkoutLine(result.checkout)]),
          ...(warning === undefined ? [] : [`! ${warning}`]),
          ...renderDigest(result.digest),
        ]),
    ...(figma.length === 0 ? [] : ["", ...figma]),
  ].join("\n");
}

function conditionOutcomeLine(outcome: ConditionOutcome): string {
  switch (outcome.kind) {
    case "created":
      return `condition ${outcome.key}: filed ${outcome.ticket}`;
    case "updated":
      return `condition ${outcome.key}: updated ${outcome.ticket}`;
    case "unchanged":
      return `condition ${outcome.key}: unchanged ${outcome.ticket}`;
    case "cleared":
      return `condition ${outcome.key}: cleared; noted on ${outcome.ticket}`;
    case "superseded":
      return `condition ${outcome.key}: superseded ${outcome.ticket} (${outcome.message})`;
    case "skipped":
      return `condition ${outcome.key}: not filed${outcome.message === undefined ? "" : ` (${outcome.message})`}`;
    case "error":
      return `condition ${outcome.key}: error — ${outcome.message}`;
  }
}

function nightlyLoad(load: number | null): string {
  return load === null ? "unknown" : String(Number(load.toFixed(2)));
}
