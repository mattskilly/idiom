/**
 * Output contracts shared by `--json` payloads and MCP tool outputs. The MCP
 * server declares outputs from these at runtime (src/mcp/outputs.ts), and
 * src/interface/surfaces.ts classifies them for the contract test.
 */
import { z } from "zod";
import { GATE_VERDICT_KINDS } from "../doctor/gate-verdicts.js";
import { SURFACE_IDS, SURFACE_STATUSES } from "../doctor/surfaces.js";
import { findingSeveritySchema } from "../schemas/severity.js";
import { INTERFACE_VERSION } from "./version.js";

export const runFailureContract = z.looseObject({
  stage: z.enum(["preflight", "server", "capture"]),
  cause: z.string(),
  hint: z.string(),
  message: z.string(),
  paths: z.array(z.string()).optional(),
});

export const surfacesContract = z.looseObject({
  root: z.string(),
  initialized: z.boolean(),
  notice: z.string().optional(),
  autobuild: z
    .looseObject({
      version: z.string(),
      source: z.enum(["node_modules", "package.json", "ab"]),
      tested: z.string(),
      advisory: z.string().optional(),
    })
    .optional(),
  ms: z.number(),
  entries: z.array(
    z.looseObject({
      id: z.enum(SURFACE_IDS),
      label: z.string(),
      status: z.enum(SURFACE_STATUSES),
      path: z.string().optional(),
      detail: z.string(),
      fix: z.string().optional(),
    }),
  ),
  /** The Autobuild config's schema, when a config exists. */
  autobuildSchema: z.enum(["1.x", "2.x"]).optional(),
  /** Autobuild 2: the surfaces that exist only on Autobuild 1.x. */
  unavailable: z
    .array(z.looseObject({ id: z.string(), reason: z.string() }))
    .optional(),
});

export const doctorReportContract = z.looseObject({
  flow: z.string().optional(),
  ok: z.boolean(),
  steps: z.array(
    z.looseObject({
      id: z.enum([
        "node",
        "config",
        "registry",
        "rulings",
        "tree",
        "disk",
        "port",
        "setup",
        "build",
        "start",
        "ready",
        "shutdown",
      ]),
      status: z.enum(["pass", "fail", "warn", "skip"]),
      ms: z.number(),
      detail: z.string().optional(),
      hint: z.string().optional(),
    }),
  ),
  failure: runFailureContract.optional(),
  surfaces: surfacesContract.optional(),
  conditions: z
    .array(
      z.looseObject({
        key: z.string(),
        cause: z.string(),
        line: z.string(),
        mode: z.string(),
        firstSeen: z.string(),
        lastSeen: z.string(),
        runs: z.number(),
        ticket: z.string().optional(),
        verdict: z.string().optional(),
        /** Low probe coverage: recorded for doctor, never failed a run. */
        advisory: z.boolean().optional(),
      }),
    )
    .optional(),
  /** Figma variables changed since `system --learn`; advisory, never affects `ok`. */
  figmaDrift: z
    .array(
      z.looseObject({
        status: z.enum(["skipped", "current", "drifted"]),
        fileKey: z.string(),
        source: z.string(),
        version: z.string().optional(),
        learnedVersion: z.string().optional(),
        note: z.string().optional(),
        question: z.string().optional(),
        command: z.string().optional(),
        runId: z.string().optional(),
        changes: z
          .array(
            z.looseObject({
              change: z.enum(["changed", "added", "removed"]),
              name: z.string(),
              key: z.string(),
              theme: z.string().optional(),
              kind: z.string(),
              old: z.string().optional(),
              new: z.string().optional(),
              uses: z.number().optional(),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
});

/** `idiom doctor --json`. */
export const doctorJsonContract = doctorReportContract.extend({
  interfaceVersion: z.literal(INTERFACE_VERSION),
});

/** `idiom context --json`: the brief and whether every named ruling was read. */
export const contextJsonContract = z.looseObject({
  interfaceVersion: z.literal(INTERFACE_VERSION),
  flow: z.string().optional(),
  brief: z.string(),
  rulings: z.looseObject({
    named: z.number(),
    read: z.number(),
    missing: z.array(z.string()),
    open: z.array(z.string()),
    unconfirmed: z.array(z.string()),
    designFile: z.string(),
    fromDesignFile: z.number(),
    fromDecisionLog: z.number(),
  }),
});

/** `idiom doctor --gate --json`: will the build gate run here, and what would it do. */
export const doctorGateJsonContract = z.looseObject({
  interfaceVersion: z.literal(INTERFACE_VERSION),
  ready: z.boolean(),
  verdict: z.looseObject({
    kind: z.enum(GATE_VERDICT_KINDS),
    line: z.string(),
    fix: z.string().optional(),
  }),
  wiring: z.looseObject({
    autobuild2: z.looseObject({ path: z.string() }).optional(),
    sources: z.array(
      z.looseObject({
        source: z.enum(["autobuild", "github-action"]),
        path: z.string(),
        command: z.string(),
        resolves: z.enum(["idiom-cli", "wrapper"]),
        runsGate: z.boolean(),
        label: z.string().optional(),
        listed: z.boolean().optional(),
        step: z.boolean().optional(),
        stepKind: z.string().optional(),
        skill: z.string().optional(),
        schema: z.literal("2.x").optional(),
      }),
    ),
    problems: z.array(z.string()),
  }),
  wrapper: z
    .looseObject({
      command: z.string(),
      outcome: z.enum(["accepts", "refuses", "timeout", "error"]),
      exitCode: z.number().optional(),
      message: z.string().optional(),
      output: z.string().optional(),
      ms: z.number(),
    })
    .optional(),
  plan: z.union([
    z.looseObject({
      base: z.string(),
      baseReason: z.string().optional(),
      skipped: z.boolean(),
      changedUiFiles: z.array(
        z.looseObject({
          path: z.string(),
          kind: z.string().optional(),
          states: z.array(z.string()),
        }),
      ),
      flows: z.array(z.string()),
      states: z.array(
        z.looseObject({
          flow: z.string(),
          state: z.string(),
          rank: z.string(),
        }),
      ),
      notCovered: z.array(z.string()),
      coverageSuggestions: z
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
      estimateMs: z.number().optional(),
      budgetMs: z.number().optional(),
      noHistory: z.boolean().optional(),
      overBudget: z.boolean(),
      skippedWork: z.number(),
      baselines: z.array(
        z.looseObject({
          flow: z.string(),
          baseline: z.boolean(),
          comparison: z.string().optional(),
        }),
      ),
    }),
    z.looseObject({ error: z.string(), hint: z.string().optional() }),
  ]),
  server: z
    .looseObject({
      ok: z.boolean(),
      ms: z.number(),
      failure: z
        .looseObject({
          step: z.string(),
          detail: z.string().optional(),
          hint: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
  problems: z.array(
    z.looseObject({
      kind: z.enum(GATE_VERDICT_KINDS),
      line: z.string(),
      fix: z.string().optional(),
    }),
  ),
});

/** The once-per-session newer-version notice (src/update/notice.ts). */
export const updateNoticeContract = z.looseObject({
  current: z.string(),
  latest: z.string(),
  command: z.string(),
});

const stateIdentityContract = z.looseObject({
  flow: z.string(),
  state: z.string(),
});

/**
 * The changed-path selection `check --changed`, `check --gate` and the
 * idiom_check changed form share (src/changed/select.ts). Each file's
 * importChains and uncertainties, and the selection's graph, are experimental
 * and so not declared here.
 */
export const changedSelectionContract = z.looseObject({
  git: z.looseObject({
    repository: z.string(),
    head: z.string(),
    requestedBase: z.string().nullable(),
    resolvedBase: z.string(),
    baseReason: z.string(),
    fallbackReason: z.string().optional(),
  }),
  files: z.array(
    z.looseObject({
      path: z.string(),
      kind: z.enum([
        "route",
        "import",
        "global",
        "unresolved",
        "documentation",
        "non-ui",
      ]),
      reason: z.string(),
      routes: z.array(z.string()),
      states: z.array(stateIdentityContract),
    }),
  ),
  candidates: z.array(stateIdentityContract),
  selected: z.array(stateIdentityContract),
  skipped: z.array(stateIdentityContract),
  fallbackFiles: z.array(z.string()),
});

/** The design verdict's own version; see docs/schemas.md for its semver rules. */
export const DESIGN_VERDICT_VERSION = 1 as const;

/** One finding of the design verdict: what failed, where, and when it is fixed. */
export const designVerdictFindingContract = z.looseObject({
  id: z.string(),
  /** The check id docs/rules.md documents. */
  rule: z.string(),
  severity: findingSeveritySchema,
  /** Counts toward `blocking` at the verdict's `failOn`. */
  blocking: z.boolean(),
  /** Absent for quick. */
  flow: z.string().optional(),
  /** `state/viewport[/scheme]`. */
  where: z.string(),
  /** The element's selector, when the finding has one. */
  element: z.string().optional(),
  measurement: z.string(),
  /** The conditions that hold once the finding is fixed. */
  fixedWhen: z.array(z.string()),
  /** Absolute paths: crop or screenshot, filmstrip, action timeline. */
  evidence: z.array(z.string()),
});

/**
 * The versioned design verdict: `designVerdict` in check and quick --json,
 * and the idiom_verdict MCP tool's output.
 */
export const designVerdictContract = z.looseObject({
  version: z.literal(DESIGN_VERDICT_VERSION),
  status: z.enum(["pass", "fail", "unjudged", "not-covered"]),
  reason: z.string().optional(),
  failOn: z.enum(["blocker", "major", "minor", "never"]),
  blocking: z.number().int().nonnegative(),
  findings: z.array(designVerdictFindingContract),
  unjudgedFlows: z.array(z.string()).optional(),
  notCoveredFiles: z.array(z.string()).optional(),
});
/** A loose object's declared keys, without its index signature. */
type Declared<T> = { [K in keyof T as string extends K ? never : K]: T[K] };
export type DesignVerdictFinding = Declared<
  z.infer<typeof designVerdictFindingContract>
>;
export type DesignVerdict = Omit<
  Declared<z.infer<typeof designVerdictContract>>,
  "findings"
> & { findings: DesignVerdictFinding[] };
