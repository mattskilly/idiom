import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  beginCheckRecording,
  completeCheckRecording,
} from "../agent/check-state.js";
import { turnEndBlocking } from "../agent/turn-end-blocking.js";
import {
  type A11yTreeBaseInput,
  a11yTreeBaseFromRecord,
  a11yTreeBaseFromRun,
} from "../baseline/a11y-tree.js";
import { resolveRunBaseline } from "../baseline/compare.js";
import { rebaseHint } from "../baseline/rebase.js";
import {
  type BaselineNotRecorded,
  baselineGapDiagnostic,
  type CaptureFailure,
  captureCompleteness,
  recordBaseline,
} from "../baseline/record.js";
import {
  acknowledgementLines,
  renderBaselineComparison,
} from "../baseline/render.js";
import { pixelBaselineDirectory } from "../baseline/store.js";
import {
  type BaselineComparisonSummary,
  displayPath,
  isGateOpen,
  type SummaryFinding,
  summarizeBaselineComparison,
  summarizeFinding,
} from "../baseline/summary.js";
import { devServerWarning } from "../capture/dev-server.js";
import type { CaptureExecutionContext } from "../capture/execution-context.js";
import {
  HOST_PRESSURE_THRESHOLD,
  type IdleWait,
  PROBE_IDLE_WAIT_MS,
  waitForIdleHost,
} from "../capture/idle-wait.js";
import { withRefWorktree } from "../capture/ref-worktree.js";
import type { RunRecord } from "../capture/run-record.js";
import type { CaptureScope } from "../capture/scope.js";
import { type CheckTiming, checkTiming } from "../capture/timings.js";
import type { ProductionBuild } from "../capture/types.js";
import { gitTracked } from "../changed/tracked.js";
import type { PaintedCoverageReport } from "../checks/painted.js";
import { projectChecksConfig } from "../checks/project-config.js";
import { isUnjudgedFailure } from "../checks/types.js";
import { briefCoverageLines } from "../coverage/briefs.js";
import { designCoverageLine } from "../coverage/design.js";
import {
  PROBE_DEPENDENT_RULES,
  type ProbeRetry,
  probeCoverageLines,
  probeNotJudgedFix,
  probeNotJudgedLine,
  probeReachZero,
} from "../coverage/probe.js";
import {
  type FlowStateCoverage,
  stateCoverageLine,
} from "../coverage/states.js";
import type { AcknowledgementLapse } from "../decisions/acknowledgements.js";
import { pendingForRun } from "../decisions/pending.js";
import { decisionQuestion } from "../decisions/question.js";
import {
  buildDigestRecord,
  digestInputs,
  writeDigestRecord,
} from "../digest/record.js";
import { type FlowTrend, loadTrends, renderTrend } from "../digest/trend.js";
import { IdiomError, RunFailure } from "../errors.js";
import { acceptanceText, basisDescription } from "../findings/presentation.js";
import { writeRepeatedChanges } from "../gate/repeated-run.js";
import { interactionContractLines } from "../interaction-contract/report.js";
import {
  findingsMissEvidence,
  type HumanFoundSummary,
  humanFoundLine,
  summarizeMisses,
} from "../learn/misses.js";
import { reviewHint } from "../report/review-hint.js";
import { resolveRun } from "../report/stored-run.js";
import { loadRunTuples } from "../review/artifacts.js";
import type { CatalogFinding } from "../review/catalog.js";
import { describeSpread, isRepeated } from "../review/groups.js";
import {
  type CheckIssue,
  categoryCounts,
  collapseIssues,
} from "../review/issues.js";
import { type CheckGroup, projectIssueSummary } from "../review/summary.js";
import { readEffectiveLaw } from "../rulings/effective.js";
import type { PendingDecision } from "../schemas/pending-decision.js";
import {
  repeatedChangeSettings,
  resolveTurnEndConfig,
  type StressProfile,
} from "../schemas/project.js";
import { severityRank as sharedSeverityRank } from "../schemas/severity.js";
import {
  isStressViewportName,
  type StressInjection,
  stressFindingTag,
  stressIsBaselined,
  stressLabel,
  stressSelectionFor,
} from "../stress/select.js";
import { surfaceKindCountsLine } from "../surface-kind.js";
import type { TestedCommit } from "./check-tested.js";

export type { CheckGroup } from "../review/summary.js";

import { withInterruptedRunScope } from "../capture/run-lifecycle.js";
import { preflightRun, validateForRun } from "../preflight.js";
import type { ReviewOutcome } from "../review/report.js";
import {
  type ReviewDependencies,
  type ReviewRunResult,
  runReview,
} from "../review/run.js";
import { type Finding, findingSchema } from "../schemas/finding.js";
import type { ClusterCause } from "../tickets/cluster.js";
import {
  type ClusterTicketsResult,
  emitClusterTickets,
  renderClusterTicketsResult,
} from "../tickets/emit.js";
import type { BrokenCoverage } from "../unattended/condition.js";
import { type ValidationResult, validateProject } from "../validation.js";
import { deterministicFingerprintSet } from "../verify/evaluate.js";

export type CheckSummary = PaintedCoverageReport & {
  /** The CLI's checks only: the commit tested and its distance from the base. */
  run?:
    | {
        tested: TestedCommit;
        /** How many states were compared with a design. */
        design?: import("../coverage/design.js").DesignCoverage | undefined;
      }
    | undefined;
  decisionNeeded?: PendingDecision[] | undefined;
  decisionQuestion?: string | undefined;
  humanFound?: HumanFoundSummary | undefined;
  captureFailures?: CaptureFailure[] | undefined;
  baselineNotRecorded?: BaselineNotRecorded | undefined;
  verdict?: "deferred" | undefined;
  timedOutTuples?: import("../capture/scope.js").Coordinate[] | undefined;
  /** `check --changed`: tuples its run budget stopped before their state started. */
  budgetTuples?: import("../capture/scope.js").Coordinate[] | undefined;
  /** States with capture errors or expired resource budgets: unjudged, never passing. */
  erroredStates?:
    | Array<
        import("../capture/scope.js").Coordinate & {
          message: string;
          /** Set when the run was interrupted before this state finished. */
          unfinished?:
            | import("../capture/run-progress.js").UnfinishedKind
            | undefined;
        }
      >
    | undefined;
  /** The capture was interrupted; only its finished states were judged. */
  interruption?:
    | {
        reason: "signal" | "process-gone" | "capture-failed";
        signal?: "SIGINT" | "SIGTERM" | undefined;
        cause: string;
        finished: number;
        total: number;
        inProgress: Array<
          import("../capture/scope.js").Coordinate & {
            phase: import("../capture/run-progress.js").RunPhase;
          }
        >;
      }
    | undefined;
  scope?: import("../capture/run-record.js").RunRecord | undefined;
  timings?: import("../capture/timings.js").RunTimings | undefined;
  /** Wall clock and per-phase breakdown; the CLI's last `Timing:` line. */
  timing?: CheckTiming | undefined;
  /** `idiom check --gate`: the plan this flow ran under and what it skipped. */
  gate?: import("../gate/types.js").GateReportSection | undefined;
  coverage?: import("../report/coverage.js").ReportCoverage | undefined;
  /** In-scope probe reach; absent when nothing was probed. */
  probeCoverage?: import("../coverage/probe.js").ProbeReach | undefined;
  /**
   * The probe reached none of its candidates (after any idle-host retry):
   * the rules that depend on it were not judged, and the verdict is deferred.
   */
  probeNotJudged?: ProbeNotJudged | undefined;
  /** The first capture's probe reached nothing under host load; this run is the retry. */
  probeRetry?: ProbeRetry | undefined;
  /** Elements marked data-assumed: content that still needs real data. */
  assumedContent?:
    | import("../coverage/assumed-content.js").AssumedContent[]
    | undefined;
  tickets?: ClusterTicketsResult | undefined;
  build?: ProductionBuild | undefined;
  /** Each reviewed state's surface kind and where it came from. */
  surfaceKinds?: import("../surface-kind.js").StateSurfaceKind[] | undefined;
  interactionContract?:
    | import("../interaction-contract/schema.js").InteractionContract
    | undefined;
  flow: string;
  runDirectory: string;
  reportPath: string;
  findings: SummaryFinding[];
  /** Full/legacy mode findings grouped by element and rule; absent in recorded comparison mode. */
  groups?: CheckGroup[] | undefined;
  /** Ranked presentation only; every group belongs to exactly one issue. */
  issues?: CheckIssue[] | undefined;
  preExistingFindings?: SummaryFinding[];
  fixed?: BaselineComparisonSummary["fixed"];
  baseline?: BaselineComparisonSummary["baseline"];
  baselineNotApplied?: string;
  baselineRecorded?: Awaited<ReturnType<typeof recordBaseline>>;
  blocking: number;
  /** With --baseline: findings already present there and left out. */
  preExisting?: number | undefined;
  /** With --advisory: the model's design-intent review; never gates. */
  advisory?: CheckAdvisory | undefined;
  /** Repeated off-scale values held as questions instead of findings. */
  designSystemQuestions?: CheckDesignSystemQuestion[] | undefined;
  /** One line when the primary checkout's finding names diverged. */
  findingNameWarning?: string | undefined;
  /** Open findings tracked elsewhere: listed, never counted or gated. */
  acknowledgedFindings?: SummaryFinding[] | undefined;
  /** Acknowledgements that no longer hold; those findings count again. */
  acknowledgementLapses?: AcknowledgementLapse[] | undefined;
  /** One line when this run's digest.json could not be written. */
  digestWarning?: string | undefined;
  /** One line when this run's attribution.json could not be written. */
  attributionWarning?: string | undefined;
  /** Open blocker/major/minor counts over this flow's last five full runs. */
  trend?: FlowTrend | undefined;
  /** The first development-server sign capture saw; one warning line. */
  devServer?: NonNullable<RunRecord["devServer"]> | undefined;
  /**
   * Captured coordinates whose declared expectation no longer matches:
   * broken coverage, never counted as reviewed. Present only when non-empty.
   */
  brokenCoverage?: BrokenCoverage[] | undefined;
  /** `--stress` or `checks.stress.gate`: what each profile captured and caused. */
  stress?: CheckStressSummary | undefined;
};

export type ProbeNotJudged = {
  candidates: number;
  /** Rules whose evidence comes only from the probe. */
  rules: string[];
  /** Whether the probe waited for an idle host and captured once more. */
  retried: boolean;
  /** `checks.probe.idleWaitMs` is 0: no wait, no retry. */
  waitDisabled?: true | undefined;
};

/**
 * Captures once more when the first capture's probe reached none of its
 * candidates while the host was under pressure: waits for an idle host
 * (bounded by idleWaitMs), then reruns once, whatever the second result.
 */
export async function withProbeIdleRetry<
  R extends {
    reportCoverage?: import("../report/coverage.js").ReportCoverage | undefined;
    scope?: RunRecord | undefined;
    runDirectory: string;
  },
>(options: {
  first: R;
  /** A fresh capture: never `--from` or `--latest`. */
  fresh: boolean;
  idleWaitMs: number;
  threshold: number;
  wait: (options: {
    threshold: number;
    maxWaitMs: number;
  }) => Promise<IdleWait>;
  rerun: (retry: ProbeRetry) => Promise<R>;
  onProgress?: ((line: string) => void) | undefined;
}): Promise<{ result: R; retry?: ProbeRetry | undefined }> {
  const { first } = options;
  const reach = first.reportCoverage?.probeCoverage?.reach;
  const host = first.scope?.host;
  if (
    !options.fresh ||
    options.idleWaitMs <= 0 ||
    !probeReachZero(reach) ||
    host === undefined ||
    host.pressureReasons.length === 0
  )
    return { result: first };
  options.onProgress?.(
    `Probe reached 0 of ${reach.candidates} controls under host load; waiting up to ${Number((options.idleWaitMs / 1000).toFixed(1))}s for an idle host, then retrying.`,
  );
  const waited = await options.wait({
    threshold: options.threshold,
    maxWaitMs: options.idleWaitMs,
  });
  const loads = [host.loadStart?.[0], host.loadEnd?.[0]].filter(
    (load): load is number => load !== undefined,
  );
  const retry: ProbeRetry = {
    ...waited,
    firstReach: reach,
    firstLoad: loads.length === 0 ? null : Math.max(...loads),
    firstRunDirectory: first.runDirectory,
  };
  return { result: await options.rerun(retry), retry };
}

export type CheckStressSummary = {
  profiles: Array<{
    profile: StressProfile;
    injection: StressInjection;
    tuples: number;
    findings: number;
  }>;
  skipped: Array<{ profile: StressProfile; reason: string }>;
};

/** Per-profile tuple and finding counts for a run that captured profiles. */
export function stressSummary(
  scope: RunRecord | undefined,
  tuples: readonly import("../checks/types.js").CheckTuple[],
  findings: readonly SummaryFinding[],
): CheckStressSummary | undefined {
  if (scope?.stress === undefined) return undefined;
  const profiles = scope.stress.profiles.flatMap((profile) => {
    const captured = tuples.filter(
      (tuple) => tuple.stress?.profile === profile,
    );
    const first = captured[0]?.stress;
    if (first === undefined) return [];
    return [
      {
        profile,
        injection: first.injection,
        tuples: captured.length,
        findings: findings.filter(
          (finding) => finding.stress?.profile === profile,
        ).length,
      },
    ];
  });
  return { profiles, skipped: scope.stress.skipped };
}

export type CheckDesignSystemQuestion = {
  id: string;
  question: string;
  count: number;
  suggestedToken: string;
};

export type CheckAdvisory = {
  path: string;
  outcome: ReviewOutcome;
  patterns: Array<{
    id: string;
    status: "ok" | "failed" | "skipped";
    reason?: string | undefined;
    findings: Array<{
      id: string;
      aspect: string;
      severity: Finding["severity"];
      where: string;
      section: string;
      basis?: Finding["basis"];
      basisDetails?: Finding["basisDetails"];
      acceptance?: Finding["acceptance"];
      problem: string;
      fix: string[];
      evidence?: string | undefined;
    }>;
  }>;
};

const order = sharedSeverityRank;

/**
 * The agent loop: capture, run every deterministic check, and print what to
 * fix in the order to fix it. Fast, model-free and repeatable, so a coding
 * agent can run it after every UI change instead of waiting for a gate.
 */
export type CheckOptions = {
  ref?: string | undefined;
  /**
   * Review the finished tuples of a capture a signal or capture failure
   * interrupted, instead of failing: the only consumer of such a run. The
   * CLI's check, `--changed` and `--gate`, and nightly, set it.
   */
  salvageInterrupted?: boolean | undefined;
  /** Nightly's checkout record, written to each tuple's metadata.json. */
  checkout?: import("../nightly/checkout.js").CheckoutRecord | undefined;
  /** The commit `idiom check` resolved once, before any capture. */
  tested?: TestedCommit | undefined;
  /**
   * `--stress`: the configured profiles (every one by default); a profile
   * name runs that one. Unset, `checks.stress.gate` decides.
   */
  stress?: true | import("../schemas/project.js").StressProfile | undefined;
  changed?: true | string | undefined;
  gate?: boolean | undefined;
  executionContext?: CaptureExecutionContext | undefined;
  flow: string;
  project?: string | undefined;
  cwd?: string | undefined;
  prod?: boolean | undefined;
  scope?: CaptureScope | undefined;
  /** Serve the application on this port instead of a free one. */
  port?: number | undefined;
  /** Refetch pinned Figma frames. */
  refreshDesign?: boolean | undefined;
  /** Probe run target for this run only (`--probe-budget`); 0 = no target. */
  probeBudgetMs?: number | undefined;
  /** `check --changed`'s run budget; controllers only. */
  runBudget?: import("../capture/run-budget.js").CaptureRunBudget | undefined;
  /** Reuse a server already answering at `server.readyUrl` (`--reuse-server`). */
  reuseServer?: boolean | undefined;
  /** Build gate levers (`idiom check --gate`); never set by a plain check. */
  probeDisabled?: boolean | undefined;
  probeRegions?:
    | ReadonlyMap<string, import("../capture/probe.js").ProbeRegion>
    | undefined;
  /**
   * The build gate's leased server: already built and started, bound to its
   * port. Capture uses it like a reused server and never stops it.
   */
  leasedServer?: import("../gate/server-lease.js").LeasedServer | undefined;
  inputIdentity?: string | undefined;
  gateReport?: import("../gate/types.js").GateReportSection | undefined;
  /**
   * Controllers only (`--changed`, `--gate`): compare with this record (the
   * build's base) instead of the newest baseline reachable from HEAD.
   */
  comparison?: import("../baseline/base.js").BaseComparison | undefined;
  /** Controllers only: no comparison exists; gate open findings, say why. */
  comparisonUnavailable?: string | undefined;
  from?: string | undefined;
  latest?: boolean | undefined;
  /** Report only findings this stored run did not already have. */
  baseline?: string | undefined;
  sinceBaseline?: boolean | undefined;
  baselineFile?: string | undefined;
  all?: boolean | undefined;
  emitTickets?: string | undefined;
  /** Also run the advisory design-intent review; never affects the gate. */
  advisory?: boolean | undefined;
  /** Ignore the primary checkout's finding names (throwaway worktrees). */
  isolatedRegistry?: boolean | undefined;
  dependencies?: ReviewDependencies | undefined;
};

/** Whether recording this flow's baseline would write a file Git tracks. */
async function baselineTracked(
  validated: ValidationResult,
  flow: string,
  path: string,
): Promise<boolean> {
  const tracked = await gitTracked(
    validated.stateProjectDirectory ?? validated.projectDirectory,
    [path, pixelBaselineDirectory(dirname(path), flow)],
  );
  return tracked.size > 0;
}

export async function checkCommand(
  options: CheckOptions,
): Promise<CheckSummary> {
  return (await checkWithReview({ ...options, recordAgentCheck: true }))
    .summary;
}

/** Internal rich seam for controllers; normal check output stays unchanged. */
export async function checkWithReview(
  options: CheckOptions & {
    bootstrapBaseline?: boolean;
    materializeAllDeterministic?: boolean;
    /** Only public live check commands count toward the agent reminder. */
    recordAgentCheck?: boolean;
  },
): Promise<{ summary: CheckSummary; review: ReviewRunResult }> {
  if (
    options.salvageInterrupted === true &&
    options.ref === undefined &&
    options.executionContext === undefined
  )
    return withInterruptedRunScope(() =>
      checkWithReview({ ...options, salvageInterrupted: false }),
    );
  if (options.ref !== undefined) {
    const conflicts = [
      options.from !== undefined && "--from",
      options.latest && "--latest",
      options.changed !== undefined && "--changed",
      options.gate && "--gate",
      options.reuseServer && "--reuse-server",
    ].filter(Boolean);
    if (conflicts.length)
      throw new IdiomError(
        `--ref cannot be combined with ${conflicts.join(", ")}; it requires a fresh named-flow capture with an owned server`,
      );
    return withRefWorktree(
      {
        ...options,
        ref: options.ref,
        dependencies: options.dependencies?.capture,
      },
      (executionContext) =>
        checkWithReview({
          ...options,
          ref: undefined,
          executionContext,
          dependencies: {
            ...options.dependencies,
            capture: {
              ...options.dependencies?.capture,
              signal: executionContext.signal,
            },
          },
        }),
    );
  }
  const clock = options.dependencies?.monotonicNow ?? (() => performance.now());
  const started = clock();
  const {
    baseline,
    sinceBaseline,
    baselineFile,
    all,
    emitTickets,
    advisory,
    materializeAllDeterministic,
    recordAgentCheck,
    bootstrapBaseline,
    comparison,
    comparisonUnavailable,
    stress,
    salvageInterrupted: _salvage,
    ...reviewOptions
  } = options;
  const selectors = [
    baseline !== undefined,
    sinceBaseline === true,
    baselineFile !== undefined,
  ].filter(Boolean).length;
  if (selectors > 1 || (all === true && selectors > 0))
    throw new IdiomError(
      "--all, --baseline, --since-baseline and --baseline-file are mutually exclusive",
    );
  let recordedMode = all !== true && baseline === undefined;
  let baselineNotApplied: string | undefined;
  let bootstrap: Parameters<typeof recordBaseline>[0] | undefined;
  let selectedRecord:
    | import("../baseline/schema.js").BaselineRecord
    | undefined;
  // Preflight: everything that can refuse the run does so here, before a
  // server starts or a capture begins.
  const validated =
    options.executionContext?.validated ?? (await validateForRun(options));
  const flow = validated.flows[0]?.flow;
  if (flow === undefined) throw new IdiomError(`unknown flow ${options.flow}`);
  if (recordedMode && comparison === undefined && comparisonUnavailable) {
    recordedMode = false;
    baselineNotApplied = `baseline not applied: ${comparisonUnavailable}`;
  }
  if (recordedMode && comparison === undefined) {
    const { selected, path, file } = await resolveRunBaseline({
      validated,
      flow,
      baselineFile,
      comparisonCommit: options.executionContext?.commit,
      cwd: options.cwd,
    });
    selectedRecord = selected?.record;
    if (selected === undefined) {
      const rebase = await rebaseHint({
        projectDirectory: validated.projectDirectory,
        file,
        onto: options.executionContext?.commit ?? "HEAD",
      });
      if (sinceBaseline === true || baselineFile !== undefined)
        throw new RunFailure({
          stage: "preflight",
          cause: "baseline-missing",
          headline: `no recorded baseline for "${flow.id}" reachable from HEAD in ${path}`,
          // The same content is in history: re-anchor rather than re-record.
          hint:
            rebase ??
            `run idiom baseline record ${flow.id} on a clean committed tree and commit it`,
        });
      if (bootstrapBaseline === false) {
        recordedMode = false;
        baselineNotApplied = `baseline not applied: no reachable recorded baseline; changed checks never initialize one${rebase === undefined ? "" : `; Fix: ${rebase}`}`;
      } else if (await baselineTracked(validated, flow.id, path)) {
        recordedMode = false;
        baselineNotApplied = `baseline not applied: ${displayPath(options.cwd ?? process.cwd(), path)} is tracked by Git and has no record reachable from HEAD, and check never changes a tracked baseline; Fix: ${rebase ?? `run idiom baseline record ${flow.id} on a clean committed tree and commit it`}`;
      } else
        bootstrap = {
          validated,
          flow,
          runDirectory: "",
          requireHead: true,
          expectedCommit: options.executionContext?.commit,
        };
    }
  }
  await preflightRun({
    validated,
    baseline:
      bootstrap !== undefined &&
      options.from === undefined &&
      options.latest !== true
        ? "record-from-fresh-capture"
        : "none",
    allHint: true,
    capture:
      options.from === undefined && options.latest !== true
        ? { prod: options.prod }
        : undefined,
    isolatedRegistry: options.isolatedRegistry,
    stateProjectDirectory: options.executionContext?.stateProjectDirectory,
  });
  const recording =
    recordAgentCheck === true &&
    options.from === undefined &&
    options.latest !== true
      ? await beginCheckRecording({
          ...options,
          project:
            options.executionContext?.stateProjectDirectory ?? options.project,
        })
      : undefined;
  // The digest record needs every coordinate's occurrence and the ranking
  // context in every mode, not only the recorded comparison.
  // Stress profiles: the flag's, else the configured list when the gate
  // runs them. A stored run (`--from`, `--latest`) captures nothing.
  const stressProfiles = stressSelectionFor(validated.project, stress);
  const stateDirectory =
    validated.stateProjectDirectory ?? validated.projectDirectory;
  // `--baseline <run>`: the stored run gives both the known fingerprints and
  // the before trees, so it is read before the review.
  let storedBaseline:
    | {
        validated: typeof validated;
        tuples: import("../checks/types.js").CheckTuple[];
      }
    | undefined;
  if (baseline !== undefined) {
    const storedValidated =
      options.executionContext?.validated ??
      (await validateProject({
        project: options.project,
        flow: options.flow,
        cwd: options.cwd,
      }));
    const record = storedValidated.flows[0];
    if (record !== undefined)
      storedBaseline = {
        validated: storedValidated,
        tuples: (
          await loadRunTuples(
            storedValidated,
            record.flow,
            (
              await resolveRun(
                storedValidated.stateProjectDirectory ??
                  storedValidated.projectDirectory,
                baseline,
              )
            ).runDirectory,
            { lazyEvidence: true },
          )
        ).tuples,
      };
  }
  const a11yTreeBase: A11yTreeBaseInput =
    storedBaseline !== undefined
      ? a11yTreeBaseFromRun(storedBaseline.tuples)
      : recordedMode && comparison?.source === "fallback"
        ? {
            reason:
              "the comparison record is a fallback behind the base; merged changes since it would read as this build's",
          }
        : recordedMode && comparison !== undefined
          ? await a11yTreeBaseFromRecord(stateDirectory, comparison.record)
          : recordedMode && selectedRecord !== undefined
            ? await a11yTreeBaseFromRecord(stateDirectory, selectedRecord)
            : recordedMode && bootstrap !== undefined
              ? {
                  reason:
                    "no recorded baseline to compare with yet; this run records the first one",
                }
              : {
                  reason:
                    baselineNotApplied ??
                    "check --all compares with no baseline",
                };
  const reviewArgs = {
    ...reviewOptions,
    a11yTreeBase,
    ...(stressProfiles === undefined ? {} : { stressProfiles }),
    ...(options.gate || options.gateReport
      ? {
          contractComparison: {
            record:
              comparison?.source === "fallback"
                ? undefined
                : comparison?.record,
            ...(comparison?.source !== "fallback" &&
            comparison?.declared !== undefined
              ? { declared: comparison.declared }
              : {}),
          },
        }
      : {}),
    deterministicOnly: true,
    leaveTracked: true,
    includeIssueRankingContext: true,
    ...(advisory === true ? { advisory: true } : {}),
    ...(materializeAllDeterministic === true
      ? { materializeAllDeterministic: true }
      : {}),
    includeDeterministicOccurrences: true,
    recordAttribution: true,
  };
  const captureDependencies = options.dependencies?.capture;
  const idleWaitMs =
    validated.project.checks.probe.idleWaitMs ?? PROBE_IDLE_WAIT_MS;
  const fresh = options.from === undefined && options.latest !== true;
  // A probe that reached nothing under host load waits for an idle host and
  // captures once more; everything below sees only the run that counts.
  const { result, retry: probeRetry } = await withProbeIdleRetry({
    first: await runReview(reviewArgs),
    fresh,
    idleWaitMs,
    threshold:
      validated.project.capture.hostPressureThreshold ??
      HOST_PRESSURE_THRESHOLD,
    wait: (wait) =>
      waitForIdleHost({
        ...wait,
        readHost: captureDependencies?.readHost,
        monotonicNow:
          captureDependencies?.monotonicNow ??
          options.dependencies?.monotonicNow,
        sleep: captureDependencies?.sleep,
        signal: captureDependencies?.signal,
      }),
    rerun: (retry) => runReview({ ...reviewArgs, probeRetry: retry }),
    onProgress: captureDependencies?.onLifecycleDiagnostic,
  });
  options.dependencies?.capture?.signal?.throwIfAborted();
  // Stored runs outlive the check: read their evidence on demand.
  const loaded = await loadRunTuples(validated, flow, result.runDirectory, {
    lazyEvidence: true,
  });
  const brokenCoverage: BrokenCoverage[] = loaded.tuples
    .filter((tuple) => tuple.failure === undefined && tuple.mismatches.length)
    .map((tuple) => ({
      state: tuple.state,
      viewport: tuple.viewport,
      colorScheme: tuple.colorScheme ?? validated.project.capture.colorScheme,
      mismatches: tuple.mismatches,
    }));
  const completeness = captureCompleteness(
    loaded,
    validated.project.capture.colorScheme,
  );
  const captureFailures = completeness.failures;
  const ordinaryFailure = captureFailures.some(
    (failure) => !isUnjudgedFailure(failure),
  );
  const erroredFailures = captureFailures.filter((failure) => failure.errored);
  const hostDeferred = (result.scope?.deferredTuples?.length ?? 0) > 0;
  const budgetTuples = result.scope?.budgetTuples ?? [];
  let baselineNotRecorded: BaselineNotRecorded | undefined;
  if (
    bootstrap !== undefined &&
    (captureFailures.length > 0 || loaded.tuples.length === 0)
  ) {
    bootstrap = undefined;
    recordedMode = false;
    // A mixed run names its ordinary gaps; only a purely host-busy one defers.
    if (hostDeferred && !ordinaryFailure)
      baselineNotApplied =
        "baseline not applied: host busy; initialization did not occur because review is deferred";
    else if (erroredFailures.length > 0 && !ordinaryFailure)
      baselineNotApplied =
        result.incomplete !== undefined
          ? "baseline not applied: the run was interrupted; initialization did not occur because review is incomplete"
          : `baseline not applied: ${erroredFailures.length} state(s) errored; initialization did not occur because review is incomplete`;
    else
      baselineNotRecorded = baselineGapDiagnostic(
        captureFailures,
        completeness.total,
      );
  }
  const baselineRecorded =
    bootstrap === undefined
      ? undefined
      : await recordBaseline({
          ...bootstrap,
          runDirectory: result.runDirectory,
        });
  let known: Set<string> | undefined;
  if (storedBaseline !== undefined)
    known = deterministicFingerprintSet(
      storedBaseline.tuples,
      storedBaseline.validated.project.capture.colorScheme,
      await projectChecksConfig(storedBaseline.validated),
    );
  const findings = findingSchema
    .array()
    .parse(JSON.parse(await readFile(result.findingsPath, "utf8")));
  let summary: CheckSummary;
  if (recordedMode) {
    summary = {
      flow: options.flow,
      ...(result.build === undefined ? {} : { build: result.build }),
      runDirectory: result.runDirectory,
      reportPath: result.reportPath,
      ...(await summarizeBaselineComparison(
        {
          ...options,
          validated,
          comparisonCommit: options.executionContext?.commit,
          comparison,
        },
        result,
        findings,
      )),
      ...(baselineRecorded === undefined ? {} : { baselineRecorded }),
    };
  } else {
    const deferredIds = new Set(
      result.deferredFindings.map((finding) => finding.id),
    );
    const unresolved = [...findings, ...result.deferredFindings].filter(
      isGateOpen,
    );
    const open = unresolved.filter(
      (finding) => finding.acknowledgement === undefined,
    );
    const acknowledged = unresolved.filter(
      (finding) => finding.acknowledgement !== undefined,
    );
    const live = open
      .filter(
        (finding) => known === undefined || !known.has(finding.fingerprint),
      )
      .sort(
        (left, right) =>
          order[left.severity] - order[right.severity] ||
          left.state.localeCompare(right.state) ||
          left.id.localeCompare(right.id),
      );
    const base = options.cwd ?? process.cwd();
    const summaries = new Map(
      live.map((finding) => [
        finding.id,
        {
          ...(deferredIds.has(finding.id) ? { deferred: true } : {}),
          ...summarizeFinding(finding, result, base),
        },
      ]),
    );
    const { groups, issues } = projectIssueSummary({
      findings: live,
      groups: result.groups,
      summaries,
      deferredIds,
      primaryActionSelectors: result.primaryActionSelectors,
      rankingContext: result.issueRankingContext,
    });
    summary = {
      flow: options.flow,
      ...(result.build === undefined ? {} : { build: result.build }),
      runDirectory: result.runDirectory,
      reportPath: result.reportPath,
      findings: live.map(
        (finding) => summaries.get(finding.id) as SummaryFinding,
      ),
      groups,
      issues,
      blocking: live.filter(
        (finding) =>
          (finding.severity === "blocker" || finding.severity === "major") &&
          finding.basis !== "judged",
      ).length,
      ...(known === undefined
        ? {}
        : { preExisting: open.length - live.length }),
      acknowledgedFindings: acknowledged.map((finding) => ({
        ...(deferredIds.has(finding.id) ? { deferred: true } : {}),
        ...summarizeFinding(finding, result, base),
      })),
      acknowledgementLapses: result.acknowledgementLapses,
    };
  }
  if (result.tested !== undefined) summary.run = { tested: result.tested };
  summary.interactionContract = result.interactionContract;
  // A fallback record sits behind the base: intervening merged changes would
  // read as this build's, so only a true before record is compared.
  const before =
    recordedMode && comparison?.source !== "fallback"
      ? result.receiptBaseline
      : undefined;
  let repeatedChangesPath: string | undefined;
  if (before !== undefined)
    try {
      repeatedChangesPath = await writeRepeatedChanges({
        stateProjectDirectory:
          validated.stateProjectDirectory ?? validated.projectDirectory,
        flow: options.flow,
        runDirectory: result.runDirectory,
        tuples: loaded.tuples,
        before,
        newFindings: summary.findings,
        rulings: (
          await readEffectiveLaw(
            join(
              validated.projectDirectory,
              validated.project.design.designFile,
            ),
            validated.stateProjectDirectory ?? validated.projectDirectory,
          )
        ).resolutions,
        settings: repeatedChangeSettings(validated.project),
      });
    } catch (error) {
      process.stderr.write(
        `Warning: repeated-container comparison skipped: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  summary.decisionNeeded = await pendingForRun({
    projectDirectory:
      validated.stateProjectDirectory ?? validated.projectDirectory,
    designPath: join(
      validated.projectDirectory,
      validated.project.design.designFile,
    ),
    runDirectory: result.runDirectory,
    findings: result.deterministicOccurrences ?? [
      ...findings,
      ...result.deferredFindings,
    ],
    unruledDecisionsPath: result.unruledDecisionsPath,
    repeatedChangesPath,
    flow: options.flow,
  });
  summary.decisionQuestion = decisionQuestion(summary.decisionNeeded);
  if (baselineNotApplied !== undefined)
    summary.baselineNotApplied = baselineNotApplied;
  if (result.designSystemQuestions.length > 0)
    summary.designSystemQuestions = result.designSystemQuestions.map(
      (decision) => ({
        id: decision.id,
        question: decision.question,
        count: decision.scaleCluster?.count ?? 0,
        suggestedToken: decision.scaleCluster?.suggestedToken ?? "",
      }),
    );
  if (result.advisory !== undefined) {
    const base = options.cwd ?? process.cwd();
    summary.advisory = {
      path: displayPath(base, result.advisory.path),
      outcome: result.advisory.review.outcome,
      patterns: result.advisory.review.patterns.map((pattern) => ({
        id: pattern.id,
        status: pattern.status,
        ...(pattern.reason === undefined ? {} : { reason: pattern.reason }),
        findings: pattern.findings.map(({ aspect, section, finding }) => {
          const evidence =
            finding.evidence.screenshots.find((path) =>
              path.includes("/crops/"),
            ) ?? finding.evidence.screenshots[0];
          return {
            id: finding.id,
            aspect,
            severity: finding.severity,
            where: `${finding.state}/${finding.viewport}${finding.colorScheme === undefined ? "" : `/${finding.colorScheme}`}`,
            section,
            problem: finding.explanation,
            basis: finding.basis,
            basisDetails: finding.basisDetails,
            acceptance: finding.acceptance,
            fix: acceptanceText(finding),
            ...(evidence === undefined
              ? {}
              : {
                  evidence: displayPath(
                    base,
                    `${result.runDirectory}/${evidence}`,
                  ),
                }),
          };
        }),
      })),
    };
  }
  if (result.findingNameWarning !== undefined)
    summary.findingNameWarning = result.findingNameWarning;
  if (hostDeferred) {
    summary.verdict = "deferred";
    summary.timedOutTuples = result.scope?.deferredTuples;
  }
  // States the run budget never reached: review is incomplete, never passing.
  if (budgetTuples.length) {
    summary.verdict = "deferred";
    summary.budgetTuples = budgetTuples;
  }
  // Capture errors and expired state budgets are unjudged. Findings elsewhere
  // still block first and `--deferred warn` never waives these failures.
  if (erroredFailures.length)
    summary.erroredStates = erroredFailures.map(
      ({ state, viewport, colorScheme, message, unfinished }) => ({
        state,
        viewport,
        colorScheme,
        message,
        ...(unfinished === undefined ? {} : { unfinished }),
      }),
    );
  if (result.incomplete !== undefined)
    summary.interruption = {
      reason: result.incomplete.reason,
      ...(result.incomplete.signal === undefined
        ? {}
        : { signal: result.incomplete.signal }),
      cause: result.incomplete.cause,
      finished: result.incomplete.finished,
      total: result.incomplete.total,
      inProgress: result.incomplete.inProgress,
    };
  if (captureFailures.length) summary.captureFailures = captureFailures;
  if (brokenCoverage.length) summary.brokenCoverage = brokenCoverage;
  if (baselineNotRecorded) summary.baselineNotRecorded = baselineNotRecorded;
  summary.scope = result.scope;
  const stressed = stressSummary(result.scope, loaded.tuples, summary.findings);
  if (stressed !== undefined) summary.stress = stressed;
  summary.timings = result.timings;
  summary.coverage = result.reportCoverage;
  const design = result.reportCoverage?.designCoverage;
  if (summary.run !== undefined && design !== undefined)
    summary.run.design = design;
  const reach = result.reportCoverage?.probeCoverage?.reach;
  if (reach !== undefined) summary.probeCoverage = reach;
  if (probeRetry !== undefined) summary.probeRetry = probeRetry;
  // A probe that reached nothing judged nothing: the flow is unjudged, never clean.
  if (probeReachZero(reach)) {
    summary.verdict = "deferred";
    summary.probeNotJudged = {
      candidates: reach.candidates,
      rules: [...PROBE_DEPENDENT_RULES],
      retried: probeRetry !== undefined,
      ...(probeRetry === undefined && idleWaitMs === 0
        ? { waitDisabled: true as const }
        : {}),
    };
  }
  const assumed = result.reportCoverage?.assumedContent;
  if (assumed !== undefined && assumed.length > 0)
    summary.assumedContent = assumed;
  if (result.surfaceKinds !== undefined && result.surfaceKinds.length > 0)
    summary.surfaceKinds = result.surfaceKinds;
  if (result.checkCoverage !== undefined)
    summary.checkCoverage = result.checkCoverage;
  if (emitTickets !== undefined) {
    const { records, rootCauses, issueScores } = clusterInputsFromCheck(
      summary,
      result,
      findings,
    );
    summary.tickets = await emitClusterTickets({
      project: options.project,
      cwd: options.cwd,
      out: emitTickets,
      rootCauses,
      issueScores,
      isolatedRegistry: options.isolatedRegistry,
      leaveTracked: true,
      selection: { policy: "current-run", records },
    });
  }
  const digestWarning = await recordDigest({
    validated,
    flow: options.flow,
    result,
    now: options.dependencies?.now?.() ?? new Date(),
  });
  if (digestWarning !== undefined) summary.digestWarning = digestWarning;
  // After the digest record, so this run is the newest point.
  summary.trend = await loadTrends({
    projectDirectory:
      validated.stateProjectDirectory ?? validated.projectDirectory,
    reports: dirname(result.runDirectory),
    flows: [options.flow],
  })
    .then((trends) => trends[0])
    .catch(() => undefined);
  if (result.scope?.devServer !== undefined)
    summary.devServer = result.scope.devServer;
  if (result.attributionWarning !== undefined)
    summary.attributionWarning = result.attributionWarning;
  summary.humanFound = await summarizeMisses({
    projectDirectory: validated.projectDirectory,
    extra: findingsMissEvidence(
      [
        ...findings,
        ...result.deferredFindings,
        ...(result.deterministicOccurrences ?? []),
        ...(result.rejectedOccurrences ?? []),
      ],
      basename(result.runDirectory),
    ),
  }).catch(() => undefined);
  options.dependencies?.capture?.signal?.throwIfAborted();
  await completeCheckRecording(
    recording,
    result.reportCoverage,
    options.dependencies?.capture?.signal,
    recording === undefined
      ? undefined
      : {
          open: turnEndBlocking(
            [{ flow: options.flow, summary }],
            resolveTurnEndConfig(validated.project).failOn,
          ).blocking.length,
        },
  );
  if (options.gateReport !== undefined) summary.gate = options.gateReport;
  summary.timing = checkTiming(result.timings, clock() - started);
  return { summary, review: result };
}

/** A check's ticketable records with their root causes and issue scores. */
export type ClusterInputs = {
  records: CatalogFinding[];
  rootCauses: Map<string, ClusterCause>;
  issueScores: Map<string, number>;
};

/**
 * The records a check's summary reports as actionable (not deferred, not
 * occurrence-only), with each one's root cause and best issue score.
 */
export function clusterInputsFromCheck(
  summary: Pick<CheckSummary, "findings" | "issues" | "groups">,
  result: Pick<ReviewRunResult, "runDirectory" | "findingsPath">,
  findings: readonly Finding[],
): ClusterInputs {
  const actionable = new Set(
    summary.findings
      .filter(
        (finding) =>
          finding.deferred !== true && finding.occurrenceOnly !== true,
      )
      .map((finding) => finding.id),
  );
  const records = findings
    .filter((finding) => actionable.has(finding.id))
    .map((finding) => ({
      finding,
      runId: basename(result.runDirectory),
      runDirectory: result.runDirectory,
      findingsPath: result.findingsPath,
    }));
  const rootCauses = new Map<string, ClusterCause>();
  for (const issue of summary.issues ?? []) {
    const cause = issue.rootCause;
    if (cause === undefined) continue;
    const { symptoms, counts: _counts, ...rest } = cause;
    for (const symptom of symptoms)
      for (const finding of symptom.findings)
        rootCauses.set(finding.id, { ...rest, symptoms: symptoms.length });
  }
  const recordIds = new Set(records.map((record) => record.finding.id));
  const issueScores = new Map<string, number>();
  const groupsById = new Map(
    (summary.groups ?? []).map((group) => [group.id, group]),
  );
  for (const issue of summary.issues ?? [])
    for (const groupId of issue.groups)
      for (const member of groupsById.get(groupId)?.members ?? []) {
        if (!recordIds.has(member.id)) continue;
        issueScores.set(
          member.id,
          Math.max(issueScores.get(member.id) ?? -Infinity, issue.score),
        );
      }
  return { records, rootCauses, issueScores };
}

/** Bookkeeping for `idiom digest`; a failure warns and never fails the check. */
async function recordDigest(options: {
  validated: Pick<ValidationResult, "projectDirectory" | "project">;
  flow: string;
  result: ReviewRunResult;
  now: Date;
}): Promise<string | undefined> {
  const { result } = options;
  const baselined = stressIsBaselined(options.validated.project);
  const digested = (viewport: string) =>
    baselined || !isStressViewportName(viewport);
  try {
    if (result.deterministicOccurrences === undefined)
      throw new IdiomError("internal: check did not collect its occurrences");
    await writeDigestRecord(
      result.runDirectory,
      buildDigestRecord({
        flow: options.flow,
        runDirectory: result.runDirectory,
        projectDirectory: options.validated.projectDirectory,
        reportPath: result.reportPath,
        // A one-off `--stress` run's tuples stay out of the digest, so the
        // next plain run does not read their findings as fixed.
        occurrences: [
          ...result.deterministicOccurrences,
          ...(result.rejectedOccurrences ?? []),
        ].filter((finding) => digested(finding.viewport)),
        appliedDecisions: result.appliedDecisions,
        coverage: result.reportCoverage,
        scope: result.scope,
        captured: [...(result.issueRankingContext?.keys() ?? [])].filter(
          (key) => digested(key.split("/")[1] ?? ""),
        ),
        ...digestInputs({
          scope: result.scope,
          coverage: result.reportCoverage,
          checks: options.validated.project.checks,
        }),
        rankingContext: result.issueRankingContext,
        now: options.now,
      }),
    );
    return undefined;
  } catch (error) {
    return `digest record not written: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/**
 * "Stress: long-text (DOM substitution) 2 findings; zoom-200 0; narrow
 * skipped: …" — one line when the run captured stress profiles.
 */
export function stressSummaryLines(
  stress: CheckStressSummary | undefined,
): string[] {
  if (stress === undefined) return [];
  const parts = [
    ...stress.profiles.map(
      (entry) =>
        `${stressLabel(entry)} ${entry.findings} finding${entry.findings === 1 ? "" : "s"}`,
    ),
    ...stress.skipped.map(
      (entry) => `${entry.profile} skipped: ${entry.reason}`,
    ),
  ];
  return parts.length === 0 ? [] : [`Stress: ${parts.join("; ")}`];
}

/** One line per state whose declared expectation stopped matching. */
export function brokenCoverageLines(
  broken: readonly BrokenCoverage[] | undefined,
): string[] {
  const byState = new Map<string, string[]>();
  for (const entry of broken ?? [])
    byState.set(entry.state, [
      ...(byState.get(entry.state) ?? []),
      `${entry.viewport}/${entry.colorScheme}`,
    ]);
  return [...byState].map(
    ([state, coordinates]) =>
      `broken coverage: ${state} (${coordinates.join(", ")}) — expect no longer matches; not counted as reviewed`,
  );
}

function renderCheckSummaryBody(
  summary: CheckSummary,
  options: {
    humanFound?: boolean | undefined;
    now?: Date | undefined;
    ungrouped?: boolean | undefined;
    top?: number | undefined;
    all?: boolean | undefined;
    /**
     * Print the one `probe coverage:` line (default). Multi-flow runs turn
     * it off and print one aggregate line instead.
     */
    probeCoverageLine?: boolean | undefined;
  } = {},
): string {
  let output = withAcknowledgements(
    withDesignSystemQuestions(
      withAdvisory(
        summary.groups !== undefined &&
          summary.baseline === undefined &&
          options.ungrouped !== true
          ? summary.preExisting !== undefined
            ? renderCheckGroups(summary, summary.groups)
            : renderCheckIssues(
                summary,
                summary.groups,
                summary.issues ?? collapseIssues(summary.groups, new Set()),
                options,
              )
          : renderCheckFindings(summary),
        summary.advisory,
      ),
      summary.designSystemQuestions,
    ),
    summary,
  );
  const probeGap = probeNotJudgedSummaryLine(summary);
  if (
    summary.probeNotJudged !== undefined &&
    !summary.timedOutTuples?.length &&
    !summary.budgetTuples?.length
  )
    output = output.replace(
      /clean — no (?:open|new) deterministic findings/,
      `unjudged — the interaction probe reached none of ${summary.probeNotJudged.candidates} controls`,
    );
  else if (summary.verdict === "deferred")
    output = output.replace(
      /clean — no (?:open|new) deterministic findings/,
      "deferred — review incomplete",
    );
  else if (summary.interruption !== undefined)
    output = output.replace(
      /clean — no (?:open|new) deterministic findings/,
      `incomplete — run stopped (${summary.interruption.cause}); ${summary.interruption.finished} of ${summary.interruption.total} finished, ${summary.interruption.total - summary.interruption.finished} not judged`,
    );
  else if (summary.erroredStates?.length)
    output = output.replace(
      /clean — no (?:open|new) deterministic findings/,
      `incomplete — ${summary.erroredStates.length} state(s) errored and were not judged`,
    );
  const gaps = (summary.captureFailures ?? []).filter(
    (failure) => failure.errored !== true,
  );
  const errored = (summary.erroredStates ?? []).filter(
    (tuple) => tuple.unfinished === undefined,
  );
  const unfinished = (summary.erroredStates ?? []).filter(
    (tuple) =>
      tuple.unfinished !== undefined && tuple.unfinished !== "not-started",
  );
  const notStarted = (summary.erroredStates ?? []).filter(
    (tuple) => tuple.unfinished === "not-started",
  ).length;
  output = [
    ...(summary.coverage?.runDiagnostics ?? []),
    output,
    ...(unfinished.length || notStarted
      ? [
          "Unfinished states:",
          ...unfinished
            .slice(0, 20)
            .map(
              (tuple) =>
                `  ${tuple.state}/${tuple.viewport}/${tuple.colorScheme}: ${tuple.message}`,
            ),
          ...(unfinished.length > 20
            ? [`  … and ${unfinished.length - 20} more`]
            : []),
          ...(notStarted
            ? [`  ${notStarted} state(s) not started: the run stopped first`]
            : []),
        ]
      : []),
    ...(errored.length
      ? [
          "Errored states:",
          ...errored.map(
            (tuple) =>
              `  ${tuple.state}/${tuple.viewport}/${tuple.colorScheme}: errored: ${tuple.message}`,
          ),
        ]
      : []),
    ...(gaps.length || probeGap !== undefined
      ? [
          "Coverage gaps:",
          ...(probeGap === undefined ? [] : [`  ${probeGap}`]),
          ...gaps.map(
            (tuple) =>
              `  ${tuple.state}/${tuple.viewport}/${tuple.colorScheme}: ${tuple.stage}: ${tuple.message}`,
          ),
        ]
      : []),
    ...brokenCoverageLines(summary.brokenCoverage),
    ...stressSummaryLines(summary.stress),
  ].join("\n");
  const notice =
    summary.baselineRecorded === undefined
      ? ""
      : `Automatically recorded baseline at ${summary.baselineRecorded.commit.slice(0, 12)} → ${summary.baselineRecorded.path}. Commit this file${summary.baselineRecorded.pixelCount > 0 ? ` and ${summary.baselineRecorded.pixelDirectory}` : ""}. Use idiom baseline accept ${summary.flow} after intentional changes.\n`;
  let covered = withBriefCoverage(
    withProbeCoverage(
      withStateCoverage(
        withDesignCoverage(output, summary.coverage),
        summary.coverage?.stateCoverage,
      ),
      summary.coverage,
      options.probeCoverageLine !== false,
    ),
    summary.coverage,
  );
  const kindLine = surfaceKindCountsLine(summary.surfaceKinds);
  const trendLines = [
    ...(kindLine === undefined ? [] : [kindLine]),
    ...renderTrend(summary.trend),
  ];
  if (trendLines.length > 0) {
    const lines = covered.trimEnd().split("\n");
    const index = lines.at(-1)?.startsWith("Full report: ")
      ? lines.length - 1
      : lines.length;
    lines.splice(index, 0, ...trendLines);
    covered = `${lines.join("\n")}\n`;
  }
  if (options.humanFound !== false && summary.humanFound) {
    const lines = covered.trimEnd().split("\n");
    const index = lines.at(-1)?.startsWith("Full report: ")
      ? lines.length - 1
      : lines.length;
    lines.splice(
      index,
      0,
      humanFoundLine(summary.humanFound, options.now ?? new Date()),
    );
    covered = `${lines.join("\n")}\n`;
  }
  return (
    notice +
    (summary.decisionQuestion ? `${summary.decisionQuestion}\n` : "") +
    (summary.tickets === undefined
      ? covered
      : `${covered}${renderClusterTicketsResult(summary.tickets)}\n`) +
    (summary.devServer === undefined
      ? ""
      : `${devServerWarning(summary.flow, summary.devServer)}\n`) +
    (summary.digestWarning === undefined
      ? ""
      : `Warning: ${summary.digestWarning}\n`) +
    (summary.attributionWarning === undefined
      ? ""
      : `Warning: ${summary.attributionWarning}\n`)
  );
}

/** `<flow>: not judged: the interaction probe reached none of N controls (rules). Fix: …` */
export function probeNotJudgedSummaryLine(
  summary: Pick<CheckSummary, "flow" | "probeNotJudged" | "probeRetry">,
): string | undefined {
  const gap = summary.probeNotJudged;
  if (gap === undefined) return undefined;
  return `${summary.flow}: ${probeNotJudgedLine(gap.candidates)} (${gap.rules.join(", ")}). Fix: ${probeNotJudgedFix(summary.probeRetry, { waitDisabled: gap.waitDisabled })}`;
}

/**
 * The state coverage line goes just before the trailing `Full report:` line,
 * or last, so the parsed output forms keep their places.
 */
function withStateCoverage(
  output: string,
  coverage: FlowStateCoverage | undefined,
): string {
  if (coverage === undefined) return output;
  const line = stateCoverageLine(coverage);
  const lines = output.replace(/\n$/, "").split("\n");
  const last = lines.at(-1) ?? "";
  if (last.startsWith("Full report: "))
    return `${[...lines.slice(0, -1), line, last].join("\n")}\n`;
  return `${[...lines, line].join("\n")}\n`;
}

/**
 * How much of each state the interaction probe exercised, with a warning
 * when too much went unreached; placed like the state coverage line.
 */
function withProbeCoverage(
  output: string,
  coverage: CheckSummary["coverage"],
  reachLine: boolean,
): string {
  const probe = coverage?.probeCoverage;
  if (probe === undefined) return output;
  const { line, header, states, warning } = probeCoverageLines(
    probe,
    coverage?.stateLabels,
  );
  const block = [
    ...(reachLine && line !== undefined ? [line] : []),
    header,
    ...states.map((line) => `  ${line}`),
    ...(warning === undefined ? [] : [`Warning: ${warning}`]),
  ];
  const lines = output.replace(/\n$/, "").split("\n");
  const last = lines.at(-1) ?? "";
  if (last.startsWith("Full report: "))
    return `${[...lines.slice(0, -1), ...block, last].join("\n")}\n`;
  return `${[...lines, ...block].join("\n")}\n`;
}

/** Printed with or without findings: a clean exit is no match without it. */
function withDesignCoverage(
  output: string,
  coverage: CheckSummary["coverage"],
): string {
  if (coverage?.designCoverage === undefined) return output;
  const line = `design: ${designCoverageLine(coverage.designCoverage)}`;
  const lines = output.replace(/\n$/, "").split("\n");
  const last = lines.at(-1) ?? "";
  if (last.startsWith("Full report: "))
    return `${[...lines.slice(0, -1), line, last].join("\n")}\n`;
  return `${[...lines, line].join("\n")}\n`;
}

/** Which decided briefs were checked; placed like the state coverage line. */
function withBriefCoverage(
  output: string,
  coverage: CheckSummary["coverage"],
): string {
  if (coverage?.briefCoverage === undefined) return output;
  const block = briefCoverageLines(coverage.briefCoverage);
  const lines = output.replace(/\n$/, "").split("\n");
  const last = lines.at(-1) ?? "";
  if (last.startsWith("Full report: "))
    return `${[...lines.slice(0, -1), ...block, last].join("\n")}\n`;
  return `${[...lines, ...block].join("\n")}\n`;
}

/**
 * One group for every repeated off-scale value held as a question, before
 * the trailing `Full report:` line. Its occurrences are not findings, so
 * they never enter the top issues.
 */
function withDesignSystemQuestions(
  output: string,
  questions: CheckDesignSystemQuestion[] | undefined,
): string {
  if (questions === undefined || questions.length === 0) return output;
  const block = [
    `Design system questions (${questions.length}):`,
    ...questions.map(
      (question) =>
        `  ${question.id} — ${question.question} (${question.count} occurrences). Answer: idiom ruling --decision ${question.id} --add-step [--token ${question.suggestedToken}] | --drift`,
    ),
    "",
  ];
  const lines = output.replace(/\n$/, "").split("\n");
  const last = lines.at(-1) ?? "";
  if (last.startsWith("Full report: "))
    return `${[...lines.slice(0, -1), ...block, last].join("\n")}\n`;
  return `${[...lines, "", ...block].join("\n").trimEnd()}\n`;
}

/**
 * Insert the advisory block before the trailing `Full report:` line, or after
 * a clean result, so the parsed output forms keep their places.
 */
function withAdvisory(
  output: string,
  advisory: CheckAdvisory | undefined,
): string {
  if (advisory === undefined) return output;
  const count = advisory.patterns.reduce(
    (total, pattern) => total + pattern.findings.length,
    0,
  );
  const block = [
    `Advisory design review (does not affect the exit code): ${count} finding(s) across ${advisory.patterns.length} pattern(s).`,
    ...(advisory.outcome.kind === "degraded"
      ? [`Incomplete: ${advisory.outcome.reason}`]
      : []),
    "",
  ];
  let index = 1;
  for (const pattern of advisory.patterns) {
    if (pattern.status !== "ok")
      block.push(
        `${pattern.id}: ${pattern.status}${pattern.reason === undefined ? "" : ` (${pattern.reason})`}`,
        "",
      );
    for (const finding of pattern.findings) {
      block.push(
        `A${index}. [advisory · ${finding.aspect}] ${pattern.id} — ${finding.section} (${finding.severity}, ${finding.where})`,
        `   Basis: ${basisDescription(finding)}`,
        `   Problem: ${finding.problem}`,
        ...finding.fix.map((line) => `   Done when: ${line}`),
        ...(finding.evidence === undefined
          ? []
          : [`   Evidence: ${finding.evidence}`]),
        "",
      );
      index += 1;
    }
  }
  const lines = output.replace(/\n$/, "").split("\n");
  const last = lines.at(-1) ?? "";
  if (last.startsWith("Full report: "))
    return `${[...lines.slice(0, -1), ...block, last].join("\n")}\n`;
  return `${[...lines, "", ...block].join("\n").trimEnd()}\n`;
}

/**
 * Acknowledged findings and lapsed acknowledgements, placed like the state
 * coverage line so the parsed output forms keep their places. Absent when
 * there are neither.
 */
function withAcknowledgements(output: string, summary: CheckSummary): string {
  // A recorded-baseline comparison renders its own.
  if (summary.baseline !== undefined) return output;
  const block = acknowledgementLines(
    summary.acknowledgedFindings ?? [],
    summary.acknowledgementLapses ?? [],
  );
  if (block.length === 0) return output;
  const lines = output.replace(/\n$/, "").split("\n");
  const last = lines.at(-1) ?? "";
  if (last.startsWith("Full report: "))
    return `${[...lines.slice(0, -1), ...block, last].join("\n")}\n`;
  return `${[...lines, ...block].join("\n")}\n`;
}

function renderCheckFindings(summary: CheckSummary): string {
  const buildNote =
    summary.build === undefined
      ? ""
      : `Production build: ${summary.build.id}\n`;
  if (summary.baseline !== undefined) {
    const comparison = {
      ...summary,
      baseline: summary.baseline,
      fixed: summary.fixed ?? [],
      preExisting: summary.preExisting ?? 0,
      preExistingFindings: summary.preExistingFindings ?? [],
      acknowledgedFindings: summary.acknowledgedFindings ?? [],
      acknowledgementLapses: summary.acknowledgementLapses ?? [],
    };
    const header =
      summary.findings.length === 0
        ? `idiom check ${summary.flow}: clean — no new deterministic findings (${comparison.fixed.length} fixed, ${comparison.preExisting} pre-existing).`
        : `idiom check ${summary.flow}: ${summary.findings.length} new finding(s).`;
    return `${buildNote}${header}\n${renderBaselineComparison(comparison)}\nFull report: ${summary.reportPath}\n`;
  }
  const baselineNote =
    summary.preExisting === undefined
      ? ""
      : ` (${summary.preExisting} pre-existing finding(s) in the baseline not shown)`;
  if (summary.findings.length === 0)
    return `${buildNote}idiom check ${summary.flow}: clean — no ${summary.preExisting === undefined ? "open" : "new"} deterministic findings${baselineNote}.\n`;
  const lines = [
    `${buildNote}idiom check ${summary.flow}: ${summary.findings.length} ${summary.preExisting === undefined ? "open" : "new"} finding(s), ${summary.blocking} blocking (blocker/major)${baselineNote}. Fix in this order:`,
    "",
  ];
  for (const [index, finding] of summary.findings.entries()) {
    lines.push(
      `${index + 1}. [${finding.severity}] ${finding.category} — ${finding.where}${finding.selector === undefined ? "" : ` — ${finding.selector}`}${finding.stress === undefined ? "" : ` ${stressFindingTag(finding.stress)}`}`,
      `   Basis: ${basisDescription(finding)}`,
      `   Problem: ${finding.problem}`,
      ...finding.fix.map((line) => `   Done when: ${line}`),
      ...(finding.screenshot === undefined
        ? []
        : [`   Evidence: ${finding.screenshot}`]),
      ...(finding.deferred === true
        ? []
        : [
            `   Decide: idiom decide --finding ${finding.id} --accept|--reject --reason "…"`,
          ]),
      "",
    );
  }
  lines.push(`Full report: ${summary.reportPath}`);
  return `${lines.join("\n")}\n`;
}

function renderCheckGroups(
  summary: CheckSummary,
  groups: CheckGroup[],
): string {
  const buildNote =
    summary.build === undefined
      ? ""
      : `Production build: ${summary.build.id}\n`;
  const baselineNote =
    summary.preExisting === undefined
      ? ""
      : ` (${summary.preExisting} pre-existing finding(s) in the baseline not shown)`;
  if (groups.length === 0)
    return `${buildNote}idiom check ${summary.flow}: clean — no ${summary.preExisting === undefined ? "open" : "new"} deterministic findings${baselineNote}.\n`;
  const lines = [
    `${buildNote}idiom check ${summary.flow}: ${summary.findings.length} ${summary.preExisting === undefined ? "open" : "new"} finding(s) in ${groups.length} group(s), ${summary.blocking} blocking (blocker/major)${baselineNote}. Fix in this order:`,
    "",
  ];
  for (const [index, group] of groups.entries()) {
    lines.push(
      ...renderGroupItem(group, index, [], groupStress(summary, group)),
    );
  }
  lines.push(`Full report: ${summary.reportPath}`);
  return `${lines.join("\n")}\n`;
}

/** A group's stress suffix: the profiles its members' captures ran under. */
function groupStress(summary: CheckSummary, group: CheckGroup): string {
  const ids = new Set(group.members.map((member) => member.id));
  const tags = new Set(
    summary.findings.flatMap((finding) =>
      ids.has(finding.id) && finding.stress !== undefined
        ? [stressFindingTag(finding.stress)]
        : [],
    ),
  );
  return tags.size === 0 ? "" : ` ${[...tags].join(" ")}`;
}

function renderGroupItem(
  group: CheckGroup,
  index: number,
  extra: string[] = [],
  stress = "",
): string[] {
  const repeated = isRepeated(group);
  const decidable = group.members.filter((member) => member.deferred !== true);
  return [
    `${index + 1}. [${group.severity}] ${group.category} — ${group.where}${group.selector === undefined ? "" : ` — ${group.selector}`}${stress}`,
    ...extra,
    `   Basis: ${basisDescription(group)}`,
    `   Problem: ${group.problem}`,
    ...group.fix.map((line) => `   Done when: ${line}`),
    ...(repeated
      ? [
          `   Seen: ${describeSpread(group)}`,
          `   Members: ${group.members.map((member) => member.id).join(", ")}`,
        ]
      : []),
    ...(group.screenshot === undefined
      ? []
      : [`   Evidence: ${group.screenshot}`]),
    ...(group.deferred === true
      ? []
      : group.members.length > 1
        ? [
            `   Decide: idiom decide --group ${group.id} --accept|--reject --reason "…"`,
          ]
        : [
            `   Decide: idiom decide --finding ${decidable[0]?.id} --accept|--reject --reason "…"`,
          ]),
    "",
  ];
}

function renderCheckIssues(
  summary: CheckSummary,
  groups: CheckGroup[],
  issues: CheckIssue[],
  options: { top?: number | undefined; all?: boolean | undefined },
): string {
  if (groups.length === 0) return renderCheckGroups(summary, groups);
  const top = Math.min(options.top ?? 5, issues.length);
  const byId = new Map(groups.map((group) => [group.id, group]));
  const buildNote =
    summary.build === undefined
      ? ""
      : `Production build: ${summary.build.id}\n`;
  const lines = [
    `${buildNote}idiom check ${summary.flow}: ${summary.findings.length} open finding(s) in ${groups.length} group(s) and ${issues.length} issue(s), ${summary.blocking} blocking (blocker/major).`,
    "",
    `Top issues (${top} of ${issues.length}), fix these first:`,
    "",
  ];
  const renderRootCause = (
    issue: CheckIssue,
    cause: NonNullable<CheckIssue["rootCause"]>,
    index: number,
  ) => {
    lines.push(
      `${index + 1}. [${issue.severity}] root cause — ${cause.cause}`,
      `   Confidence: ${cause.confidence} (${cause.kind} ${cause.key.replaceAll("\0", " ")})`,
      `   Evidence: ${cause.evidence.join("; ")}`,
      ...(cause.fix === undefined ? [] : [`   Suggested fix: ${cause.fix}`]),
      `   Symptoms (${cause.counts.symptoms}; ${cause.counts.findings} findings):`,
      ...cause.symptoms.map(
        (symptom) =>
          `   - ${symptom.category} ${symptom.rule ?? "unspecified"} — ${symptom.selector ?? "document"} — ${basisDescription(byId.get(symptom.group) ?? {})} — ${symptom.measurement} (${symptom.group})`,
      ),
      "   Done when: every symptom above clears on recheck.",
      `   Decide symptoms individually: idiom decide --group|--finding … (idiom check ${summary.flow} --all lists each)`,
      "",
    );
    if (options.all === true)
      for (const symptom of cause.symptoms) {
        const group = byId.get(symptom.group) as CheckGroup;
        const item = renderGroupItem(
          group,
          index,
          [],
          groupStress(summary, group),
        );
        item.splice(1, 0, `   Rule: ${group.rule ?? "unspecified"}`);
        item[0] = `   Symptom: [${group.severity}] ${group.category} — ${group.selector ?? group.where} (${group.id})`;
        lines.push(...item);
      }
  };
  const renderIssue = (issue: CheckIssue, index: number) => {
    if (issue.rootCause !== undefined)
      return renderRootCause(issue, issue.rootCause, index);
    const example = byId.get(issue.id) as CheckGroup;
    const item = renderGroupItem(
      { ...example, severity: issue.severity },
      index,
      issue.elements > 1
        ? [
            `   ${issue.category} family: ${issue.elements} occurrences (${issue.findings} findings in ${issue.places} places); example below.`,
          ]
        : [],
      groupStress(summary, example),
    );
    item.splice(1, 0, `   Rules: ${issue.rules.join(", ") || "unspecified"}`);
    if (issue.rules.length > 1)
      item.splice(2, 0, `   Example rule: ${example.rule ?? "unspecified"}`);
    if (issue.elements > 1 && options.all !== true)
      item.splice(
        -1,
        0,
        `   Other groups: idiom check ${summary.flow} --all lists them.`,
      );
    lines.push(...item);
    // --all exposes each original occurrence and its own decision target.
    if (options.all === true)
      for (const id of issue.groups.slice(1)) {
        const group = byId.get(id) as CheckGroup;
        const sibling = renderGroupItem(
          group,
          index,
          [],
          groupStress(summary, group),
        );
        sibling.splice(1, 0, `   Rule: ${group.rule ?? "unspecified"}`);
        sibling[0] = `   Occurrence: [${group.severity}] ${group.category} — ${group.selector ?? group.where} (${group.id})`;
        lines.push(...sibling);
      }
  };
  issues.slice(0, top).forEach(renderIssue);
  const rest = issues.slice(top);
  if (rest.length > 0) {
    lines.push(`Also found (${rest.length} more issue(s)):`);
    for (const count of categoryCounts(rest, byId))
      lines.push(
        `  ${count.category}: ${count.issues} issue(s), ${count.findings} finding(s)`,
      );
    if (options.all === true) {
      lines.push("");
      rest.forEach((issue, index) => {
        renderIssue(issue, top + index);
      });
    } else lines.push(`List everything: idiom check ${summary.flow} --all`, "");
  }
  lines.push(`Full report: ${summary.reportPath}`);
  return `${lines.join("\n")}\n`;
}

export function renderCheckSummary(
  ...args: Parameters<typeof renderCheckSummaryBody>
): string {
  const [summary] = args;
  const text = renderCheckSummaryBody(...args);
  const decidable =
    [...summary.findings, ...(summary.preExistingFindings ?? [])].some(
      (finding) =>
        !finding.deferred && !finding.occurrenceOnly && !finding.acknowledged,
    ) ||
    (summary.groups ?? []).some((group) =>
      group.members.some((member) => !member.deferred),
    );
  return `${text}${interactionContractLines(summary.interactionContract).join("\n")}${summary.interactionContract ? "\n" : ""}${decidable ? `${reviewHint(basename(summary.runDirectory))}\n` : ""}`;
}
