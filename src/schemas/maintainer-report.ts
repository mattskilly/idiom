import { z } from "zod";
import { silenceReasons } from "./learned.js";
import { findingSeveritySchema } from "./severity.js";

/**
 * The one document that leaves a machine when a project says yes to reports
 * to the Idiom maintainers. The CLI builds every report through `parse()` and
 * the receiving Function parses with the same schema: plain `z.object` strips
 * unknown keys, so nothing outside this shape is ever sent or stored.
 * Never `.strict()` here: the Function strips rather than rejects.
 * The CLI builds the current version; the Function also accepts versions 1
 * and 2, which released CLIs still send.
 */
export const MAINTAINER_REPORT_VERSION = 3;
/** The largest document the CLI builds and the Function accepts. */
export const MAINTAINER_REPORT_MAX_BYTES = 32 * 1024;
export const reportVerdicts = [
  "passed",
  "failed",
  "deferred",
  "unjudged",
  "not-covered",
] as const;
export type ReportVerdict = (typeof reportVerdicts)[number];
export const reportModes = [
  "check",
  "gate",
  "changed",
  "nightly",
  "watch",
  "verify",
] as const;
export type ReportMode = (typeof reportModes)[number];
export const reportConditionCauses = [
  "contract",
  "app-start",
  "baseline",
  "expectation",
  "coverage",
] as const;

/** Rule ids only: slug characters, so no selector or free text fits. */
export const reportRuleIdPattern = /^[a-z0-9][a-z0-9:/._-]{0,79}$/;
const ruleId = z.string().regex(reportRuleIdPattern);
const count = z.number().int().nonnegative();
const ms = z.number().int().nonnegative();

export const reportFindingSchema = z
  .object({
    rule: ruleId,
    severity: findingSeveritySchema,
    count: z.number().int().min(1),
    /** How many of `count` are new against the baseline; null = no comparison. */
    newVsBaseline: count.nullable(),
  })
  .describe("Findings as rule, severity and count; never selectors or text.");

export const reportRunSchema = z
  .object({
    at: z.iso.datetime(),
    command: z.string().regex(/^[a-z][a-z-]{0,30}$/),
    mode: z.enum(reportModes).optional(),
    exitCode: z.number().int().min(0).max(255),
    verdict: z.enum(reportVerdicts).optional(),
    wallMs: ms,
    phases: z
      .object({
        build: ms.optional(),
        start: ms.optional(),
        capture: ms.optional(),
        probe: ms.optional(),
        checks: ms.optional(),
      })
      .optional(),
    /** Distinct states captured: a count, never their names. */
    states: count.optional(),
    /** Distinct viewports captured: a count; names are project-defined. */
    viewports: count.optional(),
    probe: z.object({ intended: count, executed: count }).optional(),
    /** One-minute load average per core at start; null where unavailable. */
    hostLoad: z.number().nonnegative().nullable(),
    findings: z.array(reportFindingSchema).max(100),
  })
  .describe(
    "One finished command: name, mode, exit code, verdict, timings, coverage counts, host load and finding counts.",
  );
export type ReportRun = z.infer<typeof reportRunSchema>;

export const reportCrashSchema = z
  .object({
    command: z
      .string()
      .regex(/^[a-z][a-z-]{0,30}$/)
      .optional(),
    errorClass: z.string().max(80),
    /** Frames inside the Idiom package only, each reduced to its file basename. */
    stack: z.array(z.string().max(200)).max(30),
  })
  .describe(
    "An unexpected error: its class and Idiom-only stack frames; never the message.",
  );
export type ReportCrash = z.infer<typeof reportCrashSchema>;

export const reportScorecardWeekSchema = z.object({
  week: z.string().regex(/^\d{4}-W\d{2}$/),
  idiom: count,
  director: count,
  total: count,
  directorShare: z.number().nullable(),
  accepted: count,
  rejected: count,
  acknowledged: count,
  n: count,
  rate: z.number().nullable(),
});

export const reportReplaySchema = z
  .object({
    at: z.iso.datetime(),
    idiomVersion: z.string().max(40),
    total: count,
    captured: count,
    caught: count,
    missed: count,
    needsCapability: count,
  })
  .describe(
    "One learn --replay result: when, on which Idiom version, and row counts; never the import's name or row text.",
  );
export type ReportReplay = z.infer<typeof reportReplaySchema>;

export const maintainerReportSchema = z.object({
  version: z.union([
    z.literal(1),
    z.literal(2),
    z.literal(MAINTAINER_REPORT_VERSION),
  ]),
  generatedAt: z.iso.datetime(),
  /** A random id written on consent: no name, path or remote. */
  project: z.object({ id: z.uuid() }),
  client: z
    .object({
      idiomVersion: z.string().max(40),
      interfaceVersion: z.number().int(),
      node: z.string().max(20),
      os: z.enum(["darwin", "linux", "win32", "other"]),
    })
    .describe("Idiom version, interface version, Node version, OS family."),
  runs: z.array(reportRunSchema).max(100),
  crash: reportCrashSchema.optional(),
  decisions: z
    .array(
      z.object({
        rule: ruleId,
        accepted: count,
        rejected: count,
      }),
    )
    .max(200)
    .optional()
    .describe("Decision totals per rule."),
  ratings: z
    .array(
      z.object({
        rule: ruleId,
        real: count,
        wrong: count,
        unsure: count,
      }),
    )
    .max(200)
    .optional()
    .describe(
      "Person ratings of findings as real, wrong and unsure totals per rule.",
    ),
  conditions: z
    .array(
      z.object({
        cause: z.enum(reportConditionCauses),
        runs: z.number().int(),
      }),
    )
    .max(50)
    .optional()
    .describe("Open unattended conditions as cause and run count."),
  misses: z
    .array(
      z.object({
        /** The only free text: what a person typed to describe a UI problem. */
        observation: z.string().max(500),
        coveringRule: ruleId.optional(),
        silence: z.enum(silenceReasons).optional(),
      }),
    )
    .max(50)
    .optional()
    .describe(
      "Misses recorded with idiom learn: observation, covering rule, silence reason.",
    ),
  scorecard: z
    .object({ weeks: z.array(reportScorecardWeekSchema).max(12) })
    .optional()
    .describe("Weekly, the idiom scorecard numbers."),
  replay: z
    .array(reportReplaySchema)
    .max(20)
    .optional()
    .describe(
      "The newest idiom learn --replay summary per import: counts and dates only.",
    ),
});
export type MaintainerReport = z.infer<typeof maintainerReportSchema>;

/** A rule id as the schema allows it, else `other`. */
export function reportRuleId(rule: string | undefined): string {
  if (rule === undefined) return "critique";
  return reportRuleIdPattern.test(rule) ? rule : "other";
}
