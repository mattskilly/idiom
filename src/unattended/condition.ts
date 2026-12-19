import { createHash } from "node:crypto";
import type { ExpectationMismatch } from "../capture/types.js";
import {
  PROBE_DEPENDENT_RULES,
  type ProbeReach,
  type ProbeRetry,
  probeNotJudgedFix,
  probeNotJudgedLine,
  probeReachLine,
  probeReachLow,
  probeReachZero,
  probeRetryLine,
} from "../coverage/probe.js";
import { IdiomError, RunFailure } from "../errors.js";
import {
  coverageGapDetail,
  coverageGapFix,
} from "../gate/coverage-gap-text.js";
import type { GateCoverageSuggestion } from "../gate/types.js";
import { type Loosened, loosenedLine } from "../integrity/config.js";
import {
  type InteractionContract,
  type InteractionEntry,
  interactionKey,
} from "../interaction-contract/schema.js";

/**
 * Unattended runs (nightly, the gate, the verify step and, later, watch)
 * never fail quietly. A setup break that stops a trustworthy review becomes a
 * typed condition: one actionable line, one exit 2, one triage ticket per
 * distinct cause, and an entry `idiom doctor` lists until a run clears it.
 */
export type UnattendedMode = "nightly" | "gate" | "verify" | "watch";

export type ConditionCause =
  | "app-start"
  | "baseline"
  | "expectation"
  | "coverage"
  | "probe"
  | "config"
  | "vendored"
  | "contract";

/** A gate verdict a condition explains: recorded and ticketed, exit 3 not 2. */
export type ConditionVerdict = "unjudged" | "not-covered";

export type Condition = {
  /** The cause's identity across runs: `app-start`, `baseline:<flow>`, `expectation:<flow>/<state>`. */
  key: string;
  cause: ConditionCause;
  mode: UnattendedMode;
  /** The flows affected; one for baseline and expectation conditions. */
  flows: string[];
  state?: string | undefined;
  /** The original cause id, such as `server-timeout` or `baseline-stale`. */
  subcause: string;
  /** What happened, on one line. */
  what: string;
  /** How to fix it, on one line. */
  fix: string;
  /** Extra lines for the ticket body: coordinates, mismatches, detail. */
  detail?: string[] | undefined;
  /** Expectation conditions: the `viewport/scheme` coordinates that broke. */
  coordinates?: string[] | undefined;
  /** Set when the condition is a gate verdict rather than a setup break. */
  verdict?: ConditionVerdict | undefined;
  /**
   * Recorded for `idiom doctor` and nightly output only: never changes the
   * exit code and is never filed as a ticket.
   */
  advisory?: true | undefined;
};

/**
 * A scope a run fully exercised without observing its condition. With
 * coordinates, it clears an expectation only when every coordinate that
 * broke was captured cleanly.
 */
export type ClearedScope = {
  key: string;
  coordinates?: string[] | undefined;
  /** Clears every open entry whose key starts with `key` (config:, vendored:). */
  prefix?: true | undefined;
};

/** The scope a run fully exercised: the condition key it may clear. */
export function appStartKey(): string {
  return "app-start";
}
export function baselineKey(flow: string): string {
  return `baseline:${flow}`;
}
export function expectationKey(flow: string, state: string): string {
  return `expectation:${flow}/${state}`;
}
export function coverageKey(): string {
  return "coverage";
}
export function probeKey(flow: string): string {
  return `probe:${flow}`;
}

/** The conditions that fail a run: neither gate verdicts nor advisory. */
export function breakingConditions<
  T extends { verdict?: unknown; advisory?: boolean | undefined },
>(conditions: readonly T[]): T[] {
  return conditions.filter(
    (condition) =>
      condition.verdict === undefined && condition.advisory !== true,
  );
}

/**
 * The probe reached none of a flow's candidates: probe-dependent rules were
 * not judged, an unjudged verdict. Reached some but under 25%: an advisory
 * condition; a busy host is the usual cause, so it never fails the run.
 */
export function fromProbeCoverage(options: {
  mode: UnattendedMode;
  flow: string;
  reach: ProbeReach | undefined;
  /** The probe's idle-host wait and retry, when the run made one. */
  retry?: ProbeRetry | undefined;
  /** `checks.probe.idleWaitMs` is 0: the probe did not wait and retry. */
  waitDisabled?: boolean | undefined;
}): Condition | undefined {
  const { reach } = options;
  // Zero reach judged nothing: a verdict (exit 3), never advisory.
  if (probeReachZero(reach))
    return {
      key: probeKey(options.flow),
      cause: "probe",
      mode: options.mode,
      flows: [options.flow],
      subcause: "probe-not-judged",
      verdict: "unjudged",
      what: `${probeNotJudgedLine(reach.candidates)}; probe-dependent rules not judged: ${PROBE_DEPENDENT_RULES.join(", ")}`,
      fix: probeNotJudgedFix(options.retry, {
        waitDisabled: options.waitDisabled,
      }),
      ...(options.retry === undefined
        ? {}
        : { detail: [probeRetryLine(options.retry)] }),
    };
  if (reach === undefined || !probeReachLow(reach)) return undefined;
  return {
    key: probeKey(options.flow),
    cause: "probe",
    mode: options.mode,
    flows: [options.flow],
    subcause: "probe-coverage-low",
    advisory: true,
    what: probeReachLine(reach).line.replace(/^warning: /, ""),
    fix: "re-run on an idle host, or raise checks.probe.flowBudgetMs (or --probe-budget <ms>)",
  };
}

/** A flow whose probe reached 25% or more clears its probe condition. */
export function probeCleared(options: {
  flow: string;
  reach: ProbeReach | undefined;
}): ClearedScope[] {
  if (options.reach === undefined || probeReachLow(options.reach)) return [];
  return [{ key: probeKey(options.flow) }];
}

export function configKey(loosened: Loosened): string {
  return `config:${loosened.file}#${loosened.path}`;
}
export function vendoredKey(path: string): string {
  return `vendored:${path}`;
}

/** What clears a loosened config: chosen by whether the run is inside a build. */
export function loosenedFix(presumeAgent: boolean): string {
  return presumeAgent
    ? "revert it; if the ticket needs it, a person lands the config change on the default branch first so it is in the base"
    : 'revert it, or have a person commit it or run idiom decide --ratify --reason "<why>"';
}

/**
 * A check setting this change loosened: the gate does not judge the rules
 * it governs until a person ratifies it, or it is reverted.
 */
export function fromConfigLoosened(options: {
  mode: UnattendedMode;
  loosened: readonly Loosened[];
  presumeAgent: boolean;
}): Condition[] {
  return options.loosened.map((loosened) => ({
    key: configKey(loosened),
    cause: "config" as const,
    mode: options.mode,
    flows: [],
    subcause: "config-loosened",
    verdict: "unjudged" as const,
    what: `${loosenedLine(loosened)}; gate verdict unjudged for ${loosened.rules.join(", ")}`,
    fix: loosenedFix(options.presumeAgent),
  }));
}

/** A vendored Idiom file that differs from the installed copy: advisory. */
export function fromVendoredEdit(options: {
  mode: UnattendedMode;
  path: string;
  detail: string;
}): Condition {
  return {
    key: vendoredKey(options.path),
    cause: "vendored",
    mode: options.mode,
    flows: [],
    subcause: "vendored-edited",
    advisory: true,
    what: `${options.path} differs from the installed Idiom copy (${options.detail})`,
    fix: "restore it with idiom upgrade, or have a person commit the edit",
  };
}

/** A run that compared config and vendored files clears what it no longer sees. */
export function integrityCleared(): ClearedScope[] {
  return [
    { key: "config:", prefix: true },
    { key: "vendored:", prefix: true },
  ];
}

/** Collapse a multi-line message onto one line. */
export function oneLine(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, " ").trim();
}

function subject(condition: Condition): string {
  if (condition.cause === "expectation")
    return `${condition.flows[0] ?? "?"}/${condition.state ?? "?"}`;
  return condition.flows.join(", ") || "project";
}

/** `idiom <mode>: <cause>: <subject>: <what happened> — fix: <how>`, always one line. */
export function conditionLine(condition: Condition): string {
  return oneLine(
    `idiom ${condition.mode}: ${condition.cause}: ${subject(condition)}: ${condition.what} — fix: ${condition.fix}`,
  );
}

/** The ticket title: `Idiom cannot <run|compare|review> <subject>: <short what>`. */
export function conditionTitle(condition: Condition): string {
  const verb =
    condition.cause === "app-start"
      ? "run"
      : condition.cause === "baseline"
        ? "compare"
        : condition.cause === "probe"
          ? "probe"
          : condition.cause === "config"
            ? "judge"
            : condition.cause === "vendored"
              ? "trust"
              : "review";
  const what = oneLine(condition.what);
  return `Idiom cannot ${verb} ${subject(condition)}: ${what.length > 80 ? `${what.slice(0, 77)}…` : what}`;
}

const SERVER_CAUSES = new Set([
  "server-exited",
  "server-timeout",
  "server-spawn",
  "port-pinned",
  "port-in-use",
]);

/**
 * A run failure that is one of the unattended causes, else undefined: other
 * refusals (browser launch, dirty tree, invalid config) keep their own path.
 */
export function fromRunFailure(
  error: unknown,
  options: { mode: UnattendedMode; flow: string },
): Condition | undefined {
  if (!(error instanceof RunFailure)) return undefined;
  if (error.stage === "server" || SERVER_CAUSES.has(error.cause))
    return {
      key: appStartKey(),
      cause: "app-start",
      mode: options.mode,
      flows: [options.flow],
      subcause: error.cause,
      what: oneLine(error.headline),
      fix: /\bidiom doctor\b/.test(error.hint)
        ? oneLine(error.hint).replaceAll("<flow>", options.flow)
        : `${oneLine(error.hint)}; diagnose with idiom doctor ${options.flow}`,
      ...(error.detail === undefined || error.detail === ""
        ? {}
        : { detail: error.detail.split(/\r?\n/).slice(0, 20) }),
    };
  if (error.cause === "baseline-missing")
    return baselineMissing({
      mode: options.mode,
      flow: options.flow,
      what: error.headline,
      fix: rebaseFix(error),
    });
  return undefined;
}

/** A baseline-missing failure's `idiom baseline rebase` fix, when it has one. */
export function rebaseFix(error: RunFailure): string | undefined {
  return error.cause === "baseline-missing" &&
    error.hint.startsWith("idiom baseline rebase ")
    ? error.hint
    : undefined;
}

export function baselineMissing(options: {
  mode: UnattendedMode;
  flow: string;
  what: string;
  /** Overrides the record fix (a re-anchor when the content is in history). */
  fix?: string | undefined;
}): Condition {
  return {
    key: baselineKey(options.flow),
    cause: "baseline",
    mode: options.mode,
    flows: [options.flow],
    subcause: "baseline-missing",
    what: oneLine(options.what),
    fix:
      options.fix ??
      `idiom baseline record ${options.flow} on a clean main and commit .idiom/baselines`,
  };
}

/** Several flows that could not start the app are one condition. */
export function mergeAppStart(conditions: readonly Condition[]): Condition[] {
  const merged: Condition[] = [];
  for (const condition of conditions) {
    const existing = merged.find((entry) => entry.key === condition.key);
    if (existing === undefined) {
      merged.push({ ...condition, flows: [...condition.flows] });
      continue;
    }
    for (const flow of condition.flows)
      if (!existing.flows.includes(flow)) existing.flows.push(flow);
    if (existing.cause === "expectation" && condition.detail)
      existing.detail = [
        ...new Set([...(existing.detail ?? []), ...condition.detail]),
      ];
  }
  return merged;
}

/** The baseline facts a recorded comparison reports. */
export type BaselineFacts = {
  stale?: { reason: string } | undefined;
  /** True when the baseline holds none of the tuples this run checked. */
  coversNone?: boolean | undefined;
};

/** A baseline that expired (checks config changed) or covers nothing checked. */
export function fromBaseline(options: {
  mode: UnattendedMode;
  flow: string;
  baseline: BaselineFacts | undefined;
}): Condition | undefined {
  const { baseline, flow } = options;
  if (baseline === undefined) return undefined;
  if (baseline.stale !== undefined)
    return {
      key: baselineKey(flow),
      cause: "baseline",
      mode: options.mode,
      flows: [flow],
      subcause: "baseline-stale",
      what: `baseline is stale: ${oneLine(baseline.stale.reason)}`,
      fix: `idiom baseline advance ${flow} (or baseline record) on main and commit it`,
    };
  if (baseline.coversNone === true)
    return {
      key: baselineKey(flow),
      cause: "baseline",
      mode: options.mode,
      flows: [flow],
      subcause: "baseline-uncovered",
      what: "the recorded baseline covers none of the checked states",
      fix: `idiom baseline record ${flow} on a clean main and commit .idiom/baselines`,
    };
  return undefined;
}

/** The gate found no comparison at all: no baseline and no base capture. */
export function fromGateComparison(options: {
  flow: string;
  comparison:
    | { mode: string; base: string; stale?: boolean | undefined }
    | undefined;
  /** The gate did not judge this flow: say so, and point at advance. */
  verdict?: "unjudged" | undefined;
}): Condition | undefined {
  if (options.comparison?.mode !== "none") return undefined;
  const base = options.comparison.base.slice(0, 12);
  const condition = baselineMissing({
    mode: "gate",
    flow: options.flow,
    what: options.comparison.stale
      ? `the baseline reachable from base ${base} is stale (checks configuration changed) and there is no base capture`
      : `no baseline reachable from base ${base} and no base capture`,
  });
  return options.verdict === undefined
    ? condition
    : markUnjudged(condition, options.flow);
}

/** A baseline condition for a flow the gate did not judge. */
export function markUnjudged(condition: Condition, flow: string): Condition {
  return {
    ...condition,
    verdict: "unjudged",
    what: `${condition.what}; gate verdict unjudged (open findings not gated)`,
    fix: `idiom baseline advance ${flow}, or wire the autobuild-baseline finalize step so baselines stay current`,
  };
}

/** The gate's changed surface renders in no captured state. */
export function fromCoverageGap(options: {
  mode: UnattendedMode;
  flows: string[];
  files: string[];
  tokens: string[];
  suggestions?: GateCoverageSuggestion[] | undefined;
}): Condition {
  const tokens = `${options.tokens.slice(0, 6).join(" ")}${options.tokens.length > 6 ? " …" : ""}`;
  return {
    key: coverageKey(),
    cause: "coverage",
    mode: options.mode,
    flows: [...options.flows],
    subcause: "surface-not-covered",
    verdict: "not-covered",
    what: `no captured state renders the changed surface of ${options.files.join(", ")}${tokens ? ` (${tokens})` : ""}; gate verdict not covered`,
    fix: coverageGapFix(options),
    detail: [
      ...options.files.map((file) => `file: ${file}`),
      ...coverageGapDetail(options),
    ],
  };
}

/** A captured coordinate whose declared expectation no longer matches. */
export type BrokenCoverage = {
  state: string;
  viewport: string;
  colorScheme: string;
  mismatches: ExpectationMismatch[];
};

function mismatchText(mismatch: ExpectationMismatch): string {
  return `${mismatch.kind} ${JSON.stringify(mismatch.expected)}${mismatch.actual === undefined ? "" : ` (saw ${JSON.stringify(mismatch.actual)})`}`;
}

/** One condition per state whose expectation stopped matching. */
export function fromBrokenCoverage(options: {
  mode: UnattendedMode;
  flow: string;
  broken: readonly BrokenCoverage[] | undefined;
  /** The flow manifest, relative to the project. */
  flowFile?: string | undefined;
}): Condition[] {
  const byState = new Map<string, BrokenCoverage[]>();
  for (const entry of options.broken ?? [])
    byState.set(entry.state, [...(byState.get(entry.state) ?? []), entry]);
  const file = options.flowFile ?? `.idiom/flows/${options.flow}.json`;
  return [...byState].map(([state, entries]) => {
    const expectations = [
      ...new Set(
        entries.flatMap((entry) => entry.mismatches.map(mismatchText)),
      ),
    ];
    const coordinates = entries.map(
      (entry) => `${entry.viewport}/${entry.colorScheme}`,
    );
    return {
      key: expectationKey(options.flow, state),
      cause: "expectation",
      mode: options.mode,
      flows: [options.flow],
      state,
      subcause: [
        ...new Set(
          entries.flatMap((entry) => entry.mismatches.map((m) => m.kind)),
        ),
      ].join(","),
      coordinates,
      what: `expect no longer matches at ${coordinates.join(", ")}: ${expectations.join("; ")}`,
      fix: `fix the app, or update the state's steps/expect in ${file}; confirm with idiom capture ${options.flow} --states ${state}`,
      detail: [
        ...coordinates.map((coordinate) => `coordinate: ${coordinate}`),
        ...expectations.map((text) => `expected: ${text}`),
      ],
    };
  });
}

/** The structural slice of a check summary that says what a run exercised. */
export type ExercisedSummary = {
  coverage?:
    | {
        states: string[];
        failedTuples?: CoverageCoordinate[] | undefined;
        unresolvedTuples?: CoverageCoordinate[] | undefined;
      }
    | undefined;
  scope?: { selected: CoverageCoordinate[] } | undefined;
  baseline?: BaselineFacts | undefined;
  brokenCoverage?: BrokenCoverage[] | undefined;
};
type CoverageCoordinate = {
  state: string;
  viewport: string;
  colorScheme?: string | undefined;
};

/**
 * What one checked flow clears: its baseline when it compared against a
 * usable one, and each state captured cleanly at the coordinates it ran.
 */
export function clearedScopes(options: {
  flow: string;
  summary: ExercisedSummary;
  legacyColorScheme: string;
  /** Whether the baseline counts for this mode (the gate's base capture does). */
  baselineUsable: boolean;
}): ClearedScope[] {
  const { summary, flow } = options;
  const cleared: ClearedScope[] = [];
  if (options.baselineUsable) cleared.push({ key: baselineKey(flow) });
  const coverage = summary.coverage;
  if (coverage === undefined) return cleared;
  const bad = new Set(
    [
      ...(coverage.failedTuples ?? []),
      ...(coverage.unresolvedTuples ?? []),
      ...(summary.brokenCoverage ?? []),
    ].map((tuple) => tuple.state),
  );
  for (const state of coverage.states) {
    if (bad.has(state)) continue;
    const coordinates = (summary.scope?.selected ?? [])
      .filter((tuple) => tuple.state === state)
      .map(
        (tuple) =>
          `${tuple.viewport}/${tuple.colorScheme ?? options.legacyColorScheme}`,
      );
    cleared.push({ key: expectationKey(flow, state), coordinates });
  }
  return cleared;
}

/** A command that stopped on unattended conditions; the CLI reports them. */
export class ConditionsRaised extends IdiomError {
  readonly conditions: Condition[];
  readonly cleared: ClearedScope[];

  constructor(conditions: Condition[], cleared: ClearedScope[] = []) {
    super(conditions.map(conditionLine).join("\n"));
    this.name = "ConditionsRaised";
    this.conditions = conditions;
    this.cleared = cleared;
  }
}

export function contractRemovalKey(
  flow: string,
  state: string,
  entry: Pick<InteractionEntry, "role" | "name">,
): string {
  return `contract:${flow}/${state}:${createHash("sha256").update(interactionKey(entry)).digest("hex")}`;
}
/** The one fix for a contract the run could not judge, whatever the state. */
export const CONTRACT_UNAVAILABLE_FIX =
  "recapture the selected base or run idiom baseline advance; for verify provide --against <capture>";

export function contractUnavailableKey(flow: string, state: string): string {
  return `contract:${flow}/${state}:unavailable`;
}

/** Stable identities aggregate every affected coordinate, independently of findings. */
export function fromInteractionContract(
  contract: InteractionContract,
  mode: UnattendedMode,
): { conditions: Condition[]; cleared: ClearedScope[] } {
  const conditions = new Map<string, Condition>();
  const cleared = new Map<string, ClearedScope>();
  const clear = (key: string, coordinate: string) => {
    const scope = cleared.get(key) ?? { key, coordinates: [] };
    scope.coordinates?.push(coordinate);
    cleared.set(key, scope);
  };
  const add = (condition: Condition) => {
    const previous = conditions.get(condition.key);
    if (previous)
      previous.coordinates = [
        ...new Set([
          ...(previous.coordinates ?? []),
          ...(condition.coordinates ?? []),
        ]),
      ];
    else conditions.set(condition.key, condition);
  };
  for (const comparison of contract.comparisons) {
    const coordinate = `${comparison.viewport}/${comparison.colorScheme}`;
    const unavailableKey = contractUnavailableKey(
      comparison.flow,
      comparison.state,
    );
    const common = {
      mode,
      flows: [comparison.flow],
      state: comparison.state,
      coordinates: [coordinate],
      cause: "contract" as const,
      verdict: "unjudged" as const,
    };
    if (comparison.status !== "ran") {
      add({
        ...common,
        key: unavailableKey,
        subcause: "contract-unavailable",
        what: `contract: unjudged ${comparison.flow}/${comparison.state}: ${comparison.reason}`,
        fix: CONTRACT_UNAVAILABLE_FIX,
      });
      continue;
    }
    clear(unavailableKey, coordinate);
    for (const entry of comparison.preserved)
      clear(
        contractRemovalKey(comparison.flow, comparison.state, entry),
        coordinate,
      );
    for (const removal of comparison.removed) {
      const key = contractRemovalKey(
        comparison.flow,
        comparison.state,
        removal.entry,
      );
      if (removal.authorized) {
        clear(key, coordinate);
        continue;
      }
      add({
        ...common,
        key,
        subcause: "contract-removed",
        what: `contract: removed ${removal.entry.role} ${JSON.stringify(removal.entry.name)} from ${comparison.flow}/${comparison.state}`,
        fix: `restore it, name it in the spec's acceptance criteria or out of scope, or record idiom decide --contract-removal ${JSON.stringify(`${removal.entry.role} ${removal.entry.name}`)} --reason "<why it can be removed>"`,
      });
    }
    for (const rename of comparison.renamed)
      clear(
        contractRemovalKey(comparison.flow, comparison.state, rename.before),
        coordinate,
      );
  }
  return {
    conditions: [...conditions.values()],
    cleared: [...cleared.values()],
  };
}
