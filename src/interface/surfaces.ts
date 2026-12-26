/**
 * The status of every public surface, as docs/stability.md states it. The
 * contract test (test/interface-contract.test.ts) snapshots the stable ones and
 * fails on a breaking change unless INTERFACE_VERSION moves. Only tests import
 * this module; it lives in src/ so tsc checks the payload types against the
 * output contracts below. Options on a stable command that are not promised
 * yet are listed in experimentalOptions; the contract test does not pin them.
 */
import { z } from "zod";
import { baselineFileSchema } from "../baseline/schema.js";
import type { ChangedSelection } from "../changed/select.js";
import type {
  changedCheckJson,
  checkJson,
  gatePlanOnlyJson,
  gateRunJson,
  gateSkipJson,
} from "../commands/check-json.js";
import type { InitValidateReport } from "../commands/init-validate.js";
import type { GateDoctorReport } from "../doctor/gate.js";
import type { DoctorReport } from "../doctor/run.js";
import type { RunFailureJson } from "../errors.js";
import { interactionContractSchema } from "../interaction-contract/schema.js";
import { mcpOutputContracts } from "../mcp/outputs.js";
import type { QuickRunResult } from "../quick/run.js";
import { findingNameRegistrySchema } from "../review/names.js";
import { renameRecordSchema } from "../review/rename-ledger.js";
import { decisionLogEntrySchema } from "../schemas/decision.js";
import { findingCategories, findingSchema } from "../schemas/finding.js";
import { flowSchema } from "../schemas/flow.js";
import { pendingDecisionSchema } from "../schemas/pending-decision.js";
import { projectSchema } from "../schemas/project.js";
import { ratingSchema } from "../schemas/rating.js";
import { findingSeveritySchema, rulesSchema } from "../schemas/rules.js";
import { surfaceKindSchema } from "../schemas/surface-kind.js";
import {
  changedSelectionContract,
  contextJsonContract,
  designVerdictContract,
  doctorGateJsonContract,
  doctorJsonContract,
  doctorReportContract,
  runFailureContract,
  surfacesContract,
} from "./contracts.js";
import { INTERFACE_VERSION } from "./version.js";

export { doctorGateJsonContract, doctorJsonContract };

export type SurfaceStatus = "stable" | "stable-additive" | "experimental";

/** CLI commands by path; a command's status covers its flags and arguments. */
export const commandStatus: Record<string, SurfaceStatus> = {
  start: "experimental",
  init: "stable",
  upgrade: "stable",
  mcp: "stable",
  quick: "stable",
  capture: "stable",
  reference: "stable",
  "reference add": "stable",
  "reference list": "stable",
  "reference remove": "stable",
  design: "stable",
  "design add": "stable",
  "design show": "experimental",
  approve: "experimental",
  baseline: "stable",
  "baseline record": "stable",
  "baseline accept": "stable",
  "baseline advance": "stable",
  "baseline rebase": "experimental",
  review: "stable",
  fix: "stable",
  steer: "experimental",
  check: "stable",
  sweep: "experimental",
  coverage: "experimental",
  digest: "experimental",
  scorecard: "experimental",
  escalations: "experimental",
  nightly: "experimental",
  watch: "experimental",
  bisect: "experimental",
  explore: "experimental",
  "explore resolve": "experimental",
  verify: "stable",
  compare: "experimental",
  report: "stable",
  receipt: "stable",
  decide: "stable",
  rate: "experimental",
  brief: "experimental",
  "brief triage": "experimental",
  "brief gate": "experimental",
  "brief lint": "experimental",
  "brief plan": "experimental",
  "brief research": "experimental",
  "brief record": "experimental",
  "brief decide": "experimental",
  "brief export": "experimental",
  "brief attach": "experimental",
  "brief list": "experimental",
  "brief show": "experimental",
  ruling: "stable",
  "ruling import": "stable",
  learn: "experimental",
  instruction: "experimental",
  tickets: "experimental",
  context: "stable",
  system: "experimental",
  doctor: "stable",
  "turn-end": "experimental",
  // Stable: committed .claude/settings.json files run it by name.
  hook: "stable",
  "hook post-tool-use": "stable",
  validate: "stable",
  record: "experimental",
};

/** Package entry points (package.json `exports`) by subpath, as docs/stability.md's entry-point table states them. */
export const libraryStatus: Record<string, SurfaceStatus> = {
  "./playwright": "experimental",
  "./playwright/reporter": "experimental",
};

/** Options on a stable command that are not promised yet: still changing. docs/stability.md names each one in its command's row. */
export const experimentalOptions: Readonly<Record<string, readonly string[]>> =
  {
    "baseline advance": ["--commit-file", "--fetch", "--wait"],
    init: ["--from-playwright"],
  };

/** `{ flow?, failure }`, printed by check and baseline record|accept when the run could not happen. */
export const runFailureJsonContract = z.looseObject({
  interfaceVersion: z.literal(INTERFACE_VERSION),
  flow: z.string().optional(),
  failure: runFailureContract,
});

/** In-scope probe reach: the `probe coverage:` line's numbers. */
const unfinishedKindContract = z.enum([
  "in-progress",
  "captured-probe-incomplete",
  "captured-incomplete",
  "not-started",
]);

/** Why a check's capture stopped, and how far it got. */
const interruptionContract = z.looseObject({
  reason: z.enum(["signal", "process-gone", "capture-failed"]),
  signal: z.enum(["SIGINT", "SIGTERM"]).optional(),
  cause: z.string(),
  finished: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  inProgress: z.array(
    z.looseObject({
      state: z.string(),
      viewport: z.string(),
      colorScheme: z.enum(["light", "dark"]),
      phase: z.enum(["capture", "probe", "design"]),
    }),
  ),
});

const probeReachContract = z.looseObject({
  reached: z.number().nonnegative(),
  candidates: z.number().nonnegative(),
  routesProbed: z.number().nonnegative(),
  routes: z.number().nonnegative(),
  /** The factor the probe's per-control waits were scaled by on a slow host; absent = 1. */
  slowdown: z.number().min(1).max(4).optional(),
});

/** The commit a check tested and its distance from the base branch. */
const testedContract = z.looseObject({
  commit: z.string().nullable(),
  short: z.string().nullable(),
  base: z.string().nullable(),
  baseCommit: z.string().optional(),
  ahead: z.number().int().nonnegative().nullable(),
  behind: z.number().int().nonnegative().nullable(),
  /** Why the commit, the base or the counts are missing. */
  note: z.string().optional(),
});
/** How many of the checked states were compared with a design. */
const designCoverageContract = z.looseObject({
  states: z.number().int().nonnegative(),
  compared: z.number().int().nonnegative(),
  /** States with no design reference; `<flow>/<state>` across flows. */
  without: z.array(z.string()),
  /** States whose declared design was not compared, and why. */
  notCompared: z
    .array(z.looseObject({ state: z.string(), reason: z.string() }))
    .optional(),
  /** States whose board names components `design.appComponents` leaves out. */
  components: z
    .array(z.looseObject({ state: z.string(), unmapped: z.array(z.string()) }))
    .optional(),
  /** The command that attaches a design, when only some states have one. */
  hint: z.string().optional(),
});
const runContract = z
  .looseObject({
    tested: testedContract,
    design: designCoverageContract.optional(),
  })
  .optional();

/** A full run's check summary: `idiom check --json` without interfaceVersion. */
export const checkSummaryContract = z.looseObject({
  run: runContract,
  flow: z.string(),
  runDirectory: z.string(),
  reportPath: z.string(),
  verdict: z.literal("deferred").optional(),
  /** Absent when nothing was probed. */
  probeCoverage: probeReachContract.optional(),
  /** Elements marked data-assumed; absent when none. */
  assumedContent: z
    .array(
      z.object({ selector: z.string(), text: z.string(), state: z.string() }),
    )
    .optional(),
  /** Each reviewed state's surface kind and where it came from. */
  surfaceKinds: z
    .array(
      z.object({
        state: z.string(),
        kind: surfaceKindSchema,
        source: z.enum(["state", "flow", "default"]),
      }),
    )
    .optional(),
  timedOutTuples: z
    .array(
      z.object({
        state: z.string(),
        viewport: z.string(),
        colorScheme: z.enum(["light", "dark"]),
      }),
    )
    .optional(),
  budgetTuples: z
    .array(
      z.object({
        state: z.string(),
        viewport: z.string(),
        colorScheme: z.enum(["light", "dark"]),
      }),
    )
    .optional(),
  erroredStates: z
    .array(
      z.object({
        state: z.string(),
        viewport: z.string(),
        colorScheme: z.enum(["light", "dark"]),
        message: z.string(),
        unfinished: unfinishedKindContract.optional(),
      }),
    )
    .optional(),
  incomplete: z.literal(true).optional(),
  interruption: interruptionContract.optional(),
  decisionNeeded: z.array(pendingDecisionSchema).optional(),
  decisionQuestion: z.string().optional(),
  captureFailures: z
    .array(
      z.object({
        state: z.string(),
        viewport: z.string(),
        colorScheme: z.enum(["light", "dark"]),
        stage: z.string(),
        message: z.string(),
        hostDeferred: z.boolean().optional(),
        budgetDeferred: z.boolean().optional(),
        errored: z.boolean().optional(),
        unfinished: unfinishedKindContract.optional(),
      }),
    )
    .optional(),
  baselineNotRecorded: z
    .object({
      failed: z.number(),
      total: z.number(),
      successful: z.number(),
      coordinates: z.array(
        z.object({
          state: z.string(),
          viewport: z.string(),
          colorScheme: z.enum(["light", "dark"]),
        }),
      ),
      message: z.string(),
    })
    .optional(),
  blocking: z.number(),
  findings: z.array(
    z.looseObject({
      id: z.string(),
      severity: findingSeveritySchema,
      category: z.enum(findingCategories),
      rule: z.string().optional(),
      where: z.string(),
      problem: z.string(),
      fix: z.array(z.string()),
    }),
  ),
  /** The flow's last five full runs, oldest first. */
  trend: z
    .looseObject({
      flow: z.string(),
      runs: z.array(
        z.looseObject({
          runId: z.string(),
          completedAt: z.string(),
          commit: z.string(),
          dirty: z.boolean(),
          blocker: z.number(),
          major: z.number(),
          minor: z.number(),
          coverageGap: z
            .looseObject({
              missing: z.number(),
              selected: z.number(),
              kinds: z.array(z.enum(["failed", "interrupted", "busy-host"])),
            })
            .optional(),
        }),
      ),
    })
    .optional(),
  /** The first development-server sign capture saw. */
  devServer: z
    .looseObject({
      kind: z.string(),
      evidence: z.string(),
      state: z.string(),
      viewport: z.string(),
      colorScheme: z.enum(["light", "dark"]),
    })
    .optional(),
  interactionContract: interactionContractSchema.optional(),
});

/** `idiom check --json` for a full run. */
export const checkJsonContract = z.looseObject({
  interfaceVersion: z.literal(INTERFACE_VERSION),
  ...checkSummaryContract.shape,
  designVerdict: designVerdictContract,
});

const colorSchemeContract = z.enum(["light", "dark"]);

const flowTupleContract = z.looseObject({
  flow: z.string(),
  state: z.string(),
  viewport: z.string(),
  colorScheme: colorSchemeContract,
});

/** Every flow's timed-out and budget-unreached tuples, when any checked flow deferred. */
const deferralContract = {
  verdict: z.literal("deferred").optional(),
  timedOutTuples: z.array(flowTupleContract).optional(),
  budgetTuples: z.array(flowTupleContract).optional(),
  /** States Idiom threw on, every flow: unjudged (exit 3), never deferred. */
  erroredStates: z
    .array(
      flowTupleContract.extend({
        message: z.string(),
        unfinished: unfinishedKindContract.optional(),
      }),
    )
    .optional(),
  /** A flow's capture was interrupted; only its finished states were judged. */
  incomplete: z.literal(true).optional(),
  interruptions: z
    .array(interruptionContract.extend({ flow: z.string() }))
    .optional(),
};

/** `check --changed`'s enforced run budget (`--budget`, default checks.gate.budgetMs). */
const changedBudgetContract = z.looseObject({
  budgetMs: z.number().nonnegative(),
  elapsedMs: z.number().nonnegative(),
  reached: z.boolean(),
  notReached: z.array(z.looseObject({ flow: z.string(), state: z.string() })),
});

/** One affected flow: why it was not checked, or its check summary. */
const changedEntryContract = z.union([
  z.looseObject({
    flow: z.string(),
    status: z.literal("not-checked"),
    reason: z.string(),
  }),
  z.looseObject({
    flow: z.string(),
    status: z.literal("checked"),
    summary: checkSummaryContract,
  }),
]);

const changedChecksContract = {
  selection: changedSelectionContract,
  checkedStates: z.number(),
  checks: z.array(changedEntryContract),
  /** Probe reach summed over checked flows; absent when none probed. */
  probeCoverage: probeReachContract.optional(),
};

/** `idiom check --changed --json`. */
export const checkChangedJsonContract = z.looseObject({
  interfaceVersion: z.literal(INTERFACE_VERSION),
  run: runContract,
  ...deferralContract,
  ...changedChecksContract,
  budget: changedBudgetContract.optional(),
  designVerdict: designVerdictContract,
});

/**
 * `idiom check --gate --json`: skipped (no UI change), plan only, or ran.
 * gate.plan, gate.comparisons and gate.timing are experimental.
 */
/** With `--handoff <dir>`: the fix step's round, written under dir. */
const gateHandoffContract = z.looseObject({
  dir: z.string(),
  round: z.number().int().nonnegative(),
  next: z.enum(["pass", "repair", "stop", "skip"]),
  targets: z.number().int().nonnegative(),
  outcome: z.enum(["commit", "revert"]).optional(),
  repairFrom: z.number().int().nonnegative().optional(),
  summaryPath: z.string(),
});

/** A loosened check configuration and edited vendored files (gate conditions). */
const gateIntegrityContract = z.looseObject({
  loosened: z.array(
    z.looseObject({
      file: z.enum([".idiom/project.json", ".idiom/rules.json"]),
      path: z.string(),
      from: z.string(),
      to: z.string(),
      rules: z.array(z.string()),
    }),
  ),
  vendored: z.array(
    z.looseObject({
      path: z.string(),
      kind: z.enum(["skill", "hook"]),
      detail: z.string(),
    }),
  ),
});

export const checkGateJsonContract = z.union([
  z.looseObject({
    interfaceVersion: z.literal(INTERFACE_VERSION),
    run: runContract,
    gate: z.looseObject({
      skipped: z.literal(true),
      reason: z.string(),
      base: z.string(),
      /** The full base commit and the full capture HEAD compared. */
      resolvedBase: z.string(),
      head: z.string(),
      line: z.string(),
      files: z.array(z.looseObject({ path: z.string() })),
      allFlows: z.array(z.string()),
    }),
    handoff: gateHandoffContract.optional(),
    integrity: gateIntegrityContract.optional(),
    designVerdict: designVerdictContract,
  }),
  z.looseObject({
    interfaceVersion: z.literal(INTERFACE_VERSION),
    gate: z.looseObject({
      planOnly: z.literal(true),
      line: z.string(),
      /** Present; its contents are experimental planner detail. */
      plan: z.looseObject({}),
    }),
  }),
  z.looseObject({
    interfaceVersion: z.literal(INTERFACE_VERSION),
    run: runContract,
    gate: z.looseObject({
      estimateMs: z.number(),
      budgetMs: z.number(),
      skippedWork: z.array(
        z.looseObject({
          kind: z.enum([
            "probe-controls",
            "viewport",
            "scheme",
            "probe",
            "state",
          ]),
          flow: z.string(),
          state: z.string().optional(),
          viewport: z.string().optional(),
          scheme: colorSchemeContract.optional(),
          reason: z.string(),
          estimatedMs: z.number(),
        }),
      ),
      server: z.looseObject({
        mode: z.enum(["reused", "production-reuse", "fresh"]),
        reason: z.string(),
      }),
      /** Experimental: the changed surface and any coverage gap. */
      plan: z
        .looseObject({
          coverageGap: z
            .looseObject({
              files: z.array(z.string()),
              tokens: z.array(z.string()),
              statesWithEvidence: z.number(),
              statesWithoutEvidence: z.array(z.string()),
              suggestions: z
                .array(
                  z.looseObject({
                    flow: z.string(),
                    kind: z.string(),
                    label: z.string(),
                    draft: z.looseObject({ id: z.string() }),
                    note: z.string().optional(),
                  }),
                )
                .optional(),
            })
            .optional(),
        })
        .optional(),
      /** Experimental: the gate's own phase breakdown under `timing.gate`. */
      timing: z
        .looseObject({
          gate: z
            .looseObject({
              servers: z.number(),
              serverStartMs: z.number(),
              baseCaptureMs: z.number(),
              captureMs: z.number(),
              probeMs: z.number(),
              checksMs: z.number(),
            })
            .optional(),
        })
        .optional(),
    }),
    decisionNeeded: z.array(pendingDecisionSchema),
    decisionQuestion: z.string(),
    handoff: gateHandoffContract.optional(),
    ...deferralContract,
    /** Deferred, or what the gate could not judge (exit 3). */
    verdict: z.enum(["deferred", "unjudged", "not-covered"]).optional(),
    verdictReason: z.string().optional(),
    unjudgedFlows: z.array(z.string()).optional(),
    unjudgedStates: z
      .array(z.object({ flow: z.string(), state: z.string() }))
      .optional(),
    interactionContract: interactionContractSchema.optional(),
    notCoveredFiles: z.array(z.string()).optional(),
    integrity: gateIntegrityContract.optional(),
    ...changedChecksContract,
    designVerdict: designVerdictContract,
  }),
]);

/** `idiom quick --json`: report paths, the finding count and the design verdict. */
export const quickJsonContract = z.looseObject({
  interfaceVersion: z.literal(INTERFACE_VERSION),
  runDirectory: z.string(),
  reportPath: z.string(),
  htmlReportPath: z.string(),
  findingsPath: z.string(),
  findingCount: z.number(),
  designVerdict: designVerdictContract,
  /** The project's shared design file, when quick learned tokens from it. */
  designSource: z
    .looseObject({
      file: z.string(),
      tokens: z.number(),
      components: z.number(),
    })
    .optional(),
});

/** `idiom init --validate --json`. */
export const initValidateJsonContract = z.looseObject({
  interfaceVersion: z.literal(INTERFACE_VERSION),
  ready: z.boolean(),
  validate: z.looseObject({ ok: z.boolean() }),
  doctor: doctorReportContract.nullable(),
  surfaces: surfacesContract.optional(),
  /** Advice that never affects ready, such as a missing tablet viewport. */
  suggestions: z.array(z.string()).optional(),
});

/** Compile-time ties: tsc fails if a payload type stops satisfying its contract. */
type Satisfies<T extends U, U> = T;
type Stamped<T> = T & { interfaceVersion: typeof INTERFACE_VERSION };
export type _CheckContract = Satisfies<
  Stamped<ReturnType<typeof checkJson>>,
  z.infer<typeof checkJsonContract>
>;
export type _QuickContract = Satisfies<
  Stamped<
    Pick<
      QuickRunResult,
      | "runDirectory"
      | "reportPath"
      | "htmlReportPath"
      | "findingsPath"
      | "findingCount"
      | "designVerdict"
      | "designSource"
    >
  >,
  z.infer<typeof quickJsonContract>
>;
export type _DoctorContract = Satisfies<
  Stamped<DoctorReport>,
  z.infer<typeof doctorJsonContract>
>;
export type _DoctorGateContract = Satisfies<
  Stamped<GateDoctorReport>,
  z.infer<typeof doctorGateJsonContract>
>;
export type _ChangedSelectionContract = Satisfies<
  ChangedSelection,
  z.infer<typeof changedSelectionContract>
>;
export type _CheckChangedContract = Satisfies<
  Stamped<ReturnType<typeof changedCheckJson>>,
  z.infer<typeof checkChangedJsonContract>
>;
export type _GateSkipContract = Satisfies<
  Stamped<ReturnType<typeof gateSkipJson>>,
  z.infer<typeof checkGateJsonContract>
>;
export type _GatePlanOnlyContract = Satisfies<
  Stamped<ReturnType<typeof gatePlanOnlyJson>>,
  z.infer<typeof checkGateJsonContract>
>;
export type _GateRunContract = Satisfies<
  Stamped<ReturnType<typeof gateRunJson>>,
  z.infer<typeof checkGateJsonContract>
>;
export type _InitValidateContract = Satisfies<
  Stamped<InitValidateReport>,
  z.infer<typeof initValidateJsonContract>
>;
export type _RunFailureContract = Satisfies<
  Stamped<{ flow?: string; failure: RunFailureJson }>,
  z.infer<typeof runFailureJsonContract>
>;

export type JsonOutput = {
  /** The distinct payload. */
  id: string;
  /** The command path that owns the `--json` flag. */
  command: string;
  description: string;
  status: SurfaceStatus;
  /** Present exactly when status is stable-additive. */
  contract?: z.ZodType;
};

/**
 * The `command` of a payload the bare program prints (no subcommand): a bare
 * `idiom` with --json, or with no terminal.
 */
export const ROOT_JSON_COMMAND = "idiom";

export const jsonOutputs: JsonOutput[] = [
  {
    id: "start --json",
    command: "start",
    description:
      "learned facts and design-intent questions, or the write report",
    status: "experimental",
  },
  {
    id: "check",
    command: "check",
    description: "a full run's summary and findings",
    status: "stable-additive",
    contract: checkJsonContract,
  },
  {
    id: "context",
    command: "context",
    description:
      "the design brief and how many named rulings could be read, with the missing ones",
    status: "stable-additive",
    contract: contextJsonContract,
  },
  {
    id: "quick",
    command: "quick",
    description:
      "report paths, findingCount, designVerdict and designSource when a DESIGN.md supplied tokens",
    status: "stable-additive",
    contract: quickJsonContract,
  },
  {
    id: "check --gate",
    command: "check",
    description:
      "the gate skip or plan, or the gate that ran with decisionNeeded, decisionQuestion and the changed check",
    status: "stable-additive",
    contract: checkGateJsonContract,
  },
  {
    id: "check --changed",
    command: "check",
    description: "the changed-path selection and each affected flow's summary",
    status: "stable-additive",
    contract: checkChangedJsonContract,
  },
  {
    id: "run-failure",
    command: "check",
    description:
      "{ flow?, failure } when the run could not happen (check, baseline record, baseline accept)",
    status: "stable-additive",
    contract: runFailureJsonContract,
  },
  {
    id: "init --validate",
    command: "init",
    description: "{ ready, validate, doctor, surfaces, suggestions }",
    status: "stable-additive",
    contract: initValidateJsonContract,
  },
  {
    id: "doctor",
    command: "doctor",
    description: "{ flow?, ok, steps, failure?, surfaces? }",
    status: "stable-additive",
    contract: doctorJsonContract,
  },
  {
    id: "doctor --gate",
    command: "doctor",
    description:
      "{ ready, verdict, wiring, wrapper?, plan, server?, problems }",
    status: "stable-additive",
    contract: doctorGateJsonContract,
  },
  {
    id: "upgrade",
    command: "upgrade",
    description: "the skill upgrade report",
    status: "experimental",
  },
  {
    id: "baseline record",
    command: "baseline record",
    description: "the recorded baseline",
    status: "experimental",
  },
  {
    id: "baseline accept",
    command: "baseline accept",
    description: "the accepted baseline",
    status: "experimental",
  },
  {
    id: "baseline advance",
    command: "baseline advance",
    description:
      "the target branch tip and, per flow, whether its baseline advanced, was current, covered, superseded, absent or failed",
    status: "experimental",
  },
  {
    id: "review",
    command: "review",
    description: "a flow review result",
    status: "experimental",
  },
  {
    id: "review --page",
    command: "review",
    description: "a page review result",
    status: "experimental",
  },
  {
    id: "design show",
    command: "design show",
    description:
      "each design reference of a state: its rendered board image and control facts",
    status: "experimental",
  },
  {
    id: "sweep",
    command: "sweep",
    description: "the sweep summary",
    status: "experimental",
  },
  {
    id: "coverage",
    command: "coverage",
    description: "uncaptured routes",
    status: "experimental",
  },
  {
    id: "coverage --states",
    command: "coverage",
    description: "observed states per flow",
    status: "experimental",
  },
  {
    id: "learn",
    command: "learn",
    description: "a recorded miss and why Idiom missed it (--json --yes)",
    status: "experimental",
  },
  {
    id: "learn list",
    command: "learn",
    description: "human-found misses and their coverage (--list)",
    status: "experimental",
  },
  {
    id: "learn harvest",
    command: "learn",
    description:
      "harvested UI corrections, ignored counts and source status (--harvest --json)",
    status: "experimental",
  },
  {
    id: "learn import",
    command: "learn",
    description:
      "an imported table of misses: created, updated, skipped, duplicates (--import)",
    status: "experimental",
  },
  {
    id: "learn corrections",
    command: "learn",
    description:
      "proposals learned from a person's edits of verified agent UI changes: listed, the daily batch, empty, throttled or disabled (--corrections [--batch])",
    status: "experimental",
  },
  {
    id: "learn correction answer",
    command: "learn",
    description:
      "an accepted or declined learned correction and its decision record (--accept-correction/--decline-correction)",
    status: "experimental",
  },
  {
    id: "learn replay",
    command: "learn",
    description:
      "caught, missed and unmeasured counts of an import's misses (--replay)",
    status: "experimental",
  },
  {
    id: "receipt",
    command: "receipt",
    description: "paths to the latest verify or gate acceptance receipt",
    status: "stable-additive",
    contract: z.object({
      interfaceVersion: z.literal(INTERFACE_VERSION),
      kind: z.enum(["verify", "gate"]),
      outcome: z.enum([
        "passed",
        "failed",
        "no-findings",
        "not-judged",
        "deferred",
        "decision-needed",
      ]),
      createdAt: z.string(),
      markdownPath: z.string(),
      htmlPath: z.string(),
    }),
  },
  {
    id: "report",
    command: "report",
    description: "{ runId, reportPath, trend, humanFound? }",
    status: "experimental",
  },
  {
    id: "digest",
    command: "digest",
    description: "the run digest",
    status: "experimental",
  },
  {
    id: "steer --json",
    command: "steer",
    description:
      "{ verb, flow, target?, run, runDirectory, planPath?, markdown?, changes, exhausted, message, next? }: a plan inside the system, or why there is no further step",
    status: "experimental",
  },
  {
    id: "scorecard --json",
    command: "scorecard",
    description:
      "weekly found-first counts and director acceptance, with window and rates, plus person-rated precision per rule (ratings)",
    status: "experimental",
  },
  {
    id: "turn-end --json",
    command: "turn-end",
    description:
      "{ status, block, line, reason?, skipped?, findings?, reportPaths?, round?, rounds?, open?, mode }: the Stop hook's turn-end check",
    status: "experimental",
  },
  {
    id: "escalations --json",
    command: "escalations",
    description:
      "open autobuild escalations with classification, matching precedent and verdict, plus answers sent; or { history } with --history",
    status: "experimental",
  },
  {
    id: "nightly",
    command: "nightly",
    description: "the scheduled full check that files new findings into triage",
    status: "experimental",
  },
  {
    id: "watch --json",
    command: "watch",
    description:
      "one JSON line per watch event: start, resume, merge outcome, retry and stop",
    status: "experimental",
  },
  {
    id: "bisect",
    command: "bisect",
    description: "the commit that introduced a finding",
    status: "experimental",
  },
  {
    id: "decide --pending",
    command: "decide",
    description:
      "explicit unresolved decision questions and rendered escalation text",
    status: "stable-additive",
    contract: z.looseObject({
      interfaceVersion: z.literal(INTERFACE_VERSION),
      decisionNeeded: z.array(pendingDecisionSchema),
      decisionQuestion: z.string(),
    }),
  },
  {
    id: "decide --list",
    command: "decide",
    description: "finding lifecycles",
    status: "experimental",
  },
  {
    id: "approve",
    command: "approve",
    description:
      "the recorded approval (file, target, match, selector, looks with crops, replaced, reason when given)",
    status: "experimental",
  },
  {
    id: "approve --list",
    command: "approve",
    description:
      "approved controls with their viewports and schemes, and reason when recorded",
    status: "experimental",
  },
  {
    id: "approve --remove",
    command: "approve",
    description: "whether the approval was removed, and its file",
    status: "experimental",
  },
  {
    id: "compare",
    command: "compare",
    description: "the run comparison",
    status: "experimental",
  },
  {
    id: "brief research",
    command: "brief",
    description: "triage plus the stored brief",
    status: "experimental",
  },
  {
    id: "brief triage",
    command: "brief triage",
    description: "the triage verdict",
    status: "experimental",
  },
  {
    id: "brief gate",
    command: "brief gate",
    description: "the brief gate result",
    status: "experimental",
  },
  {
    id: "brief lint",
    command: "brief lint",
    description: "the criteria lint result",
    status: "experimental",
  },
  {
    id: "brief plan",
    command: "brief plan",
    description: "the research plan",
    status: "experimental",
  },
  {
    id: "brief comparables",
    command: "brief research",
    description: "comparables, measurements and proposed criteria",
    status: "experimental",
  },
  {
    id: "brief record",
    command: "brief record",
    description: "the recorded brief",
    status: "experimental",
  },
  {
    id: "brief decide",
    command: "brief decide",
    description: "the decision",
    status: "experimental",
  },
  {
    id: "brief export",
    command: "brief export",
    description: "the exported design asset",
    status: "experimental",
  },
  {
    id: "brief attach",
    command: "brief attach",
    description: "the ticket attachment",
    status: "experimental",
  },
  {
    id: "brief list",
    command: "brief list",
    description: "{ briefs }: stored briefs, newest first",
    status: "experimental",
  },
  {
    id: "brief show",
    command: "brief show",
    description: "one stored brief",
    status: "experimental",
  },
  {
    id: "next",
    command: ROOT_JSON_COMMAND,
    description:
      "{ recommendations: [{ command, reason }], signals } from a bare idiom with --json or no terminal",
    status: "experimental",
  },
];

/** MCP tool names and inputs. Outputs are classified in mcpOutputs below. */
export const mcpToolStatus: Record<string, SurfaceStatus> = {
  idiom_quick: "stable",
  idiom_check: "stable",
  idiom_issue: "stable",
  idiom_fix_plan: "stable",
  idiom_verify: "stable",
  idiom_context: "stable",
  idiom_flows: "stable",
  idiom_decide: "stable",
  idiom_init: "stable",
  idiom_doctor: "stable",
  idiom_baseline: "stable",
  idiom_design_add: "experimental",
  idiom_choose: "experimental",
  idiom_approve: "experimental",
  idiom_approved: "experimental",
  idiom_learn: "experimental",
  idiom_tickets: "experimental",
  idiom_sweep: "experimental",
  idiom_coverage: "experimental",
  idiom_brief_triage: "experimental",
  idiom_brief_plan: "experimental",
  idiom_brief_record: "experimental",
  idiom_brief_decide: "experimental",
  idiom_brief_export: "experimental",
  idiom_brief_attach: "experimental",
  idiom_setup_prompt: "experimental",
  idiom_ready: "experimental",
  idiom_next: "experimental",
  idiom_verdict: "stable",
  idiom_steer: "experimental",
};

export type McpOutput = {
  status: SurfaceStatus;
  /** Present exactly when status is experimental: why the output is not promised. */
  reason?: string;
  /**
   * Present exactly when status is stable-additive: the promised fields
   * (mcpOutputContracts in src/mcp/outputs.ts). The advertised outputSchema
   * declares at least these, exactly, plus the experimental keys.
   */
  contract?: z.ZodType;
};

const experimentalTool = "The tool itself is experimental";

/**
 * Each MCP tool's structuredContent. An output is stable-additive once its
 * promised fields are named in a contract; the fields it does not name stay
 * experimental, and docs/stability.md says why. An output cannot be more
 * stable than its tool. Every output declares an
 * outputSchema (src/mcp/outputs.ts); structuredContent.failure on a run that
 * could not happen is the stable-additive run-failure object for every tool.
 */
export const mcpOutputs: Record<string, McpOutput> = {
  idiom_quick: {
    status: "stable-additive",
    contract: mcpOutputContracts.idiom_quick,
  },
  idiom_check: {
    status: "stable-additive",
    contract: mcpOutputContracts.idiom_check,
  },
  idiom_issue: {
    status: "stable-additive",
    contract: mcpOutputContracts.idiom_issue,
  },
  idiom_fix_plan: {
    status: "experimental",
    reason: "It mirrors idiom fix, an experimental command",
  },
  idiom_verify: {
    status: "stable-additive",
    contract: mcpOutputContracts.idiom_verify,
  },
  idiom_context: {
    status: "experimental",
    reason:
      "It returns the brief text only; the rulings block of context --json is not mirrored",
  },
  idiom_flows: {
    status: "experimental",
    reason: "No --json payload mirrors it",
  },
  idiom_decide: {
    status: "experimental",
    reason:
      "It mirrors decide and ruling results whose JSON is experimental (only decide --pending is stable, and this tool does not return it)",
  },
  idiom_init: {
    status: "experimental",
    reason:
      "init has no stable --json payload besides init --validate; its wiring and system learning are still evolving",
  },
  idiom_doctor: {
    status: "stable-additive",
    contract: mcpOutputContracts.idiom_doctor,
  },
  idiom_verdict: {
    status: "stable-additive",
    contract: mcpOutputContracts.idiom_verdict,
  },
  idiom_baseline: {
    status: "experimental",
    reason:
      "It mirrors baseline record and baseline advance --json, which are experimental",
  },
  idiom_ready: {
    status: "experimental",
    reason:
      "The tool itself is experimental; its output is the stable-additive init --validate payload plus problem, and is promoted with the tool",
  },
  idiom_design_add: { status: "experimental", reason: experimentalTool },
  idiom_choose: { status: "experimental", reason: experimentalTool },
  idiom_approve: { status: "experimental", reason: experimentalTool },
  idiom_approved: { status: "experimental", reason: experimentalTool },
  idiom_learn: { status: "experimental", reason: experimentalTool },
  idiom_tickets: { status: "experimental", reason: experimentalTool },
  idiom_sweep: { status: "experimental", reason: experimentalTool },
  idiom_coverage: { status: "experimental", reason: experimentalTool },
  idiom_brief_triage: { status: "experimental", reason: experimentalTool },
  idiom_brief_plan: { status: "experimental", reason: experimentalTool },
  idiom_brief_record: { status: "experimental", reason: experimentalTool },
  idiom_brief_decide: { status: "experimental", reason: experimentalTool },
  idiom_brief_export: { status: "experimental", reason: experimentalTool },
  idiom_brief_attach: { status: "experimental", reason: experimentalTool },
  idiom_setup_prompt: { status: "experimental", reason: experimentalTool },
  idiom_next: { status: "experimental", reason: experimentalTool },
  idiom_steer: { status: "experimental", reason: experimentalTool },
};

export type FileFormat = {
  id: string;
  path: string;
  /** input: you write it and Idiom reads it; output: Idiom writes it and you read it. */
  direction: "input" | "output";
  status: SurfaceStatus;
  schema?: z.ZodType;
};

export const reportFileNames = [
  "report.md",
  "report.html",
  "findings.json",
] as const;

export const fileFormats: FileFormat[] = [
  {
    id: "project",
    path: ".idiom/project.json",
    direction: "input",
    status: "stable-additive",
    schema: projectSchema,
  },
  {
    id: "flow",
    path: ".idiom/flows/<id>.json",
    direction: "input",
    status: "stable-additive",
    schema: flowSchema,
  },
  {
    id: "decisions",
    path: ".idiom/decisions.jsonl",
    direction: "input",
    status: "stable-additive",
    schema: decisionLogEntrySchema,
  },
  {
    id: "ratings",
    path: ".idiom/ratings.jsonl",
    direction: "input",
    status: "experimental",
    schema: ratingSchema,
  },
  {
    id: "baseline",
    path: ".idiom/baselines/<flow>.json",
    direction: "input",
    status: "stable-additive",
    schema: baselineFileSchema,
  },
  {
    id: "rules",
    path: ".idiom/rules.json",
    direction: "input",
    status: "stable-additive",
    schema: rulesSchema,
  },
  {
    id: "finding-names",
    path: ".idiom/finding-names.json",
    direction: "input",
    status: "stable-additive",
    schema: findingNameRegistrySchema,
  },
  {
    id: "finding-renames",
    path: ".idiom/finding-renames.jsonl",
    direction: "output",
    status: "stable-additive",
    schema: renameRecordSchema,
  },
  {
    id: "findings",
    path: "<run directory>/findings.json",
    direction: "output",
    status: "stable-additive",
    schema: z.array(findingSchema),
  },
  {
    id: "report names",
    path: `<run directory>/{${reportFileNames.join(",")}}`,
    direction: "output",
    status: "stable",
  },
  {
    id: "briefs",
    path: ".idiom/briefs/",
    direction: "output",
    status: "experimental",
  },
  {
    id: "rulings",
    path: "DESIGN.md rulings written by idiom ruling",
    direction: "output",
    status: "experimental",
  },
  {
    id: "capture artifacts",
    path: "<run directory>/* (other than the report names)",
    direction: "output",
    status: "experimental",
  },
];
