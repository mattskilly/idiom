import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { tupleCoordinateKey } from "../baseline/coordinate.js";
import { selectBaselineRecord } from "../baseline/resolve.js";
import {
  baselineDirectory,
  baselinePath,
  readBaselineFile,
} from "../baseline/store.js";
import { summarizeFinding } from "../baseline/summary.js";
import { renderAsk } from "../brief/ask.js";
import { renderBriefPlan } from "../brief/plan.js";
import { MAX_TRIAGE_REQUEST_BYTES } from "../brief/triage.js";
import { selectColorSchemes, selectViewports } from "../capture/resolve.js";
import type { CaptureDependencies } from "../capture/run.js";
import {
  approveAllCommand,
  approveCommand,
  approveRequest,
  checkedApprovalReason,
  listApprovalsCommand,
  removeAllApprovalsCommand,
  removeApprovalCommand,
  renderApprovalList,
  renderApprove,
  renderApproveAll,
  renderRemove,
  renderRemoveAll,
} from "../commands/approve.js";
import {
  advanceFailed,
  baselineAdvanceCommand,
  baselineRecordCommand,
  renderBaselineAdvance,
  renderBaselineRecord,
} from "../commands/baseline.js";
import {
  type BriefDependencies,
  briefAttachCommand,
  briefAttachJson,
  briefDecideCommand,
  briefDecideJson,
  briefExportCommand,
  briefExportJson,
  briefRecordJson,
  recordBriefInput,
  renderBriefAttach,
  renderBriefDecide,
  renderBriefExport,
  renderBriefLint,
  renderTriageRun,
  runBriefPlan,
  runBriefTriage,
  triageJson,
} from "../commands/brief.js";
import { type CheckSummary, checkWithReview } from "../commands/check.js";
import {
  checkChanged,
  renderChangedSelection,
} from "../commands/check-changed.js";
import { contextCommand } from "../commands/context.js";
import {
  coverageCommand,
  renderCoverage,
  stateCoverageCommand,
} from "../commands/coverage.js";
import { decideCommand } from "../commands/decide.js";
import { addDesignCommand } from "../commands/design.js";
import {
  changedDesignVerdict,
  checkDesignVerdict,
} from "../commands/design-verdict.js";
import { renderDoctorReport, runDoctor } from "../commands/doctor.js";
import {
  INIT_NEXT_LINE,
  initProject,
  initSummaryLines,
} from "../commands/init.js";
import {
  initValidate,
  initValidateProblem,
  renderInitValidate,
} from "../commands/init-validate.js";
import { type LearnDependencies, learnCommand } from "../commands/learn.js";
import { rulingCommand } from "../commands/ruling.js";
import { renderSweepSummary, sweepCommand } from "../commands/sweep.js";
import { verifyCommand } from "../commands/verify.js";
import { designCoverageLine } from "../coverage/design.js";
import { probeCoverageLines } from "../coverage/probe.js";
import { renderStateCoverage, stateCoverageLine } from "../coverage/states.js";
import { figmaToken } from "../design/figma/client.js";
import { isFigmaHost } from "../design/source.js";
import { IdiomError } from "../errors.js";
import {
  eligibleRecords,
  selectTargets,
  takeFixSnapshot,
} from "../fix/check.js";
import { planFromRun } from "../fix/from.js";
import { repairPrompt } from "../fix/prompt.js";
import type { GenerateFlow } from "../flows/generate.js";
import type { DesignVerdict } from "../interface/contracts.js";
import { findRepeatedLearning } from "../learn/repeat.js";
import { renderSilence } from "../learn/silence.js";
import { nextSteps } from "../next/index.js";
import { renderNext } from "../next/render.js";
import type { NextDependencies } from "../next/signals.js";
import {
  describeQuickCaptureFailures,
  QuickCaptureFailed,
  quickCaptureAdvice,
} from "../quick/failures.js";
import { interactionTail } from "../quick/interaction.js";
import { type QuickDependencies, runQuick } from "../quick/run.js";
import { withRecordNotes } from "../records/unknown.js";
import { claimKeptRun } from "../report/kept-runs.js";
import { loadRunTuples } from "../review/artifacts.js";
import type { CatalogFinding } from "../review/catalog.js";
import type { ReviewDependencies, ReviewRunResult } from "../review/run.js";
import { projectIssueSummary } from "../review/summary.js";
import {
  BRIEF_TRIAGE_MAX_QUESTIONS,
  briefSlugSchema,
  briefTriageIdSchema,
  ticketIdSchema,
} from "../schemas/brief.js";
import { type Finding, findingSchema } from "../schemas/finding.js";
import { collectSetupFacts } from "../setup/facts.js";
import { setupPrompt } from "../setup/prompt.js";
import { runSteer } from "../steer/run.js";
import { steerBlock } from "../steer/spec.js";
import { steerVerbs } from "../steer/types.js";
import {
  emitClusterTickets,
  renderClusterTicketsResult,
} from "../tickets/emit.js";
import { resolveTicketTarget } from "../tickets/target.js";
import {
  renderUpdateNotice,
  type UpdateNoticeSession,
} from "../update/notice.js";
import { loadProjectContext, validateProject } from "../validation.js";
import { IDIOM_VERSION } from "../version.js";
import { wiringFacts } from "../wiring/detect.js";
import {
  EvidenceStore,
  evidencePath,
  findingDetail,
  insideRoot,
  result,
  safeIdentifier,
} from "./evidence.js";
import type { Execution, ToolExecutionQueue } from "./execution.js";
import {
  isMcpToolName,
  type LearnToolData,
  type McpCheckEntry,
  type McpOutputData,
  mcpOutputSchemas,
} from "./outputs.js";

export type McpDependencies = {
  capture?: CaptureDependencies | undefined;
  quick?: QuickDependencies | undefined;
  /** Test seam: critique adapters and environment for sweep; capture still comes from `capture`. */
  review?: Omit<ReviewDependencies, "capture"> | undefined;
  /** Test seam: offline site-flow generation for idiom_init. */
  init?: { generateFlows?: GenerateFlow | undefined } | undefined;
  /** Test seam: the triage model call and clock for the brief tools. */
  brief?: BriefDependencies | undefined;
  /** Newer-version notice, delivered once per server session. */
  update?: UpdateNoticeSession | undefined;
  /** Test seam: the clock, browser and git topology for idiom_learn. */
  learn?: LearnDependencies | undefined;
  /** Test seam: the server probe, clock and git reader for idiom_next. */
  next?: NextDependencies | undefined;
};
const identifier = z
  .string()
  .trim()
  .min(1)
  .refine(safeIdentifier, "Use an identifier without path separators, . or ..");
const selection = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => !value.includes(","),
    "Supply exact names as separate array items",
  );
const list = <T extends z.ZodType<string>>(item: T) =>
  z
    .array(item)
    .min(1)
    .refine(
      (values) => new Set(values).size === values.length,
      "Lists must not contain duplicates",
    );
const relativePath = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => !isAbsolute(value) && !value.includes("\0"),
    "Use a path relative to the bound project root",
  );
const humanReason = z
  .string()
  .refine((value) => value.trim().length > 0, "Reason must not be blank")
  .describe("Human-supplied reason, preserved verbatim");
const httpUrl = z
  .url()
  .refine((value) => /^https?:\/\//i.test(value), "URL must use HTTP(S)");
const commitGuidance =
  "Commit the baseline file deliberately; record only after intentional changes, on clean committed HEAD.";
const reference = z.strictObject({
  id: identifier.describe(
    "Original finding ID returned by check, issue or fix-plan",
  ),
  runId: identifier.describe("Exact original source run ID"),
});

export function registerIdiomTools(
  server: McpServer,
  binding: string | (() => Promise<string>),
  queue: ToolExecutionQueue,
  dependencies: McpDependencies,
) {
  const bind = typeof binding === "string" ? async () => binding : binding;
  let root = typeof binding === "string" ? binding : "";
  let evidence = new EvidenceStore(root);
  const configured = { project: root };
  /** Rebinds before each call; evidence IDs belong to the project they came from. */
  const rebind = async () => {
    const next = await bind();
    if (next === root) return;
    root = next;
    evidence = new EvidenceStore(root);
    configured.project = root;
  };
  /**
   * An id to decide: a finding or group only a kept build run holds is
   * claimed first (renamed into this checkout's names, refused on a
   * conflict) and decided against that run.
   */
  const decisionTarget = async (id: string) => {
    let found = await evidence.lookup(id);
    const kept = await evidence.keptOrigin(found.run.runDirectory);
    if (kept === undefined) return { id, found, options: {} };
    const { renames, conflict } = await claimKeptRun({
      projectDirectory: root,
      runId: kept.runId,
      runDirectory: kept.runDirectory,
    });
    if (conflict !== undefined)
      throw new IdiomError(
        `run ${kept.runId} uses finding names this checkout gives to other findings, so it cannot be decided here${conflict.linked ? "; decide it from the primary checkout" : ""}`,
      );
    let target = id;
    if (renames.length > 0) {
      target = renames.find((item) => item.from === id)?.to ?? id;
      found = await evidence.reread(found.run.runDirectory, target);
    }
    const isGroup = found.run.groups.some((group) => group.id === target);
    return {
      id: target,
      found,
      options: {
        additionalReportRoots: [kept.container],
        ...(isGroup
          ? { groupRunDirectory: kept.runDirectory }
          : { occurrenceRunDirectory: kept.runDirectory }),
      },
    };
  };
  const capture = (execution: Execution) =>
    execution.capture(dependencies.capture);
  const review = (execution: Execution): ReviewDependencies => ({
    ...dependencies.review,
    capture: capture(execution),
  });
  /** Ticket destinations, including tracker-configured ones, stay in the bound project. */
  const ticketDestination = async (out: string | undefined) => {
    const { projectDirectory } = await loadProjectContext(configured);
    if (out !== undefined) await insideRoot(root, out, "Ticket directory");
    const target = await resolveTicketTarget({
      projectDirectory,
      out,
      cwd: root,
    });
    await insideRoot(
      projectDirectory,
      target.outputDirectory,
      "Ticket output directory",
    );
    return target;
  };
  function register<S extends z.ZodRawShape>(
    name: string,
    description: string,
    inputSchema: z.ZodObject<S>,
    readOnly: boolean,
    handler: (
      args: z.infer<z.ZodObject<S>>,
      execution: Execution,
    ) => Promise<CallToolResult>,
  ) {
    if (!isMcpToolName(name))
      throw new Error(
        `MCP tool ${name} has no declared output schema in src/mcp/outputs.ts`,
      );
    server.registerTool(
      name,
      {
        description,
        inputSchema,
        outputSchema: mcpOutputSchemas[name],
        annotations: {
          readOnlyHint: readOnly,
          destructiveHint: !readOnly,
          idempotentHint: readOnly,
          openWorldHint: !readOnly,
        },
      },
      (args, ctx) =>
        queue.run(ctx, async (execution) => {
          await rebind();
          // Stdout is the protocol channel; the note goes to stderr only.
          return withRecordNotes(
            () => handler(args, execution),
            (line) => process.stderr.write(`Idiom MCP: ${line}\n`),
          );
        }),
    );
  }
  /** Appends the session's update notice, once, as a line agents can relay. */
  async function withUpdateNotice(
    response: CallToolResult,
  ): Promise<CallToolResult> {
    const notice = await dependencies.update?.take(
      server.server.getClientVersion(),
    );
    if (notice === undefined) return response;
    return {
      ...response,
      content: [
        ...response.content,
        { type: "text", text: renderUpdateNotice(notice) },
      ],
      structuredContent: {
        ...(response.structuredContent as Record<string, unknown> | undefined),
        update: notice,
      },
    };
  }
  const record = (finding: Finding, runDirectory: string): CatalogFinding => ({
    finding,
    runId: basename(runDirectory),
    runDirectory,
    findingsPath: join(runDirectory, "findings.json"),
  });
  register(
    "idiom_quick",
    "Review a public page at an absolute HTTP(S) URL with zero configuration and no model. Returns ranked Top 5 issues, complete evidence IDs and absolute report paths; writes local reports, captures desktop/mobile in light/dark and safely probes controls once per page (first viewport, light; only GET/HEAD/OPTIONS requests leave the browser; destructive-looking controls are skipped). For configured flows or intended designs use idiom_check. For requested repairs use idiom_fix_plan, then idiom_verify.",
    z.strictObject({
      url: z
        .url()
        .refine((value) => /^https?:\/\//i.test(value), "URL must use HTTP(S)")
        .describe("Absolute URL to review"),
      viewports: list(z.enum(["desktop", "mobile"]))
        .optional()
        .describe(
          "Preset viewports; defaults to both desktop (1440x900) and mobile (390x844)",
        ),
      probe: z
        .boolean()
        .optional()
        .describe(
          "Run the safe interaction probe once per page at the first viewport in light; default true",
        ),
      probeBudgetMs: z
        .number()
        .int()
        .positive()
        .max(600000)
        .optional()
        .describe(
          "Per-page probe budget in ms, default 45000 (CLI --probe-budget)",
        ),
    }),
    false,
    async (args, execution) => {
      const output = await runQuick({
        urls: [args.url],
        viewports: args.viewports,
        probe: args.probe,
        probeBudgetMs: args.probeBudgetMs,
        project: root,
        literal: true,
        materializeAllDeterministic: true,
        dependencies: {
          ...dependencies.quick,
          ...execution.capture(dependencies.quick),
        },
      });
      // One failed tuple no longer discards the others' findings; the run
      // fails only when nothing captured (the CLI uses the same rule).
      if (output.counts.passed === 0)
        throw new QuickCaptureFailed(
          output.captureFailures,
          output.counts.total,
          output.reportPath,
        );
      const gaps =
        output.captureFailures.length === 0
          ? ""
          : `Coverage gaps: ${describeQuickCaptureFailures(output.captureFailures, output.counts.total)}. ${quickCaptureAdvice(output.captureFailures)} `;
      const findings = output.findings ?? [];
      const groups = output.groups ?? [];
      const issues = output.issues ?? [];
      evidence.remember({
        runDirectory: output.runDirectory,
        findings,
        groups,
        issues,
        quick: true,
      });
      const qualify = (id: string) =>
        `quick:${basename(output.runDirectory)}:${id}`;
      const details = findings.map((finding) =>
        findingDetail(record(finding, output.runDirectory), qualify),
      );
      const issueDetails = issues.map((issue) => ({
        ...issue,
        id: qualify(issue.id),
        groups: issue.groups.map(qualify),
        ...(issue.rootCause === undefined
          ? {}
          : {
              rootCause: {
                ...issue.rootCause,
                symptoms: issue.rootCause.symptoms.map((symptom) => ({
                  ...symptom,
                  group: qualify(symptom.group),
                  findings: symptom.findings.map((finding) => ({
                    ...finding,
                    id: qualify(finding.id),
                  })),
                })),
              },
            }),
        representative: details.find(
          (detail) =>
            groups.find((group) => group.id === issue.id)?.representative ===
            detail.finding.id,
        ),
      }));
      return result(
        `Quick review: ${findings.length} findings, ${issues.length} issues, ${interactionTail(output.interaction)}. Top ${Math.min(5, issues.length)} issues returned. ${gaps}Report: ${output.reportPath}`,
        {
          runId: basename(output.runDirectory),
          topIssues: issueDetails.slice(0, 5),
          issues: issueDetails,
          findings: details,
          counts: {
            findings: findings.length,
            issues: issues.length,
            groups: groups.length,
            captures: output.counts,
          },
          ...(output.checkCoverage === undefined
            ? {}
            : { checkCoverage: output.checkCoverage }),
          interaction: output.interaction,
          ...(output.captureFailures.length === 0
            ? {}
            : { captureFailures: output.captureFailures }),
          reports: {
            markdown: output.reportPath,
            html: output.htmlReportPath,
            findings: output.findingsPath,
          },
          runDirectory: output.runDirectory,
        } satisfies McpOutputData<"idiom_quick">,
      );
    },
  );
  async function projectCheckedRun(
    flowId: string,
    all: boolean,
    summary: CheckSummary,
    output: ReviewRunResult,
  ): Promise<{ text: string; data: McpOutputData<"idiom_check"> }> {
    const validated = await validateProject({
      ...configured,
      flow: flowId,
    });
    const flow = validated.flows[0]?.flow;
    if (!flow) throw new IdiomError(`Unknown flow ${flowId}`);
    const loaded = await loadRunTuples(validated, flow, output.runDirectory);
    const originals = findingSchema
      .array()
      .parse(JSON.parse(await readFile(output.findingsPath, "utf8")));
    // Baseline summaries contain exact new occurrences, rather than capped representatives.
    const live = summary.baseline
      ? (output.deterministicOccurrences ?? originals).filter((finding) =>
          summary.findings.some(
            (item) =>
              item.id === finding.id &&
              item.where === tupleCoordinateKey(finding),
          ),
        )
      : originals.filter((finding) =>
          summary.findings.some((item) => item.id === finding.id),
        );
    const summaries = new Map(
      live.map((finding) => {
        const summary = summarizeFinding(finding, output, root);
        return [
          finding.id,
          {
            ...summary,
            ...(summary.screenshot === undefined
              ? {}
              : { screenshot: resolve(root, summary.screenshot) }),
          },
        ];
      }),
    );
    const projection = projectIssueSummary({
      findings: live,
      groups: summary.baseline ? [] : output.groups,
      summaries,
      primaryActionSelectors: output.primaryActionSelectors,
    });
    const details = originals.map((finding) =>
      findingDetail(record(finding, output.runDirectory)),
    );
    const issues = projection.issues.map((issue) => ({
      ...issue,
      representative: details.find((detail) =>
        projection.groups
          .find((group) => group.id === issue.id)
          ?.members.some((member) => member.id === detail.id),
      ),
    }));
    evidence.remember({
      runDirectory: output.runDirectory,
      findings: originals,
      groups: output.groups,
      issues: projection.issues,
      quick: false,
    });
    const questions = summary.designSystemQuestions ?? [];
    const designText = summary.coverage?.designCoverage
      ? `Design: ${designCoverageLine(summary.coverage.designCoverage)}. `
      : "";
    const probeLines = summary.coverage?.probeCoverage
      ? probeCoverageLines(
          summary.coverage.probeCoverage,
          summary.coverage.stateLabels,
        )
      : undefined;
    const probeText = probeLines
      ? `${[
          ...(probeLines.line === undefined ? [] : [probeLines.line]),
          probeLines.header,
          ...probeLines.states,
          ...(probeLines.warning
            ? [`Probe warning: ${probeLines.warning}`]
            : []),
        ].join(" ")} `
      : "";
    return {
      text: `Check ${flowId}: ${(summary.coverage?.runDiagnostics ?? []).join(" ")} ${loaded.tuples.filter((tuple) => tuple.failure).length} failed captures. ${summary.findings.length} new/live occurrences, ${issues.length} issues; ${summary.preExisting ?? 0} pre-existing, ${summary.fixed?.length ?? 0} fixed${(summary.acknowledgedFindings?.length ?? 0) === 0 ? "" : `, ${summary.acknowledgedFindings?.length} acknowledged (not counted)`}. ${(summary.acknowledgementLapses ?? []).map((lapse) => `${lapse.message} `).join("")}${summary.baselineRecorded ? "Automatically recorded the initial baseline; commit its file. " : ""}${questions.length === 0 ? "" : `Design system questions (${questions.length}), held instead of findings; answer with idiom_decide add-step|drift: ${questions.map((question) => `${question.id} — ${question.question}`).join(" ")} `}${designText}${probeText}${summary.baselineNotRecorded ? `${summary.baselineNotRecorded.message} ` : ""}${summary.captureFailures?.length ? `Coverage gaps: ${summary.captureFailures.map((tuple) => `${tuple.state}/${tuple.viewport}/${tuple.colorScheme}: ${tuple.message}`).join("; ")}. ` : ""}Report: ${summary.reportPath}`,
      data: {
        flow: flowId,
        ...(summary.captureFailures
          ? { captureFailures: summary.captureFailures }
          : {}),
        ...(summary.baselineNotRecorded
          ? { baselineNotRecorded: summary.baselineNotRecorded }
          : {}),
        ...(summary.verdict
          ? { verdict: summary.verdict, timedOutTuples: summary.timedOutTuples }
          : {}),
        ...(questions.length === 0 ? {} : { designSystemQuestions: questions }),
        runId: basename(output.runDirectory),
        topIssues: issues.slice(0, 5),
        ...(all ? { issues, findings: details } : {}),
        groups: projection.groups,
        verificationReferences: details.map(
          (detail) => detail.verificationReference,
        ),
        counts: {
          new: summary.findings.length,
          fixed: summary.fixed?.length ?? 0,
          preExisting: summary.preExisting ?? 0,
          acknowledged: summary.acknowledgedFindings?.length ?? 0,
          findings: originals.length,
          groups: output.groups.length,
          issues: issues.length,
          blocking: summary.blocking,
          captures: {
            total: loaded.tuples.length,
            failed: loaded.tuples.filter((tuple) => tuple.failure !== undefined)
              .length,
          },
        },
        baseline: summary.baseline ?? {
          applied: false,
          reason: summary.baselineNotApplied ?? "all=true: full live findings",
        },
        baselineRecorded: summary.baselineRecorded,
        ...(summary.acknowledgedFindings === undefined ||
        summary.acknowledgedFindings.length === 0
          ? {}
          : { acknowledgedFindings: summary.acknowledgedFindings }),
        ...(summary.acknowledgementLapses === undefined ||
        summary.acknowledgementLapses.length === 0
          ? {}
          : { acknowledgementLapses: summary.acknowledgementLapses }),
        newFindings: live.map((finding) =>
          findingDetail(record(finding, output.runDirectory)),
        ),
        preExistingFindings: summary.preExistingFindings?.map((item) => ({
          ...item,
          ...(item.screenshot === undefined
            ? {}
            : { screenshot: resolve(root, item.screenshot) }),
        })),
        fixed: summary.fixed,
        interactionContract: summary.interactionContract,
        coverage: summary.coverage,
        ...(summary.checkCoverage === undefined
          ? {}
          : { checkCoverage: summary.checkCoverage }),
        reports: {
          markdown: output.reportPath,
          html: output.htmlReportPath,
          findings: output.findingsPath,
        },
      },
    };
  }
  register(
    "idiom_check",
    "Capture a configured flow, run deterministic UI checks and compare declared intended designs (HTML, Figma, images or live sites). Returns ranked Top 5 issues with selectors, measurements, fix instructions, crops, counts and baseline new/fixed/pre-existing comparison. all=true reviews every live finding without recording/comparing a baseline. Attach references with idiom_design_add; a human chooses between conflicting references with idiom_choose. For requested repairs use idiom_fix_plan, then idiom_verify.",
    z.strictObject({
      flow: identifier
        .optional()
        .describe("Configured flow manifest ID; optional with changed"),
      changed: z
        .union([z.literal(true), z.string().trim().min(1)])
        .optional()
        .describe(
          "Select states affected by Git changes; true uses the default merge base, a string names a base",
        ),
      states: list(selection)
        .optional()
        .describe("Exact configured state IDs; omitted means every state"),
      viewports: list(selection)
        .optional()
        .describe(
          "Exact configured viewport names; omitted means every flow viewport",
        ),
      all: z
        .boolean()
        .default(false)
        .describe(
          "Return full live findings and bypass baseline bootstrap/comparison",
        ),
      isolatedRegistry: z
        .boolean()
        .optional()
        .describe(
          "Ignore the primary checkout's finding names (throwaway worktrees); defaults to findingNames.isolatedRegistry",
        ),
    }),
    false,
    async (args, execution) => {
      if (args.changed !== undefined) {
        const changed = await checkChanged({
          ...configured,
          flow: args.flow,
          changed: args.changed,
          all: args.all,
          isolatedRegistry: args.isolatedRegistry,
          scope: {
            states: args.states?.join(","),
            viewports: args.viewports?.join(","),
          },
          materializeAllDeterministic: true,
          dependencies: review(execution),
        });
        const checks: McpCheckEntry[] = [];
        for (const entry of changed.checks) {
          execution.signal.throwIfAborted();
          if (entry.status === "not-checked") checks.push(entry);
          else {
            const projected = await projectCheckedRun(
              entry.flow,
              args.all,
              entry.summary,
              entry.review,
            );
            // projected.data.flow is entry.flow; dropping it keeps the type exact.
            const { flow: _flow, ...data } = projected.data;
            checks.push({ flow: entry.flow, status: entry.status, ...data });
          }
        }
        return withUpdateNotice(
          result(renderChangedSelection(changed), {
            ...(changed.checks.some(
              (entry) =>
                entry.status === "checked" &&
                entry.summary.verdict === "deferred",
            )
              ? {
                  verdict: "deferred",
                  timedOutTuples: changed.checks.flatMap((entry) =>
                    entry.status === "checked"
                      ? (entry.summary.timedOutTuples ?? []).map((tuple) => ({
                          flow: entry.flow,
                          ...tuple,
                        }))
                      : [],
                  ),
                }
              : {}),
            selection: changed.selection,
            checkedStates: changed.checkedStates,
            checks,
          } satisfies McpOutputData<"idiom_check">),
        );
      }
      if (!args.flow)
        throw new IdiomError("flow is required unless changed is supplied");
      const { summary, review: output } = await checkWithReview({
        ...configured,
        flow: args.flow,
        all: args.all,
        isolatedRegistry: args.isolatedRegistry,
        scope: {
          states: args.states?.join(","),
          viewports: args.viewports?.join(","),
        },
        materializeAllDeterministic: true,
        recordAgentCheck: true,
        dependencies: review(execution),
      });
      const projected = await projectCheckedRun(
        args.flow,
        args.all,
        summary,
        output,
      );
      return withUpdateNotice(result(projected.text, projected.data));
    },
  );
  register(
    "idiom_verdict",
    "Prove UI another skill or agent just produced: capture it, run every deterministic check and return the versioned design verdict — pass, fail, unjudged or not-covered — with stable rule ids, elements, measurements, fixed-when conditions and absolute evidence paths. Pass url alone for any public page with zero configuration (a DESIGN.md in the bound directory supplies tokens), or changed and/or flow in a configured project. failOn (default major) sets what blocks.",
    z.strictObject({
      url: httpUrl
        .optional()
        .describe("Absolute HTTP(S) URL to judge with zero configuration"),
      flow: identifier
        .optional()
        .describe("Configured flow manifest ID; optional with changed"),
      changed: z
        .union([z.literal(true), z.string().trim().min(1)])
        .optional()
        .describe(
          "Judge the states affected by Git changes; true uses the default merge base, a string names a base",
        ),
      failOn: z
        .enum(["blocker", "major", "minor", "never"])
        .optional()
        .describe(
          "Lowest severity that blocks, default major (configured projects only)",
        ),
    }),
    false,
    async (args, execution) => {
      const forms =
        "pass { url } for a public page, or { changed } and/or { flow } in a configured project";
      if (
        args.url !== undefined &&
        (args.flow !== undefined || args.changed !== undefined)
      )
        throw new IdiomError(
          `url cannot be combined with flow or changed; ${forms}`,
        );
      if (
        args.url === undefined &&
        args.flow === undefined &&
        args.changed === undefined
      )
        throw new IdiomError(`Nothing to judge; ${forms}`);
      if (args.url !== undefined && args.failOn !== undefined)
        throw new IdiomError(
          "failOn applies to configured projects; a url verdict always blocks at major",
        );
      const options = {
        failOn: args.failOn ?? ("major" as const),
        base: process.cwd(),
      };
      let verdict: DesignVerdict;
      if (args.url !== undefined) {
        const output = await runQuick({
          urls: [args.url],
          project: root,
          literal: true,
          materializeAllDeterministic: true,
          dependencies: {
            ...dependencies.quick,
            ...execution.capture(dependencies.quick),
          },
        });
        if (output.counts.passed === 0)
          throw new QuickCaptureFailed(
            output.captureFailures,
            output.counts.total,
            output.reportPath,
          );
        verdict = output.designVerdict;
      } else if (args.changed !== undefined) {
        const changed = await checkChanged({
          ...configured,
          flow: args.flow,
          changed: args.changed,
          materializeAllDeterministic: true,
          dependencies: review(execution),
        });
        verdict = changedDesignVerdict(changed, options);
      } else {
        const { summary } = await checkWithReview({
          ...configured,
          flow: args.flow as string,
          materializeAllDeterministic: true,
          recordAgentCheck: true,
          dependencies: review(execution),
        });
        verdict = checkDesignVerdict(summary, options);
      }
      return withUpdateNotice(
        result(
          `Design verdict: ${verdict.status.toUpperCase()} — ${verdict.blocking} blocking of ${verdict.findings.length} finding(s)${verdict.reason === undefined ? "" : `; ${verdict.reason}`}`,
          verdict satisfies McpOutputData<"idiom_verdict">,
        ),
      );
    },
  );
  register(
    "idiom_issue",
    "Read full original evidence for a returned finding, group or issue ID. Includes members and sibling groups, selectors, measurements, repair instructions and the representative PNG crop as image content; performs no capture.",
    z.strictObject({
      id: identifier.describe(
        "Opaque finding/group/issue ID from a tool or project catalog",
      ),
    }),
    true,
    async ({ id }) => evidence.issue(id),
  );
  register(
    "idiom_fix_plan",
    "Capture a full flow and hand the calling agent the exact idiom fix repair prompt and selected original finding records; or, with `from`, plan from a stored run (flow review, quick or live Playwright) with no capture. Excludes rejected work; never launches a repair agent or records a decision. Edit source yourself, then verify as the returned next says: idiom_verify with its arguments for a flow run.",
    z
      .strictObject({
        flow: identifier.optional().describe("Configured flow ID"),
        from: identifier
          .optional()
          .describe(
            "A stored run ID (.idiom/reports or idiom-quick-reports) to plan from instead of capturing",
          ),
        top: z
          .number()
          .int()
          .positive()
          .default(5)
          .describe("Maximum finding assignments, in idiom fix order"),
      })
      .refine(
        (args) => (args.flow === undefined) !== (args.from === undefined),
        "Provide flow or from, not both",
      ),
    false,
    async ({ flow, from, top }, execution) => {
      if (from !== undefined) {
        const plan = await planFromRun({ ...configured, runId: from, top });
        // Its evidence stays readable by id, even from a kept build run.
        if (plan.kind !== "quick")
          await evidence.rememberRun(plan.runDirectory).catch(() => undefined);
        return result(
          plan.selected.length
            ? `Repair plan from run ${plan.runId}: ${plan.selected.length} finding assignments. Edit application source, then verify as next says.`
            : `Run ${plan.runId}: no eligible repair assignments.`,
          {
            prompt: plan.prompt,
            records: plan.selected.map((entry) => findingDetail(entry)),
            findings: plan.selected.map((entry) => entry.finding),
            verificationReferences: plan.references,
            sourceRun: plan.runId,
            runDirectory: plan.runDirectory,
            reports: plan.reports,
            next: plan.next,
            source: { kind: plan.kind },
            ...(plan.coverage === undefined ? {} : { coverage: plan.coverage }),
          } satisfies McpOutputData<"idiom_fix_plan">,
        );
      }
      const configuredFlow = flow as string;
      const snapshot = await takeFixSnapshot({
        ...configured,
        flow: configuredFlow,
        dependencies: review(execution),
      });
      execution.signal.throwIfAborted();
      const eligible = await eligibleRecords(snapshot);
      const selected = selectTargets(snapshot, eligible, top);
      const prompt = await repairPrompt(snapshot, selected, eligible);
      const references = selected.map((entry) => ({
        id: entry.finding.id,
        runId: entry.runId,
      }));
      const sourceRun = basename(snapshot.runDirectory);
      return result(
        selected.length
          ? `Repair plan: ${selected.length} finding assignments. Edit application source, then call idiom_verify.`
          : "Clean snapshot: no eligible repair assignments.",
        {
          prompt,
          records: selected.map((entry) => findingDetail(entry)),
          findings: selected.map((entry) => entry.finding),
          verificationReferences: references,
          sourceRun,
          runDirectory: snapshot.runDirectory,
          reports: {
            markdown: snapshot.summary.reportPath,
            findings: join(snapshot.runDirectory, "findings.json"),
            html: join(snapshot.runDirectory, "report.html"),
          },
          next: references.length
            ? {
                tool: "idiom_verify",
                arguments: { flow: configuredFlow, findings: references },
                sourceRun,
              }
            : null,
        } satisfies McpOutputData<"idiom_fix_plan">,
      );
    },
  );
  register(
    "idiom_steer",
    "Plan a bolder, quieter, denser, airier or more polished flow inside the project's own system: capture the full flow, then step heading size, weight and neutral text colour or authored spacing one step along the declared scales (in-use values only where nothing is declared). Never adds a value the system lacks; at the end of a scale it says there is no further step and returns no plan. Apply the plan yourself, then call idiom_verify with the returned arguments.",
    z.strictObject({
      verb: z
        .enum(steerVerbs)
        .describe("bolder, quieter, denser, airier or polish"),
      flow: identifier
        .optional()
        .describe(
          "Configured flow ID (default: the only flow, or the one with the route)",
        ),
      target: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe(
          "A route (/pricing) or one simple selector (.card, #hero, nav); default: the whole flow",
        ),
    }),
    false,
    async ({ verb, flow, target }, execution) => {
      const steered = await runSteer({
        ...configured,
        verb,
        flow,
        target,
        dependencies: { review: review(execution) },
      });
      execution.signal.throwIfAborted();
      return result(
        steered.markdown === undefined
          ? steered.message
          : `Steer ${verb}: ${steered.changes.length} change(s) inside the system. Apply the plan, then call idiom_verify with the returned arguments.`,
        {
          verb,
          flow: steered.flow,
          ...(steered.target === undefined ? {} : { target: steered.target }),
          sourceRun: steered.run,
          runDirectory: steered.runDirectory,
          plan: steered.markdown ?? "",
          changes: steered.changes,
          exhausted: steered.exhausted,
          planPath: steered.planPath ?? null,
          next:
            steered.markdown === undefined
              ? null
              : {
                  tool: "idiom_verify",
                  arguments: {
                    flow: steered.flow,
                    steer: {
                      verb,
                      runId: steered.run,
                      ...(steered.target === undefined
                        ? {}
                        : { target: steered.target }),
                    },
                  },
                },
        } satisfies McpOutputData<"idiom_steer">,
      );
    },
  );
  register(
    "idiom_verify",
    "Prove original findings fixed, or a steer plan applied, using two calibrated full-flow captures pinned to their source run. Reports each fixed/reproduced/unverifiable verdict, a steer's direction and off-system values, and all introduced deterministic findings, including minor regressions outside the target state. Requires complete successful original coverage; quick evidence is unsupported.",
    z
      .strictObject({
        flow: identifier.describe(
          "Same configured flow as the original evidence",
        ),
        findings: z
          .array(reference)
          .min(1)
          .refine(
            (refs) =>
              new Set(refs.map((ref) => `${ref.runId}:${ref.id}`)).size ===
              refs.length,
            "Duplicate verification references",
          )
          .optional()
          .describe(
            "Unmodified verification references from check, issue or fix-plan, all from one source run",
          ),
        steer: z
          .strictObject({
            verb: z.enum(steerVerbs),
            runId: identifier.describe("The sourceRun idiom_steer returned"),
            target: z.string().trim().min(1).optional(),
          })
          .optional()
          .describe("The steer arguments idiom_steer returned in next"),
      })
      .refine(
        (args) => args.findings !== undefined || args.steer !== undefined,
        "Provide findings, steer, or both",
      ),
    false,
    async ({ flow, findings, steer }, execution) => {
      const source =
        findings === undefined
          ? undefined
          : await evidence.source(flow, findings);
      if (
        steer !== undefined &&
        source !== undefined &&
        source.runId !== steer.runId
      )
        throw new IdiomError(
          "Steer and finding references must name the same source run.",
        );
      // `source` already checked the run; a steer-only call checks it once here.
      const run =
        source ??
        (await evidence.sourceRun(flow, (steer as { runId: string }).runId));
      const temporary = await mkdtemp(join(tmpdir(), "idiom-mcp-verify-"));
      try {
        const spec = join(temporary, "findings.md");
        await writeFile(
          spec,
          [
            ...(source?.findings ?? []).map(
              (finding) =>
                `\`\`\`idiom:finding\n${JSON.stringify(finding)}\n\`\`\``,
            ),
            ...(steer === undefined
              ? []
              : [
                  steerBlock({
                    verb: steer.verb,
                    flow,
                    target: steer.target,
                    run: steer.runId,
                  }),
                ]),
          ].join("\n\n"),
        );
        const output = await verifyCommand({
          ...configured,
          flow,
          spec,
          against: run.runDirectory,
          fullFlow: true,
          dependencies: { capture: capture(execution) },
        });
        const regressionFree =
          output.newFindings === undefined
            ? null
            : output.newFindings.length === 0;
        const success = output.passed && regressionFree === true;
        const steerLine =
          output.steer === undefined
            ? ""
            : ` Steer ${output.steer.verb}: direction ${output.steer.direction.met ? "met" : "not met"}; ${output.steer.offSystem.length} off-system value(s).`;
        return result(
          `Verification ${success ? "passed" : "failed"}: ${output.verdicts?.filter((verdict) => verdict.status === "fixed").length ?? 0}/${findings?.length ?? 0} fixed; ${output.newFindings?.length ?? "unknown"} introduced findings.${steerLine} ${(output.verdicts ?? []).map((v) => `${v.finding.id}: acceptance ${v.acceptance.status} — ${v.acceptance.reason}`).join("; ")} Report: ${output.reportPath}`,
          { ...output, sourceRun: run.runId, regressionFree, success },
        );
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    },
  );
  register(
    "idiom_context",
    "Read the bounded project design brief before building UI: tokens, scales, rules/design law, craft checks, prohibitions and accepted work, ending with the Idiom design floor. Follow it in order: project law, then decisions, then the floor where the project is silent. Read-only; no browser or model.",
    z.strictObject({}),
    true,
    async () => {
      const brief = await contextCommand(configured);
      return result(brief, {
        brief,
      } satisfies McpOutputData<"idiom_context">);
    },
  );
  register(
    "idiom_flows",
    "List validated configured flows with their titles, ordered states, viewports and color schemes. If no manifests exist, suggests idiom_init with flows:true. Every configured tool validates first; validation errors return as tool errors. Read-only; no browser or model.",
    z.strictObject({}),
    true,
    async () => {
      const context = await loadProjectContext(configured);
      const entries = await readdir(
        join(context.projectDirectory, ".idiom", "flows"),
      ).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
      if (!entries.some((name) => name.endsWith(".json")))
        return result(
          "No flows configured. Call idiom_init with flows:true (or run idiom init --flows).",
          {
            flows: [],
            guidance:
              "Call idiom_init with flows:true (or run idiom init --flows)",
          } satisfies McpOutputData<"idiom_flows">,
        );
      const validated = await validateProject(configured);
      const flows = validated.flows
        .map(({ flow }) => ({
          id: flow.id,
          title: flow.title,
          states: flow.states.map((state) => ({
            id: state.id,
            description: state.description,
          })),
          viewports: selectViewports(validated.project, flow),
          colorSchemes: selectColorSchemes(validated.project, flow),
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
      return result(
        `${flows.length} configured flows: ${flows.map((flow) => flow.id).join(", ")}`,
        { flows } satisfies McpOutputData<"idiom_flows">,
      );
    },
  );
  register(
    "idiom_decide",
    "Record an explicit human accept/reject judgment with a reason for one canonical finding or exactly one durable group's members. accept requires the human's reason, at least 12 characters, in their words. Writes the project decision log with instance scope and agent execution attribution (mcp), including relayed human answers; never accepts siblings implicitly, changes Git or repairs source. Quick-only evidence cannot receive project decisions. acknowledge marks one finding as a real problem tracked elsewhere under reference (a ticket id or URL; reason is recorded as its note, until an optional last YYYY-MM-DD day): it stays in reports but stops counting toward fail-on and as new until it lapses (unacknowledge, until passes, its local tracker ticket reaches done, or its evidence changes materially). For a design system question (a ruling-N id from idiom_check), add-step records the value as a token step for its context in the design file (token optional, defaults to the suggestion) and drift keeps reporting it as one grouped issue; skip by not answering.",
    z.strictObject({
      id: identifier.describe(
        "Canonical finding or group ID, or a design system question's ruling-N",
      ),
      decision: z
        .enum([
          "accept",
          "reject",
          "acknowledge",
          "unacknowledge",
          "add-step",
          "drift",
        ])
        .describe(
          "Explicit human judgment: accept/reject a finding, acknowledge/unacknowledge one tracked elsewhere, add-step/drift a design system question",
        ),
      reference: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe(
          "acknowledge only: where the finding is tracked (a ticket id or URL)",
        ),
      until: z
        .string()
        .optional()
        .describe(
          "acknowledge only: the last day (YYYY-MM-DD) the acknowledgement holds",
        ),
      token: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe("add-step only: token name; defaults to the suggestion"),
      reason: humanReason,
    }),
    false,
    async ({ id, decision, token, reference, until, reason }) => {
      const scaleAnswer = decision === "add-step" || decision === "drift";
      const acknowledging =
        decision === "acknowledge" || decision === "unacknowledge";
      if (decision === "acknowledge" && reference === undefined)
        throw new IdiomError("acknowledge requires a reference");
      if (decision !== "acknowledge" && reference !== undefined)
        throw new IdiomError("reference is only used with acknowledge");
      if (decision !== "acknowledge" && until !== undefined)
        throw new IdiomError("until is only used with acknowledge");
      if (/^ruling-[1-9]\d*$/.test(id)) {
        if (!scaleAnswer)
          throw new IdiomError(
            `${id} is a design system question; answer it with add-step or drift`,
          );
        const output = await rulingCommand({
          ...configured,
          decision: id,
          addStep: decision === "add-step",
          drift: decision === "drift",
          ...(token === undefined ? {} : { token }),
          reason,
          // Preserve the relayed answer; execution through MCP is attributed to the agent.
          dependencies: { confirm: async () => true },
        });
        return result(
          `Recorded ${id} (${decision}${output.resolution?.scale?.token === undefined ? "" : ` \`${output.resolution.scale.token}\``}) in ${output.path}`,
          output,
        );
      }
      if (scaleAnswer)
        throw new IdiomError(
          `${decision} answers a design system question (ruling-N); use accept or reject for ${id}`,
        );
      if (token !== undefined)
        throw new IdiomError("token is only used with add-step");
      if (id.startsWith("quick:"))
        throw new IdiomError(
          "Quick-only evidence cannot record project decisions. Initialize a flow and run idiom_check first.",
        );
      const target = await decisionTarget(id);
      const { found } = target;
      const isGroup = found.run.groups.some((group) => group.id === target.id);
      if (acknowledging) {
        if (isGroup)
          throw new IdiomError(
            `${decision} applies to one finding, not a group; pass a finding id`,
          );
        const output = await decideCommand({
          source: "mcp",
          ...configured,
          ...target.options,
          finding: found.representative.id,
          ...(decision === "acknowledge"
            ? {
                ack: reference,
                note: reason,
                ...(until === undefined ? {} : { until }),
              }
            : { unack: true }),
          preserveReason: true,
        });
        const recorded = output.acknowledgement;
        return result(
          decision === "acknowledge"
            ? `Acknowledged ${recorded?.findingId} for ${recorded?.reference}${recorded?.until === undefined ? "" : ` until ${recorded.until}`}. It stays in reports and no longer counts toward fail-on or as new. Decision log: ${output.path}`
            : `Removed the acknowledgement on ${recorded?.findingId} (${recorded?.reference}); it counts again. Decision log: ${output.path}`,
          output,
        );
      }
      const output = await decideCommand({
        source: "mcp",
        ...configured,
        ...target.options,
        ...(isGroup
          ? { group: target.id }
          : { finding: found.representative.id }),
        accept: decision === "accept",
        reject: decision === "reject",
        ...(decision === "reject" ? { scope: "instance" as const } : {}),
        reason,
        preserveReason: true,
        reasonField: "reason",
      });
      return result(
        `Recorded ${output.accepted} accepted, ${output.rejected} rejected. Decision log: ${output.path}`,
        output,
      );
    },
  );
  register(
    "idiom_init",
    "Scaffold PRODUCT.md, DESIGN.md and .idiom in the bound project root without data loss, non-interactively (never overwrites changed files, never applies wiring; returns the detected wiring plan). flows:true also generates a site flow from filesystem and running local routes. Returns files created/replaced/unchanged/preserved and next steps.",
    z.strictObject({
      flows: z
        .boolean()
        .default(false)
        .describe(
          "Generate .idiom/flows/site.json from filesystem and running local routes",
        ),
      surface: identifier
        .optional()
        .describe("Project surface for the generated site flow"),
    }),
    false,
    async ({ flows, surface }) => {
      // The default writer is process.stdout, which belongs to the protocol.
      const notes: string[] = [];
      const output = await initProject({
        project: root,
        cwd: root,
        yes: true,
        flows,
        surface,
        generateFlows: dependencies.init?.generateFlows,
        // MCP's yes means "no prompts", never consent to wiring.
        wiringApplication: "report-only",
        confirm: async () => false,
        write: (message) => {
          notes.push(message.trimEnd());
        },
      });
      const generated =
        "stateCount" in output.flows && output.flows.content !== undefined;
      const nextSteps = [
        "Call idiom_setup_prompt and follow it to finish setup.",
        "Fill PRODUCT.md and DESIGN.md with the human, then call idiom_context.",
        ...(generated
          ? ["Call idiom_flows, then idiom_check with flow site."]
          : [
              "Author a flow in .idiom/flows, or call idiom_init with flows:true while the app is running, then call idiom_flows.",
            ]),
        ...(output.systemLearning.kind === "available-noninteractive"
          ? [
              "Design-token sources detected: run idiom system --learn (CLI-only) to preview and confirm learned rules.",
            ]
          : []),
        ...(output.autobuild.kind === "available-noninteractive"
          ? [
              "Autobuild detected: run idiom init interactively, or idiom init --wire --yes (CLI-only), to review or apply verification wiring.",
            ]
          : []),
        ...(output.wiring?.proposals.some(
          (row) => row.disposition === "create" || row.disposition === "update",
        )
          ? [
              "Wiring is available (see wiring): ask the human, then have them run idiom init --wire in a terminal (CLI-only) to review and apply it.",
            ]
          : []),
      ];
      const lines = initSummaryLines(output).map((line) =>
        line === INIT_NEXT_LINE
          ? "Next: idiom_ready — setup is done when it reports ready (idiom_setup_prompt has the full setup procedure)"
          : line,
      );
      const flowOutcome =
        "stateCount" in output.flows
          ? (({ content: _content, ...rest }) => rest)(output.flows)
          : output.flows;
      return result([...notes, ...lines].join("\n"), {
        projectDirectory: output.projectDirectory,
        created: output.created,
        replaced: output.replaced,
        unchanged: output.unchanged,
        skipped: output.skipped,
        autobuild: output.autobuild,
        ...(output.skillUpgrade ? { skills: output.skillUpgrade.skills } : {}),
        briefInstruction: output.briefInstruction,
        ...(output.wiring
          ? {
              wiring: {
                ...wiringFacts(output.wiring.detection),
                proposals: output.wiring.proposals.map(
                  ({ preview: _preview, ...row }) => row,
                ),
              },
            }
          : {}),
        systemLearning: output.systemLearning,
        flows: flowOutcome,
        notes,
        nextSteps,
      } satisfies McpOutputData<"idiom_init">);
    },
  );
  register(
    "idiom_setup_prompt",
    "The versioned, repository-aware setup prompt `idiom init` hands to a coding agent: server command/port/readyUrl, seed data and test accounts from repo fixtures only, routes, a first 3–8-state flow, PRODUCT.md and DESIGN.md, ending at idiom_ready. Follow it in this session. Read-only.",
    z.strictObject({}),
    true,
    async () => {
      const facts = await collectSetupFacts(root);
      const prompt = setupPrompt(facts);
      return result(prompt, {
        version: IDIOM_VERSION,
        prompt,
        facts: { ...facts, projectDirectory: root },
      });
    },
  );
  register(
    "idiom_next",
    "Call this when unsure what to do next. Reads the project's state (project, flows, local dev server, git changes, newest report and its open findings, baselines, unattended conditions) and recommends two or three Idiom commands, each with a one-line reason. Runs none of them and writes nothing; works before init too.",
    z.strictObject({}),
    true,
    async () => {
      const report = await nextSteps({
        project: root,
        cwd: root,
        dependencies: dependencies.next,
      });
      return result(renderNext(report).join("\n"), report);
    },
  );
  register(
    "idiom_ready",
    "Return the same verdict as idiom init --validate: validate every flow, then boot the first (or named) flow's server once. Reports ready, or the first problem and its fix; setup is done only when ready is true. Not-ready is a result, not a tool error. Runs project commands; creates nothing.",
    z.strictObject({
      flow: identifier
        .optional()
        .describe("Configured flow ID to boot; defaults to the first flow"),
    }),
    false,
    async ({ flow }, execution) => {
      const dependencies = capture(execution);
      const report = await initValidate({
        project: root,
        cwd: root,
        flow,
        signal: execution.signal,
        dependencies: {
          process: dependencies.process,
          inheritedEnvironment: dependencies.inheritedEnvironment,
        },
      });
      const problem = initValidateProblem(report);
      const lines = renderInitValidate(report);
      if (problem !== undefined)
        lines.push(problem.headline, `Fix: ${problem.hint}`);
      return result(
        lines.join("\n"),
        problem === undefined ? report : { ...report, problem },
      );
    },
  );
  register(
    "idiom_design_add",
    "Attach an intended design to an authored state in a flow manifest: a local HTML file/directory or PNG/JPEG/WebP image inside the bound root, a prototype URL, or a Figma frame URL. Writes only the flow manifest. Figma frames need FIGMA_TOKEN in the MCP server's environment; no argument accepts credentials.",
    z.strictObject({
      state: identifier.describe("Authored state ID"),
      source: z
        .string()
        .trim()
        .min(1)
        .describe(
          "HTTP(S) URL, Figma frame URL with node-id, or a path relative to the bound root",
        ),
      flow: identifier
        .optional()
        .describe("Disambiguate the state across flow manifests"),
      name: identifier
        .optional()
        .describe(
          "Add or replace a named reference, keeping the state's other references",
        ),
      viewport: selection
        .optional()
        .describe("Compare this reference only at this project viewport"),
    }),
    false,
    async (args) => {
      const figma = isFigmaHost(args.source);
      if (!/^https?:/i.test(args.source))
        await insideRoot(root, args.source, "Design source");
      if (figma)
        try {
          figmaToken();
        } catch (error) {
          throw new IdiomError(
            `${error instanceof Error ? error.message : String(error)} Set FIGMA_TOKEN in the MCP server's environment (the client config's env) and restart the server.`,
          );
        }
      const output = await addDesignCommand({
        ...args,
        project: root,
        cwd: root,
      });
      return result(
        `${output.changed ? "Set" : "Kept"} design for ${args.state}: ${output.source} (${output.file})`,
        { ...output, figma },
      );
    },
  );
  register(
    "idiom_choose",
    "Record a human's choice between disagreeing intended-design references for one idiom:design-decision finding. A human must name the intended reference and supply the reason; the tool records exactly that reference, never infers one, and preserves the reason verbatim. Writes the project decision log.",
    z.strictObject({
      id: identifier.describe(
        "Canonical idiom:design-decision finding ID (not a group)",
      ),
      reference: z
        .string()
        .trim()
        .min(1)
        .describe("Reference name the human chose, as listed in the finding"),
      reason: humanReason,
    }),
    false,
    async ({ id, reference, reason }) => {
      if (id.startsWith("quick:"))
        throw new IdiomError(
          "Quick-only evidence cannot record project decisions. Initialize a flow and run idiom_check first.",
        );
      const target = await decisionTarget(id);
      const { found } = target;
      const isGroup = found.run.groups.some((group) => group.id === target.id);
      const output = await decideCommand({
        source: "mcp",
        ...configured,
        ...target.options,
        cwd: root,
        ...(isGroup
          ? { group: target.id }
          : { finding: found.representative.id }),
        choose: reference,
        reason,
        preserveReason: true,
      });
      return result(
        `Recorded design choice ${reference}. Decision log: ${output.path}`,
        { ...output, choice: reference },
      );
    },
  );
  register(
    "idiom_approve",
    "Lock a control's current look as approved, or every control in the state with all:true (one per repeated group), as idiom approve does; later checks report idiom:approved-look when it changes. Needs reason: the person's words approving the look, at least 12 characters, recorded verbatim in .idiom/approved/. Never approve on your own judgment. remove:true deletes the approval (with all:true, every approval in the state). Nothing is written unless every viewport and scheme captured and cropped. Commit the files.",
    z.strictObject({
      flow: identifier.describe("Configured flow ID"),
      state: identifier.describe("State ID in the flow"),
      target: z
        .string()
        .min(1)
        .max(400)
        .optional()
        .describe("CSS selector or accessible name of the control"),
      all: z
        .boolean()
        .optional()
        .describe("Every control in the state, one per repeated group"),
      remove: z
        .boolean()
        .optional()
        .describe(
          "Remove the approval (with all:true, every one in the state)",
        ),
      reason: humanReason
        .optional()
        .describe(
          "The person's words approving this look, at least 12 characters, preserved verbatim; required to approve, refused with remove",
        ),
    }),
    false,
    async ({ flow, state, target, all, remove, reason }, execution) => {
      if (target !== undefined && all === true)
        throw new IdiomError("Give target or all:true, not both");
      if (target === undefined && all !== true)
        throw new IdiomError(
          "Give target, or all:true for every control in the state",
        );
      if (reason !== undefined && remove === true)
        throw new IdiomError(
          "reason is recorded with an approval; remove takes none",
        );
      if (remove !== true) checkedApprovalReason(reason ?? "", "reason");
      const request = approveRequest({
        flow,
        state,
        target,
        all: all === true,
        remove: remove === true,
        reason,
      });
      switch (request.kind) {
        case "approve": {
          const output = await approveCommand({
            ...request,
            reason,
            ...configured,
            cwd: root,
            dependencies: capture(execution),
          });
          return result(renderApprove(output).join("\n"), output);
        }
        case "approve-all": {
          const output = await approveAllCommand({
            ...request,
            reason,
            ...configured,
            cwd: root,
            dependencies: capture(execution),
          });
          return result(renderApproveAll(output).join("\n"), output);
        }
        case "remove": {
          const output = await removeApprovalCommand({
            ...request,
            ...configured,
            cwd: root,
          });
          return result(
            renderRemove(
              request.flow,
              request.state,
              request.target,
              output,
            ).join("\n"),
            output,
          );
        }
        case "remove-all": {
          const output = await removeAllApprovalsCommand({
            ...request,
            ...configured,
            cwd: root,
          });
          return result(
            renderRemoveAll(request.flow, request.state, output).join("\n"),
            output,
          );
        }
        default:
          throw new IdiomError(
            "idiom_approve does not list; use idiom_approved",
          );
      }
    },
  );
  register(
    "idiom_approved",
    "List approved looks (flow, state, target, selector, viewports and schemes, approvedAt, and the person's reason when recorded), optionally for one flow; the same as idiom approve --list --json. Read-only; no browser.",
    z.strictObject({
      flow: identifier.optional().describe("Only this flow's approvals"),
    }),
    true,
    async ({ flow }) => {
      const approvals = await listApprovalsCommand({
        ...configured,
        cwd: root,
        flow,
      });
      return result(renderApprovalList(approvals).join("\n"), { approvals });
    },
  );
  register(
    "idiom_learn",
    "Record a UI or UX problem a person pointed out, as idiom learn --yes does: interprets their words, finds the flow state from state, the screenshot or the words (else writes a draft state proposal), and writes the learned record plus any check configuration it implies. Words Idiom cannot measure are kept as an observation, never written as a ruling: only a person makes design law, with idiom learn --ruling. Returns the record, its matched or proposed state, its rule candidate and, when an element and a stored capture are known, why the covering rule stayed silent. Repeating the same observation and screenshot returns the existing record and writes nothing. Writes .idiom/learned.jsonl and may write .idiom/project.json, a flow manifest's invariants, .idiom/learned/<id>.png and .idiom/proposals/states/.",
    z.strictObject({
      observation: z
        .string()
        .trim()
        .min(1)
        .describe("What the person said is wrong, verbatim"),
      screenshot: relativePath
        .optional()
        .describe(
          "The person's PNG screenshot, saved inside the bound root; path relative to it",
        ),
      selector: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe("CSS selector of the element the problem is about"),
      state: identifier
        .optional()
        .describe(
          "Flow state the problem was seen on; omitted means matched from the screenshot or the words, else proposed",
        ),
      flow: identifier
        .optional()
        .describe("Disambiguate the state across flow manifests"),
    }),
    false,
    async ({ observation, screenshot, selector, state, flow }) => {
      const shot =
        screenshot === undefined
          ? undefined
          : await insideRoot(root, screenshot, "Screenshot");
      const { projectDirectory } = await loadProjectContext(configured);
      const absolute = (path: string) => resolve(projectDirectory, path);
      const ruleLine = (entry: LearnToolData["record"]) =>
        entry.candidate === undefined
          ? ""
          : ` Rule candidate (${entry.candidate.checkable}): ${entry.candidate.rule}${/[.!?]$/.test(entry.candidate.rule) ? "" : "."}`;
      const repeated = await findRepeatedLearning({
        projectDirectory,
        observation,
        screenshot: shot,
        flow,
        state,
      });
      if (repeated !== undefined) {
        const data: LearnToolData = {
          recorded: false,
          repeated: true,
          id: repeated.id,
          kind: repeated.kind,
          flow: repeated.flow,
          state: repeated.state,
          placement: repeated.placement,
          ...(repeated.placement?.proposal === undefined
            ? {}
            : { proposal: absolute(repeated.placement.proposal) }),
          candidate: repeated.candidate,
          ...(repeated.silence === undefined
            ? {}
            : { silence: repeated.silence }),
          record: repeated,
          paths: [],
          next: "Nothing written; this catch is already recorded.",
        };
        return result(
          `Already recorded as ${repeated.id} (${repeated.kind}) on ${repeated.flow}/${repeated.state}; nothing written.${ruleLine(repeated)}`,
          data,
        );
      }
      // No write callback: stdout is the protocol channel.
      const output = await learnCommand({
        project: root,
        cwd: root,
        observation,
        screenshot: shot,
        selectors: selector === undefined ? undefined : [selector],
        state,
        flow,
        yes: true,
        dependencies: dependencies.learn,
      });
      if (!output.recorded)
        throw new IdiomError("unreachable: learn --yes did not record");
      const entry = output.entry;
      const data: LearnToolData = {
        recorded: true,
        repeated: false,
        id: output.id,
        kind: output.kind,
        flow: entry.flow,
        state: entry.state,
        placement: output.placement,
        ...(output.proposal === undefined
          ? {}
          : { proposal: absolute(output.proposal) }),
        candidate: entry.candidate,
        ...(entry.silence === undefined ? {} : { silence: entry.silence }),
        record: entry,
        paths: output.paths.map(absolute),
        next: output.next,
      };
      return result(
        `Recorded ${output.id} (${output.kind}) on ${entry.flow}/${entry.state}${output.proposal === undefined ? "" : ` — proposed draft state at ${data.proposal}`}.${ruleLine(entry)}${entry.silence === undefined ? "" : ` ${renderSilence(entry.silence)}.`} Wrote ${data.paths.join(", ")}. ${output.next}`,
        data,
      );
    },
  );
  register(
    "idiom_tickets",
    "Emit accepted findings as clustered ticket proposals (grouped by component and category) into a file-tracker triage directory inside the bound project. Only human-accepted findings become tickets; tickets land in triage, never ready, and are promoted by a human. Returns absolute ticket paths.",
    z.strictObject({
      findings: list(identifier)
        .optional()
        .describe("Accepted finding IDs; omitted means every accepted finding"),
      out: relativePath
        .optional()
        .describe(
          "Ticket directory relative to the bound root; defaults to the file tracker's triage",
        ),
    }),
    false,
    async ({ findings, out }) => {
      await ticketDestination(out);
      const output = await emitClusterTickets({
        ...configured,
        cwd: root,
        findingIds: findings,
        out,
      });
      return result(renderClusterTicketsResult(output), {
        outputDirectory: output.outputDirectory,
        createdPaths: output.createdPaths,
        outcomes: output.outcomes,
        ineligible: output.ineligible,
        malformed: output.malformed,
      } satisfies McpOutputData<"idiom_tickets">);
    },
  );
  register(
    "idiom_sweep",
    "Capture a configured flow, run every deterministic check, then a per-surface model critique with crops and measured geometry. Returns every ranked finding and report paths; optionally emits clustered proposals into triage. Model credentials come only from the server's environment; a degraded critique is a completed result. Use all:true for a whole-product cleanup set; deterministicOnly runs without model credentials. maxTickets caps new tickets after grouping and deduplication.",
    z.strictObject({
      flow: identifier
        .optional()
        .describe(
          "Configured flow manifest ID; exactly one of flow or all is required",
        ),
      all: z.boolean().default(false),
      deterministicOnly: z.boolean().default(false),
      maxTickets: z
        .number()
        .int()
        .positive()
        .max(Number.MAX_SAFE_INTEGER)
        .default(10),
      from: identifier
        .optional()
        .describe("Sweep this existing immutable capture run ID"),
      latest: z
        .boolean()
        .default(false)
        .describe(
          "Sweep the newest fully passing capture of this flow at HEAD",
        ),
      emitTickets: relativePath
        .optional()
        .describe(
          "Emit clustered proposals into this triage directory, relative to the bound root",
        ),
    }),
    false,
    async (
      { flow, all, deterministicOnly, maxTickets, from, latest, emitTickets },
      execution,
    ) => {
      if (emitTickets !== undefined) await ticketDestination(emitTickets);
      const summary = await sweepCommand({
        flow,
        all,
        deterministicOnly,
        maxTickets,
        project: root,
        cwd: root,
        from,
        latest: latest || undefined,
        emitTickets,
        dependencies: review(execution),
      });
      const normalizeRecord = async (record: CatalogFinding) => ({
        ...record,
        evidencePaths: await Promise.all(
          [
            ...record.finding.evidence.screenshots,
            ...(record.finding.evidence.artifacts ?? []),
          ].map((path) => evidencePath(record.runDirectory, path)),
        ),
      });
      const normalizeProposal = async (
        proposal: import("../sweep/types.js").SweepProposal,
      ) => ({
        ...proposal,
        cluster: {
          ...proposal.cluster,
          members: await Promise.all(
            proposal.cluster.members.map(async (member) => ({
              ...member,
              record: await normalizeRecord(member.record),
            })),
          ),
        },
      });
      const output = {
        ...summary,
        findings: summary.findings.map((finding) => ({
          ...finding,
          ...(finding.screenshot === undefined
            ? {}
            : { screenshot: resolve(root, finding.screenshot) }),
        })),
        ...("scope" in summary
          ? {
              flows: summary.flows.map((entry) =>
                entry.status === "failed"
                  ? entry
                  : {
                      ...entry,
                      summary: {
                        ...entry.summary,
                        findings: entry.summary.findings.map((f) => ({
                          ...f,
                          ...(f.screenshot === undefined
                            ? {}
                            : { screenshot: resolve(root, f.screenshot) }),
                        })),
                      },
                    },
              ),
            }
          : {}),
        ...("scope" in summary
          ? {
              sourceFindings: await Promise.all(
                summary.sourceFindings.map(normalizeRecord),
              ),
              occurrences: await Promise.all(
                summary.occurrences.map(normalizeRecord),
              ),
              proposals: await Promise.all(
                summary.proposals.map(normalizeProposal),
              ),
              ...(summary.tickets === undefined
                ? {}
                : {
                    tickets: {
                      ...summary.tickets,
                      selectedClusters: await Promise.all(
                        (summary.tickets.selectedClusters ?? []).map(
                          async (cluster) => ({
                            ...cluster,
                            members: await Promise.all(
                              cluster.members.map(async (member) => ({
                                ...member,
                                record: await normalizeRecord(member.record),
                              })),
                            ),
                          }),
                        ),
                      ),
                    },
                  }),
            }
          : {}),
        degraded: summary.outcome.kind === "degraded",
      };
      const serialized = JSON.stringify(output);
      if (
        [
          process.env.ANTHROPIC_API_KEY,
          process.env.OPENAI_API_KEY,
          process.env.CODEX_API_KEY,
        ].some((value) => {
          const key = value?.trim();
          return key !== undefined && key !== "" && serialized.includes(key);
        })
      )
        throw new IdiomError(
          "Sweep output unexpectedly contained a model credential; refusing to return it.",
        );
      const fallback =
        summary.outcome.kind === "full" ? summary.outcome.fallback : undefined;
      return result(
        `${renderSweepSummary(summary).trimEnd()}${output.degraded ? `\n${"scope" in summary ? "Sweep incomplete" : "Model critique degraded"}: ${summary.outcome.kind === "degraded" ? summary.outcome.reason : ""}` : ""}${fallback === undefined ? "" : `\nModel critique used fallback provider ${fallback.to} after ${fallback.from} failed: ${fallback.reason}`}`,
        output,
      );
    },
  );
  register(
    "idiom_coverage",
    "List the app's routes and which configured flows capture them, so routes no flow captures are visible (silence about an uncaptured route is not approval). Discovers app/ and pages/ routes, or crawls same-origin links from a running page. Also returns state coverage: per flow and state, which viewports, colour schemes, reduced-motion modes, network replays, interactions, and data states the latest capture observed, with the change that covers each missing one (coverage of what was reviewed, not a quality measure). Read-only; no capture or model.",
    z.strictObject({
      crawl: httpUrl
        .optional()
        .describe("Discover routes from the links on this running page"),
      states: z
        .boolean()
        .default(false)
        .describe(
          "Return only state coverage (skips route discovery, so projects without filesystem routes work)",
        ),
    }),
    true,
    async ({ crawl, states }) => {
      const stateCoverage = await stateCoverageCommand({
        project: root,
        cwd: root,
      });
      if (states)
        return result(renderStateCoverage(stateCoverage).trimEnd(), {
          states: stateCoverage,
        });
      const summary = await coverageCommand({
        project: root,
        cwd: root,
        crawl,
      });
      return result(
        [
          renderCoverage(summary).trimEnd(),
          "",
          ...stateCoverage.flows.map(
            (flow) => `${flow.flow}: ${stateCoverageLine(flow)}`,
          ),
        ].join("\n"),
        { ...summary, states: stateCoverage },
      );
    },
  );
  register(
    "idiom_doctor",
    "Boot the application server once, exactly as a capture would, and diagnose why a run could not start: validates config and the finding-name registry, notes a dirty tree, binds the port, runs setup and server.build, starts server.start, loads server.readyUrl and shuts down. Returns pass/fail per step with timings and a fix for known causes (pinned port, missing server.env variable, port in use, wrong readiness URL). Runs project commands; captures nothing.",
    z.strictObject({
      flow: identifier
        .optional()
        .describe(
          "Configured flow ID; runs its setup steps and skips Electron flows",
        ),
    }),
    false,
    async ({ flow }, execution) => {
      const dependencies = capture(execution);
      const report = await runDoctor({
        ...configured,
        cwd: root,
        flow,
        signal: execution.signal,
        dependencies: {
          process: dependencies.process,
          inheritedEnvironment: dependencies.inheritedEnvironment,
        },
      });
      return withUpdateNotice(
        result(renderDoctorReport(report).trimEnd(), report),
      );
    },
  );
  register(
    "idiom_baseline",
    "Show, record or advance a flow's compact deterministic finding baseline. show reads recorded commits and which record applies at HEAD; record captures (or reuses from/latest) a clean committed HEAD and writes the baseline file — commit that file deliberately, only after intentional changes; advance captures the target branch's tip (target, default the remote HEAD or main) in its own worktree into the untracked shared base cache the build gate compares with, for the given flow or every flow that needs it; a failed capture changes nothing and is reported as an error. Never changes Git.",
    z
      .strictObject({
        action: z
          .enum(["show", "record", "advance"])
          .describe(
            "show reads the baseline; record writes a new record; advance records the target branch's tip in the base cache",
          ),
        target: z
          .string()
          .min(1)
          .optional()
          .describe(
            "advance only: branch or commit to record (default: the remote HEAD, else main or master)",
          ),
        flow: identifier
          .optional()
          .describe(
            "Configured flow ID; optional when exactly one flow exists (advance: omit it to advance every flow that needs it)",
          ),
        from: identifier
          .optional()
          .describe("record only: use this existing immutable capture run ID"),
        latest: z
          .boolean()
          .default(false)
          .describe(
            "record only: use the newest fully passing capture at HEAD",
          ),
        resume: z
          .boolean()
          .default(false)
          .describe(
            "record only: continue the newest interrupted capture of the flow at the same commit and configuration",
          ),
      })
      .refine(
        (args) =>
          args.action === "record" ||
          (args.from === undefined &&
            args.latest !== true &&
            args.resume !== true),
        "from, latest and resume apply only to action record",
      )
      .refine(
        (args) => args.action === "advance" || args.target === undefined,
        "target applies only to action advance",
      ),
    false,
    async ({ action, flow, from, latest, resume, target }, execution) => {
      if (action === "advance") {
        const output = await baselineAdvanceCommand({
          flow,
          target,
          project: root,
          cwd: root,
          dependencies: review(execution),
        });
        const rendered = result(renderBaselineAdvance(output), output);
        // A failed capture changed nothing, and the caller must see it.
        return advanceFailed(output)
          ? { ...rendered, isError: true }
          : rendered;
      }
      if (action === "record") {
        const output = await baselineRecordCommand({
          flow,
          project: root,
          cwd: root,
          from,
          latest: latest || undefined,
          resume: resume || undefined,
          dependencies: review(execution),
        });
        return result(`${renderBaselineRecord(output)} ${commitGuidance}`, {
          ...output,
          commitGuidance,
        });
      }
      const validated = await validateProject({ ...configured, flow });
      if (flow === undefined && validated.flows.length !== 1)
        throw new IdiomError(
          `baseline show needs a flow; choose one of: ${validated.flows.map(({ flow }) => flow.id).join(", ")}`,
        );
      const selected = validated.flows[0]?.flow;
      if (selected === undefined) throw new IdiomError(`unknown flow ${flow}`);
      const path = baselinePath(
        baselineDirectory(validated.projectDirectory, validated.project),
        selected.id,
      );
      const file = await readBaselineFile(path);
      if (file === undefined || file.records.length === 0) {
        const guidance = `No baseline recorded for ${selected.id}. On clean committed HEAD call idiom_baseline with action record (or let idiom_check record the first one), then commit ${path} deliberately.`;
        return result(guidance, {
          flow: selected.id,
          path,
          records: [],
          applied: null,
          guidance,
        });
      }
      const applied = await selectBaselineRecord({
        projectDirectory: validated.projectDirectory,
        file,
      });
      const records = file.records.map((entry) => ({
        commit: entry.commit,
        recordedAt: entry.recordedAt,
        idiomVersion: entry.idiomVersion,
        tupleCount: entry.tuples.length,
        findingCount: entry.tuples.reduce(
          (total, tuple) => total + tuple.findings.length,
          0,
        ),
      }));
      return result(
        `Baseline ${selected.id}: ${records.length} record(s) in ${path}; ${applied === undefined ? "none applies at HEAD (no recorded commit is an ancestor)" : `applies ${applied.record.commit.slice(0, 12)}, ${applied.distance} commit(s) behind HEAD`}. ${commitGuidance}`,
        {
          flow: selected.id,
          path,
          records,
          applied: applied?.record.commit ?? null,
          distance: applied?.distance ?? null,
          commitGuidance,
        },
      );
    },
  );
  const triageRequest = z
    .string()
    .refine((value) => value.trim().length > 0, "Request must not be blank")
    .refine(
      (value) => Buffer.byteLength(value) <= MAX_TRIAGE_REQUEST_BYTES,
      "Request must be at most 64 KB",
    );
  register(
    "idiom_brief_triage",
    "Call before writing a ticket, spec or code that adds or changes visible UI, or when a request involves a design decision. Returns no design decision (proceed) or design decision with open questions and a triage id; then call idiom_brief_plan with that id. One bounded model call via the project's review provider, stored under .idiom/briefs/triage/; noModel returns the rubric for you to apply instead. Pass the request verbatim, or a draft ticket file.",
    z.strictObject({
      request: triageRequest
        .optional()
        .describe("The request or draft ticket text, verbatim"),
      file: relativePath
        .optional()
        .describe("A draft ticket file inside the bound project root"),
      noModel: z
        .boolean()
        .default(false)
        .describe(
          "Return the rubric and answer shape instead of calling a model",
        ),
    }),
    false,
    async ({ request, file, noModel }) => {
      if ((request === undefined) === (file === undefined))
        throw new IdiomError("Supply exactly one of request or file");
      let text = request;
      if (file !== undefined) {
        const path = await insideRoot(root, file, "Draft ticket");
        const info = await stat(path).catch(() => undefined);
        if (info?.isFile() !== true)
          throw new IdiomError(`No draft ticket file at ${file}`);
        if (info.size > MAX_TRIAGE_REQUEST_BYTES)
          throw new IdiomError("Draft ticket must be at most 64 KB");
        text = await readFile(path, "utf8");
        if (text.trim() === "")
          throw new IdiomError(`Draft ticket ${file} is empty`);
      }
      const warnings: string[] = [];
      const run = await runBriefTriage({
        ...configured,
        cwd: root,
        request: text as string,
        noModel,
        // stderr belongs to the host; fallbacks go in the result.
        onFallback: (fallback) =>
          warnings.push(
            `Warning: triage used fallback provider ${fallback.to} after ${fallback.from} failed: ${fallback.reason}`,
          ),
        dependencies: dependencies.brief,
      });
      return result([...warnings, renderTriageRun(run)].join("\n"), {
        ...(triageJson(run) as object),
        warnings,
      });
    },
  );
  register(
    "idiom_brief_plan",
    "Research instructions for a design decision: the open questions, the project's reference products by tier, what to check (hover, touch, keyboard, small screen, empty and error states), standards to look for, a time budget and the exact input idiom_brief_record accepts. Follow it within its budget, then call idiom_brief_record. Pass the triage id from idiom_brief_triage, or the request with your own questions.",
    z.strictObject({
      triage: briefTriageIdSchema
        .optional()
        .describe("Triage id from idiom_brief_triage"),
      request: triageRequest
        .optional()
        .describe("The request verbatim, when there is no triage id"),
      questions: z
        .array(z.string().trim().min(1))
        .min(1)
        .max(BRIEF_TRIAGE_MAX_QUESTIONS)
        .optional()
        .describe(
          "With request: the open questions to research; omitted runs a model triage first",
        ),
      minutes: z
        .number()
        .int()
        .min(1)
        .max(60)
        .optional()
        .describe("Research time budget in minutes (default 10)"),
    }),
    false,
    async ({ triage, request, questions, minutes }) => {
      if ((triage === undefined) === (request === undefined))
        throw new IdiomError("Supply exactly one of triage or request");
      if (triage !== undefined && questions !== undefined)
        throw new IdiomError("A triage id already carries its questions");
      const plan = await runBriefPlan({
        ...configured,
        cwd: root,
        target: triage,
        request,
        questions,
        minutes,
        dependencies: dependencies.brief,
      });
      return result(renderBriefPlan(plan), plan);
    },
  );
  register(
    "idiom_brief_record",
    "Validate your research and options and store the decision brief as .idiom/briefs/<slug>.json and a ticket-ready .md. Returns every validation issue as path: message so you can fix them in one round. On success returns ask: unless ask.proceed.allowed, ask the human with ask.askUserQuestion verbatim (AskUserQuestion; ask.text where that tool is absent), then call idiom_brief_decide.",
    z.strictObject({
      brief: z
        .record(z.string(), z.unknown())
        .describe("The brief input, in the shape idiom_brief_plan returns"),
    }),
    false,
    async ({ brief }) => {
      const recorded = await recordBriefInput({
        ...configured,
        cwd: root,
        input: brief,
        dependencies: dependencies.brief,
      });
      const data = briefRecordJson(recorded);
      return result(
        [
          `Recorded brief ${recorded.slug} (${recorded.outcome}, ${recorded.brief.status}) — ${recorded.markdownRelative}`,
          ...renderBriefLint(recorded.lint),
          ...(recorded.ask === undefined
            ? []
            : ["", renderAsk(recorded.ask, recorded.slug)]),
        ].join("\n"),
        data,
      );
    },
  );
  const ticketDescription =
    "Autobuild ticket id. Attaching runs only ab ticket attach <id> design; it never moves the ticket's state";
  register(
    "idiom_brief_decide",
    "Record the human's choice on a decision brief and regenerate its ticket-ready Markdown. Call only with the human's explicit choice, or with the recommendation when ask.proceed.allowed was true and you told them so. Then use .idiom/briefs/<slug>.md as the ticket, unless the result warns that it is not ticket-ready. Pass ticket to also attach the decided brief to that autobuild ticket as its design asset; a failed attach leaves the decision recorded.",
    z.strictObject({
      slug: briefSlugSchema.describe("Brief slug from idiom_brief_record"),
      option: briefSlugSchema.describe("The chosen option id"),
      by: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe("Who decided (default requester)"),
      ticket: ticketIdSchema.optional().describe(ticketDescription),
    }),
    false,
    async ({ slug, option, by, ticket }, execution) => {
      const decided = await briefDecideCommand({
        ...configured,
        cwd: root,
        slug,
        option,
        by,
        dependencies: dependencies.brief,
      });
      if (ticket === undefined)
        return result(renderBriefDecide(decided), briefDecideJson(decided));
      try {
        const attached = await briefAttachCommand({
          ...configured,
          cwd: root,
          slug: decided.slug,
          ticket,
          dependencies: {
            ...dependencies.brief,
            capture: capture(execution),
          },
        });
        return result(
          [renderBriefDecide(decided), renderBriefAttach(attached)].join("\n"),
          { ...briefDecideJson(decided), attach: briefAttachJson(attached) },
        );
      } catch (error) {
        if (!(error instanceof IdiomError)) throw error;
        throw new IdiomError(`decided; attach failed: ${error.message}`);
      }
    },
  );
  register(
    "idiom_brief_export",
    "Write a decided brief as a self-contained design asset directory: README.md (decision, rejected options, checkable acceptance criteria and the Idiom rules that verify each), criteria.json (machine-readable assertions) and reference screenshots of every asserted state at every configured viewport and scheme. Uses the latest capture unless capture is true. The directory must be new or empty and inside the project.",
    z.strictObject({
      slug: briefSlugSchema.describe("A decided brief's slug"),
      out: z.string().min(1).describe("Export directory, inside the project"),
      capture: z
        .boolean()
        .optional()
        .describe("Capture the asserted states now"),
    }),
    false,
    async ({ slug, out, capture: fresh }, execution) => {
      await insideRoot(root, out, "Export directory");
      const exported = await briefExportCommand({
        ...configured,
        cwd: root,
        slug,
        out,
        capture: fresh,
        dependencies: { ...dependencies.brief, capture: capture(execution) },
      });
      return result(
        renderBriefExport(exported, root),
        briefExportJson(exported, root),
      );
    },
  );
  register(
    "idiom_brief_attach",
    "Export a decided brief and attach it to an autobuild ticket as its design asset (ab ticket attach <id> design). Plan, review, implement and verify then judge the build against it, and idiom check --gate and idiom verify check its assertions. Never moves the ticket's state. Refuses without autobuild.toml or the ab CLI.",
    z.strictObject({
      slug: briefSlugSchema.describe("A decided brief's slug"),
      ticket: ticketIdSchema.describe(ticketDescription),
      capture: z
        .boolean()
        .optional()
        .describe("Capture the asserted states now"),
    }),
    false,
    async ({ slug, ticket, capture: fresh }, execution) => {
      const attached = await briefAttachCommand({
        ...configured,
        cwd: root,
        slug,
        ticket,
        capture: fresh,
        dependencies: { ...dependencies.brief, capture: capture(execution) },
      });
      return result(renderBriefAttach(attached), briefAttachJson(attached));
    },
  );
}
