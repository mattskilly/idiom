import {
  beginCheckRecording,
  completeCheckRecording,
} from "../agent/check-state.js";
import { turnEndBlocking } from "../agent/turn-end-blocking.js";
import {
  captureBaseRecord,
  missingScope,
  resolveBaseComparison,
  type SettledComparison,
  settleBaseComparison,
} from "../baseline/base.js";
import { resolveRunBaseline } from "../baseline/compare.js";
import { checksConfigHash } from "../baseline/config-hash.js";
import { rebaseHint } from "../baseline/rebase.js";
import { BASE_BUDGET_SHARE, RunBudget } from "../capture/run-budget.js";
import { resolveCaptureScope } from "../capture/scope.js";
import { collectChanges } from "../changed/git.js";
import {
  type ChangedSelection,
  selectChangedStates,
  stateKey,
} from "../changed/select.js";
import { IdiomError } from "../errors.js";
import { resolveRun } from "../report/stored-run.js";
import { loadRunTuples } from "../review/artifacts.js";
import type { ReviewRunResult } from "../review/run.js";
import { type Flow, isStorybookFlow, isWebFlow } from "../schemas/flow.js";
import {
  productionConfigExample,
  resolveGateConfig,
  resolveTurnEndConfig,
} from "../schemas/project.js";
import { type ValidationResult, validateProject } from "../validation.js";
import {
  type CheckOptions,
  type CheckSummary,
  checkWithReview,
} from "./check.js";

export type ChangedCheckOptions = Omit<CheckOptions, "flow"> & {
  flow?: string | undefined;
  changed: true | string;
  materializeAllDeterministic?: boolean;
  /**
   * The gate's own comparison per flow (decided within its budget); unset,
   * the default mode resolves and, when needed, captures the base itself.
   */
  comparisonFor?: ((flow: string) => SettledComparison) | undefined;
  /**
   * Enforce a wall-clock budget (`idiom check --changed --budget`): once it
   * runs out no new state starts, and the states it never reached are
   * deferred, never passing. `ms` defaults to `checks.gate.budgetMs`. Unset
   * (the gate, MCP, watch), nothing is enforced.
   */
  budget?: { ms?: number | undefined } | undefined;
  /**
   * `false` (the turn-end check): never capture a base; stored records still
   * apply, and a flow with none is unjudged.
   */
  baseCapture?: false | undefined;
  /**
   * A reason a flow cannot run here (the turn-end check skips flows that need
   * their own build). The flow is not checked and the run is never recorded
   * as complete.
   */
  flowEligible?: ((flow: Flow) => string | undefined) | undefined;
};
/** A state the run budget never reached. */
export type NotReachedState = { flow: string; state: string };
export type ChangedBudget = {
  budgetMs: number;
  elapsedMs: number;
  /** True when the budget ran out before every selected state was checked. */
  reached: boolean;
  notReached: NotReachedState[];
};
export type ChangedCheckEntry =
  | { flow: string; status: "not-checked"; reason: string }
  | {
      flow: string;
      status: "checked";
      summary: CheckSummary;
      review: ReviewRunResult;
    };
export type ChangedCheckResult = {
  selection: ChangedSelection;
  checks: ChangedCheckEntry[];
  checkedStates: number;
  /** Present when the run enforced a budget (`--budget`, or the CLI default). */
  budget?: ChangedBudget | undefined;
  /** The divergence line, once: every flow in a project yields the same. */
  findingNameWarning?: string | undefined;
};

/** Shared CLI/MCP controller. No run, baseline or hook success is invented for skipped flows. */
export async function checkChanged(
  options: ChangedCheckOptions,
): Promise<ChangedCheckResult> {
  if (options.from !== undefined || options.latest)
    throw new IdiomError(
      "--changed requires fresh capture; cannot combine with --from or --latest",
    );
  if (
    !options.flow &&
    (options.scope?.states !== undefined ||
      options.baseline !== undefined ||
      options.baselineFile !== undefined)
  )
    throw new IdiomError(
      "name a flow before using --states, --baseline or --baseline-file with --changed",
    );
  const selectors = [
    options.baseline !== undefined,
    options.sinceBaseline === true,
    options.baselineFile !== undefined,
  ].filter(Boolean).length;
  if (selectors > 1 || (options.all && selectors))
    throw new IdiomError(
      "--all, --baseline, --since-baseline and --baseline-file are mutually exclusive",
    );
  const validated = await validateProject(options);
  const budgetClock =
    options.dependencies?.capture?.monotonicNow ?? (() => performance.now());
  const runBudget =
    options.budget === undefined
      ? undefined
      : new RunBudget(
          options.budget.ms ?? resolveGateConfig(validated.project).budgetMs,
          budgetClock,
        );
  const budgetStarted = budgetClock();
  const recording = await beginCheckRecording({
    ...options,
    flow: options.flow ?? "changed",
  });
  const changes = await collectChanges(
    validated.projectDirectory,
    options.changed === true ? undefined : options.changed,
  );
  const selection = await selectChangedStates(
    validated.projectDirectory,
    validated.flows.map((record) => record.flow),
    changes,
    {
      design: validated.project.design,
      nonUi: resolveGateConfig(validated.project).nonUi,
    },
  );
  options.dependencies?.capture?.signal?.throwIfAborted();
  // Validate every candidate scope and every selected baseline before starting any server.
  const scopes = new Map<string, NonNullable<CheckOptions["scope"]>>();
  for (const { flow } of validated.flows) {
    if (
      !options.flow &&
      !selection.selected.some((state) => state.flow === flow.id)
    )
      continue;
    const requested = resolveCaptureScope({
      project: validated.project,
      flow,
      scope: options.scope,
    });
    const allowed = new Set(requested.selected.map((tuple) => tuple.state.id));
    selection.selected = selection.selected.filter(
      (state) => state.flow !== flow.id || allowed.has(state.state),
    );
    const states = selection.selected
      .filter((state) => state.flow === flow.id)
      .map((state) => state.state);
    if (!states.length) continue;
    const scope = { ...options.scope, states: states.join(",") };
    resolveCaptureScope({ project: validated.project, flow, scope });
    scopes.set(flow.id, scope);
    const productionRequested =
      !isStorybookFlow(flow) &&
      (options.prod === true ||
        (isWebFlow(flow) && flow.server === "production"));
    if (productionRequested && !isWebFlow(flow))
      throw new IdiomError(
        "production capture is only available for web flows",
      );
    if (
      productionRequested &&
      validated.project.server.production === undefined
    )
      throw new IdiomError(
        `production capture requires server.production; ${productionConfigExample}`,
      );
    if (
      !options.all &&
      options.baseline === undefined &&
      (options.sinceBaseline || options.baselineFile !== undefined)
    ) {
      const { selected, path, file } = await resolveRunBaseline({
        validated,
        flow,
        baselineFile: options.baselineFile,
        cwd: options.cwd,
      });
      if (!selected) {
        const rebase = await rebaseHint({
          projectDirectory: validated.projectDirectory,
          file,
          onto: "HEAD",
        });
        throw new IdiomError(
          `no recorded baseline for "${flow.id}" reachable from HEAD in ${path}; ${rebase === undefined ? `run idiom baseline record ${flow.id}` : `Fix: ${rebase}`}`,
        );
      }
    } else if (options.baseline !== undefined) {
      await loadRunTuples(
        validated,
        flow,
        (await resolveRun(validated.projectDirectory, options.baseline))
          .runDirectory,
        { lazyEvidence: true },
      );
    }
  }
  const selectedKeys = new Set(selection.selected.map(stateKey));
  selection.skipped = selection.candidates.filter(
    (state) => !selectedKeys.has(stateKey(state)),
  );
  const checks: ChangedCheckEntry[] = [];
  const {
    changed: _changed,
    flow: _flow,
    comparisonFor,
    budget: _budget,
    baseCapture: _baseCapture,
    flowEligible,
    ...checkOptions
  } = options;
  /** States of flows the budget skipped before they started. */
  const skippedByBudget: NotReachedState[] = [];
  // Default mode judges findings against the build's base: present there,
  // a finding is pre-existing, whatever the recorded baseline says.
  const baseMode =
    !options.all &&
    options.baseline === undefined &&
    !options.sinceBaseline &&
    options.baselineFile === undefined;
  let checkedStates = 0;
  const combined = {
    selectedTuples: 0,
    successfulTuples: 0,
    failedTuples: [] as NonNullable<
      NonNullable<CheckSummary["coverage"]>["failedTuples"]
    >,
    unresolvedTuples: [] as NonNullable<
      NonNullable<CheckSummary["coverage"]>["unresolvedTuples"]
    >,
  };
  /** Set once a flow's capture was stopped by a signal: no further flow starts. */
  let signalled = false;
  for (const { flow } of validated.flows) {
    const scope = scopes.get(flow.id);
    if (signalled && scope) {
      checks.push({
        flow: flow.id,
        status: "not-checked",
        reason: "run interrupted before this flow started",
      });
      for (const state of selection.selected)
        if (state.flow === flow.id)
          combined.failedTuples.push({
            state: state.state,
            viewport: "unknown",
            colorScheme: "light",
          });
      continue;
    }
    if (!scope) {
      checks.push({
        flow: flow.id,
        status: "not-checked",
        reason:
          "no affected states after changed-file mapping and explicit scope",
      });
      continue;
    }
    options.dependencies?.capture?.signal?.throwIfAborted();
    const ineligible = flowEligible?.(flow);
    if (ineligible !== undefined) {
      checks.push({ flow: flow.id, status: "not-checked", reason: ineligible });
      // Never acknowledged as checked: the same coverage gap as a budget skip.
      for (const state of selection.selected)
        if (state.flow === flow.id)
          combined.failedTuples.push({
            state: state.state,
            viewport: "unknown",
            colorScheme: "light",
          });
      continue;
    }
    // A spent budget starts no new flow: its states are listed, not passed.
    if (runBudget?.expired()) {
      checks.push({
        flow: flow.id,
        status: "not-checked",
        reason: "budget reached before this flow started",
      });
      for (const state of selection.selected)
        if (state.flow === flow.id)
          skippedByBudget.push({ flow: state.flow, state: state.state });
      continue;
    }
    const settled = !baseMode
      ? undefined
      : comparisonFor !== undefined
        ? comparisonFor(flow.id)
        : await changedBaseComparison(options, validated, flow, scope, {
            base: changes.resolvedBase,
            runBudget,
          });
    const checked = await checkWithReview({
      ...checkOptions,
      flow: flow.id,
      scope,
      ...(runBudget === undefined
        ? {}
        : { runBudget: { budget: runBudget, exemptFirstState: true } }),
      bootstrapBaseline: false,
      recordAgentCheck: false,
      ...(settled?.comparison === undefined
        ? {}
        : { comparison: settled.comparison }),
      ...(settled?.unavailable === undefined
        ? {}
        : { comparisonUnavailable: settled.unavailable }),
    });
    checks.push({ flow: flow.id, status: "checked", ...checked });
    if (checked.summary.interruption?.reason === "signal") signalled = true;
    const coverage = checked.summary.coverage;
    if (coverage) {
      const failed = [
        ...(coverage.failedTuples ?? []),
        ...(coverage.unresolvedTuples ?? []),
      ];
      checkedStates += coverage.states.filter(
        (state) => !failed.some((tuple) => tuple.state === state),
      ).length;
      combined.selectedTuples += coverage.selectedTuples;
      combined.successfulTuples += coverage.successfulTuples;
      combined.failedTuples.push(...(coverage.failedTuples ?? []));
      combined.unresolvedTuples.push(...(coverage.unresolvedTuples ?? []));
    } else
      combined.unresolvedTuples.push({
        state: "unknown",
        viewport: "unknown",
        colorScheme: "light",
      });
  }
  // A flow the budget skipped is a coverage gap: never acknowledged as checked.
  for (const state of skippedByBudget)
    combined.failedTuples.push({
      state: state.state,
      viewport: "unknown",
      colorScheme: "light",
    });
  await completeCheckRecording(
    recording,
    combined,
    options.dependencies?.capture?.signal,
    recording === undefined
      ? undefined
      : {
          open: turnEndBlocking(
            checks.flatMap((entry) =>
              entry.status === "checked" ? [entry] : [],
            ),
            resolveTurnEndConfig(validated.project).failOn,
          ).blocking.length,
        },
  );
  const notReached = [
    ...new Map(
      [
        ...checks.flatMap((entry) =>
          entry.status === "checked"
            ? (entry.summary.budgetTuples ?? []).map((tuple) => ({
                flow: entry.flow,
                state: tuple.state,
              }))
            : [],
        ),
        ...skippedByBudget,
      ].map((state) => [`${state.flow}\0${state.state}`, state]),
    ).values(),
  ];
  const findingNameWarning = checks
    .map((entry) =>
      entry.status === "checked" ? entry.summary.findingNameWarning : undefined,
    )
    .find((warning) => warning !== undefined);
  return {
    selection,
    checks,
    checkedStates,
    ...(runBudget === undefined
      ? {}
      : {
          budget: {
            budgetMs: runBudget.ms,
            elapsedMs: Math.max(0, Math.round(budgetClock() - budgetStarted)),
            reached: notReached.length > 0,
            notReached,
          },
        }),
    ...(findingNameWarning === undefined ? {} : { findingNameWarning }),
  };
}

const RESERVED_FOR_HEAD =
  "base capture skipped: budget reserved for the changed states";
const NO_BASE_CAPTURE =
  "base capture skipped: a turn-end check uses only the running app";

/**
 * The base comparison `check --changed` judges findings against. Without a
 * budget it captures the base whenever needed. With one, the changed states
 * come first: the base capture gets at most `BASE_BUDGET_SHARE` of the
 * budget, and none starts when less than that share is left (stored records
 * still apply).
 */
async function changedBaseComparison(
  options: ChangedCheckOptions,
  validated: ValidationResult,
  flow: Flow,
  scope: NonNullable<CheckOptions["scope"]>,
  { base, runBudget }: { base: string; runBudget?: RunBudget | undefined },
): Promise<SettledComparison> {
  const resolution = await resolveBaseComparison({
    validated,
    flow: flow.id,
    base,
    tuples: resolveCaptureScope({
      project: validated.project,
      flow,
      scope,
    }).selected.map((tuple) => ({
      state: tuple.state.id,
      viewport: tuple.viewport.name,
      scheme: tuple.colorScheme,
    })),
    nonUi: resolveGateConfig(validated.project).nonUi,
  });
  const reserved =
    options.baseCapture === false ||
    (runBudget !== undefined &&
      runBudget.remainingMs() < BASE_BUDGET_SHARE * runBudget.ms);
  const skipped =
    options.baseCapture === false ? NO_BASE_CAPTURE : RESERVED_FOR_HEAD;
  const share = reserved ? undefined : runBudget?.share(BASE_BUDGET_SHARE);
  const settled = await settleBaseComparison({
    resolution,
    flow: flow.id,
    configHash: checksConfigHash(validated.project.checks),
    ...(reserved ? { skipped } : {}),
    // Turn end judges against stored records only, as the gate does: a
    // baseline from another checks configuration leaves the flow unjudged.
    ...(options.baseCapture === false ? { refuseStaleFallback: true } : {}),
    capture: reserved
      ? undefined
      : () =>
          captureBaseRecord({
            base,
            flow: flow.id,
            project: options.project,
            cwd: options.cwd,
            scope: missingScope(resolution.missing),
            prod: options.prod,
            probeBudgetMs: options.probeBudgetMs,
            probeDisabled: options.probeDisabled,
            probeRegions: options.probeRegions,
            ...(share === undefined
              ? {}
              : { runBudget: { budget: share, exemptFirstState: false } }),
            cachePath: resolution.cachePath,
            dependencies: options.dependencies,
          }),
    signal: options.dependencies?.capture?.signal,
  });
  // A stored fallback already notes the skip; an unavailable one says it too.
  return reserved && settled.unavailable !== undefined
    ? {
        ...settled,
        unavailable: `${skipped}; ${settled.unavailable}`,
      }
    : settled;
}

export function renderChangedSelection(
  result: Pick<ChangedCheckResult, "selection" | "checkedStates">,
): string {
  const { selection } = result;
  return [
    `idiom check --changed: checked ${result.checkedStates} of ${selection.candidates.length} states (${selection.selected.length} selected).`,
    `Base: ${selection.git.resolvedBase} (${selection.git.baseReason})`,
    ...(selection.git.fallbackReason ? [selection.git.fallbackReason] : []),
    ...selection.files.map(
      (file) =>
        `${JSON.stringify(file.path)}: ${file.kind} — ${file.reason}${selection.fallbackFiles.includes(file.path) ? " (fallback: all states)" : ""}; routes: ${file.routes.join(", ") || "none"}; states: ${file.states.map((state) => `${state.flow}/${state.state}`).join(", ") || "none"}${!selection.fallbackFiles.includes(file.path) && file.uncertainties?.length ? `; also included: ${file.uncertainties.join("; ")}` : ""}`,
    ),
    ...selection.skipped.map(
      (state) => `${state.flow}/${state.state}: not checked`,
    ),
    ...(selection.selected.length
      ? []
      : ["No affected states selected; no capture or review was run."]),
  ].join("\n");
}
