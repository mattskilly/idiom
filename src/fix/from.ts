import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { safeIdentifier } from "../artifact-path.js";
import { readNamedDecisionLog } from "../decisions/named.js";
import { IdiomError } from "../errors.js";
import { isPreExisting, readLiveBaseline } from "../playwright/baseline.js";
import { LEDGER_FILE, readLedger } from "../playwright/run.js";
import { LIVE_FLOW_ID } from "../playwright/state.js";
import {
  findOptionalProjectDirectory,
  resolveProjectArgument,
} from "../project.js";
import { claimKeptRun } from "../report/kept-runs.js";
import { resolveRun } from "../report/stored-run.js";
import { loadCaptureRun } from "../review/artifacts.js";
import {
  type CatalogFinding,
  loadReviewCatalog,
  type ReviewCatalog,
} from "../review/catalog.js";
import { readGroups } from "../review/groups.js";
import { type CheckIssue, storedRunIssues } from "../review/issues.js";
import { type Finding, findingSchema } from "../schemas/finding.js";
import { loadProjectContext } from "../validation.js";
import { repairEligible, selectTargets } from "./check.js";
import type { RankingSummary } from "./handoff/rank.js";
import { repairPrompt } from "./prompt.js";

/** How a stored run was made, which decides how its repair is verified. */
export type SourceRunKind = "review" | "quick" | "live";

export type SourceRun = {
  kind: SourceRunKind;
  runId: string;
  runDirectory: string;
  /** The configured project, or the quick run's own directory. */
  projectDirectory: string;
  /** Set for a run kept from a build worktree: its `.builds/<runId>` root. */
  reportRoot?: string | undefined;
};

export type FromRunNext = {
  tool: string;
  arguments: Record<string, unknown>;
  sourceRun: string;
  /** Every call verification needs, when one call is not enough. */
  calls?: Array<{ tool: string; arguments: Record<string, unknown> }>;
};

export type FromRunPlan = SourceRun & {
  flow: string;
  prompt: string;
  selected: CatalogFinding[];
  eligible: CatalogFinding[];
  references: Array<{ id: string; runId: string }>;
  coverage?: string | undefined;
  next: FromRunNext | null;
  reports: { markdown: string; findings: string; html?: string };
};

const QUICK_REPORTS = "idiom-quick-reports";

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/** Find a stored run by id: a configured project's report, else a quick report. */
export async function resolveSourceRun(options: {
  runId: string;
  project?: string | undefined;
  cwd?: string | undefined;
}): Promise<SourceRun> {
  const runId = options.runId.trim();
  if (runId === "" || !safeIdentifier(runId))
    throw new IdiomError(
      "--from needs one run id from .idiom/reports or idiom-quick-reports, not a path",
    );
  const directory = resolveProjectArgument(options.project, options.cwd);
  const configured = await findOptionalProjectDirectory(directory);
  if (configured !== undefined) {
    const classify = async (
      runDirectory: string,
      reportRoot?: string,
    ): Promise<SourceRun | undefined> => {
      const root = reportRoot === undefined ? {} : { reportRoot };
      if (await exists(join(runDirectory, LEDGER_FILE))) {
        if (!(await exists(join(runDirectory, "findings.json"))))
          throw new IdiomError(
            `live run ${runId} is not finalized; its findings are written when the test run ends (finalizeRun)`,
          );
        return {
          kind: "live",
          runId,
          runDirectory,
          projectDirectory: configured,
          ...root,
        };
      }
      if (await exists(join(runDirectory, "findings.json")))
        return {
          kind: "review",
          runId,
          runDirectory,
          projectDirectory: configured,
          ...root,
        };
      return undefined;
    };
    const stored = await resolveRun(configured, runId);
    const found = await classify(stored.runDirectory, stored.kept?.container);
    if (found !== undefined) return found;
  }
  const quickDirectory = join(directory, QUICK_REPORTS, runId);
  if (await exists(join(quickDirectory, "findings.json")))
    return {
      kind: "quick",
      runId,
      runDirectory: quickDirectory,
      projectDirectory: directory,
    };
  throw new IdiomError(
    `unknown run ${runId}: no .idiom/reports/${runId}/findings.json, .idiom/reports/.builds/${runId} or ${QUICK_REPORTS}/${runId}/findings.json`,
  );
}

/**
 * A catalog holding one run whose findings are each their own lineage: quick
 * ids never enter a project's catalog, and a quick run has no project.
 */
export function runLocalCatalog(
  directory: string,
  runId: string,
  runDirectory: string,
  records: CatalogFinding[],
): ReviewCatalog {
  return {
    projectDirectory: directory,
    names: {
      projectDirectory: directory,
      path: join(directory, ".idiom", "finding-names.json"),
      registry: { version: 1, next: 1, entries: [] },
      changed: false,
      malformedTickets: [],
    },
    runs: [
      {
        runId,
        runDirectory,
        findingsPath: join(runDirectory, "findings.json"),
        findings: records,
      },
    ],
    findings: records,
    lineages: records.map((record) => ({
      id: record.finding.id,
      first: record,
      latest: record,
      occurrences: [record],
      ids: [record.finding.id],
      fingerprints: [record.finding.fingerprint],
      identities: [
        {
          fingerprint: record.finding.fingerprint,
          findingId: record.finding.id,
        },
      ],
    })),
  };
}

/** What ranking reads from a stored run: its groups and, when it has them, issues. */
async function storedRanking(
  runDirectory: string,
  findings: Finding[],
): Promise<RankingSummary> {
  const groups = await readGroups(runDirectory);
  if (groups === undefined || groups.length === 0) return { findings };
  try {
    const detail = JSON.parse(
      await readFile(join(runDirectory, "mcp-detail.json"), "utf8"),
    ) as { issues?: CheckIssue[] };
    if (Array.isArray(detail.issues))
      return { findings, groups, issues: detail.issues };
  } catch {
    /* Only MCP quick runs write it. */
  }
  return { findings, groups, issues: storedRunIssues(groups, findings) };
}

async function runFlow(source: SourceRun, findings: Finding[]) {
  const first = findings[0]?.flow;
  if (first !== undefined) return first;
  if (source.kind === "live") return LIVE_FLOW_ID;
  if (source.kind === "quick") return "quick-review";
  try {
    const record = JSON.parse(
      await readFile(join(source.runDirectory, "run.json"), "utf8"),
    ) as { flow?: unknown };
    if (typeof record.flow === "string") return record.flow;
  } catch {
    /* Older runs have no run.json. */
  }
  return "unknown";
}

type Loaded = Awaited<ReturnType<typeof loadCaptureRun>>;

/** What the run did not capture, or undefined when coverage is complete. */
function coverageGaps(loaded: Loaded): string[] {
  const gaps: string[] = [];
  const name = (tuple: Loaded["tuples"][number]) =>
    [tuple.state, tuple.viewport, tuple.colorScheme]
      .filter((part) => part !== undefined)
      .join("/");
  for (const tuple of loaded.tuples) {
    if (tuple.failure !== undefined)
      gaps.push(`${name(tuple)} failed: ${tuple.failure.message}`);
    else if (tuple.mismatches.length > 0)
      gaps.push(`${name(tuple)} did not match its declared expectations`);
    else if (tuple.observations === undefined)
      gaps.push(`${name(tuple)} has no observations`);
  }
  if (
    loaded.record !== undefined &&
    loaded.record.selected.length < loaded.record.declared.length
  )
    gaps.push(
      `${loaded.record.selected.length} of ${loaded.record.declared.length} declared screens selected`,
    );
  if (loaded.incomplete !== undefined)
    gaps.push(
      `interrupted after ${loaded.incomplete.finished} of ${loaded.incomplete.total} screens`,
    );
  for (const error of loaded.evidenceErrors ?? [])
    gaps.push(`${error.state} errored: ${error.message}`);
  return [...new Set(gaps)];
}

function fence(finding: Finding): string {
  return `\`\`\`idiom:finding\n${JSON.stringify(finding, null, 2)}\n\`\`\``;
}

/**
 * The repair plan for a stored run's open, undecided findings, ranked as
 * idiom fix ranks them. Plans only: no capture, no agent, no repair loop.
 */
export async function planFromRun(options: {
  runId: string;
  top?: number | undefined;
  project?: string | undefined;
  cwd?: string | undefined;
}): Promise<FromRunPlan> {
  const top = options.top ?? 5;
  if (!Number.isSafeInteger(top) || top < 1)
    throw new IdiomError("--top must be a positive integer");
  const source = await resolveSourceRun(options);
  const { kind, runId, runDirectory, projectDirectory } = source;
  // A kept run's names are made this checkout's before its findings are read.
  if (source.reportRoot !== undefined) {
    const { conflict } = await claimKeptRun({
      projectDirectory,
      runId,
      runDirectory,
    });
    if (conflict !== undefined)
      throw new IdiomError(
        `run ${runId} uses finding names this checkout gives to other findings, so it cannot be planned from here${conflict.linked ? "; plan from the primary checkout" : ""}`,
      );
  }
  const findingsPath = join(runDirectory, "findings.json");
  const findings = findingSchema
    .array()
    .parse(JSON.parse(await readFile(findingsPath, "utf8")));
  const records: CatalogFinding[] = findings
    .filter(
      (finding) =>
        finding.layer === "deterministic" &&
        finding.category !== "missing-state",
    )
    .map((finding) => ({
      finding,
      runId,
      runDirectory: resolve(runDirectory),
      findingsPath,
    }));

  let catalog: ReviewCatalog;
  let designFile: string;
  let open: (record: CatalogFinding) => boolean | Promise<boolean>;
  if (kind === "quick") {
    catalog = runLocalCatalog(projectDirectory, runId, runDirectory, records);
    designFile = join(projectDirectory, "DESIGN.md");
    open = (record) =>
      record.finding.status === "open" || record.finding.status === "approved";
  } else {
    const context = await loadProjectContext({ project: projectDirectory });
    designFile = resolve(
      projectDirectory,
      context.project.design.specFile ?? "DESIGN.md",
    );
    catalog = await loadReviewCatalog({
      project: projectDirectory,
      ...(source.reportRoot === undefined
        ? {}
        : { additionalReportRoots: [source.reportRoot] }),
    });
    const stored = catalog.runs.find((run) => run.runId === runId);
    if (stored === undefined)
      throw new IdiomError(
        `run ${runId} is not in the project's review catalog (its finding names may conflict); rerun the review or the test`,
      );
    // Catalog paths are the canonical ones lineages carry.
    for (const record of records) {
      record.runDirectory = stored.runDirectory;
      record.findingsPath = stored.findingsPath;
    }
    const decisions = await readNamedDecisionLog(
      projectDirectory,
      catalog.names,
    );
    let baselined: (record: CatalogFinding) => Promise<boolean> = async () =>
      false;
    if (kind === "live") {
      const ledger = await readLedger({
        runId,
        runDirectory,
        projectDirectory,
      });
      const baselines = new Map<
        string,
        Awaited<ReturnType<typeof readLiveBaseline>>
      >();
      baselined = async ({ finding }) => {
        const scheme =
          finding.colorScheme ?? context.project.capture.colorScheme;
        if (!baselines.has(finding.state))
          baselines.set(
            finding.state,
            await readLiveBaseline(
              projectDirectory,
              context.project,
              finding.state,
            ),
          );
        const aliases = ledger.tuples
          .filter(
            (entry) =>
              entry.state === finding.state && entry.colorScheme === scheme,
          )
          .flatMap((entry) => entry.drafts)
          .filter((draft) => draft.finding.fingerprint === finding.fingerprint)
          .flatMap((draft) => draft.fingerprintAliases ?? []);
        return isPreExisting(baselines.get(finding.state), scheme, [
          finding.fingerprint,
          ...aliases,
        ]);
      };
    }
    open = async (record) =>
      repairEligible(catalog, decisions, record) && !(await baselined(record));
  }
  const eligible: CatalogFinding[] = [];
  for (const record of records)
    if (record.finding.acknowledgement === undefined && (await open(record)))
      eligible.push(record);

  const summary = await storedRanking(runDirectory, findings);
  const selected = selectTargets({ summary }, eligible, top);
  const flow = await runFlow(source, findings);

  let loaded: Loaded | undefined;
  let coverage: string | undefined;
  try {
    loaded = await loadCaptureRun({
      runDirectory,
      expectedFlow: flow,
      evidenceErrors: "errored",
      lazyEvidence: true,
    });
    const gaps = coverageGaps(loaded);
    if (gaps.length > 0)
      coverage = `Coverage note: run ${runId} is incomplete (${gaps.join("; ")}). This plan covers only the findings it recorded; screens it did not capture may hold more.`;
  } catch (error) {
    coverage = `Coverage note: coverage unknown: ${error instanceof Error ? error.message : String(error)}. This plan covers only the findings the run recorded.`;
  }

  const references = selected.map(({ finding }) => ({ id: finding.id, runId }));
  let verification: string;
  let spec: string | undefined;
  let next: FromRunNext | null;
  if (kind === "review") {
    verification = `Verify against source run ${runId}: \`idiom verify ${flow} --against ${runId} --spec <file>\` with the idiom:finding blocks below saved as <file>; over MCP, call idiom_verify with the returned next.arguments.${coverage === undefined ? "" : ` idiom verify needs complete coverage: run a full \`idiom check ${flow}\` first.`}`;
    spec = [
      "## Verification spec",
      ...selected.map(({ finding }) => fence(finding)),
    ].join("\n\n");
    next = {
      tool: "idiom_verify",
      arguments: { flow, findings: references },
      sourceRun: runId,
    };
  } else if (kind === "quick") {
    const urls = [
      ...new Set(
        (loaded?.tuples ?? []).flatMap((tuple) => {
          const url = tuple.documentResponse?.url ?? tuple.documentUrl;
          return url === undefined ? [] : [url];
        }),
      ),
    ];
    verification = `Verify by rerunning ${urls.length ? `\`idiom quick ${urls.join(" ")}\`` : "`idiom quick` on the same page(s)"}; quick evidence can't be verified by idiom verify.`;
    // idiom_quick reviews one URL per call, at the viewports the run used.
    const viewports = [
      ...new Set((loaded?.tuples ?? []).map((tuple) => tuple.viewport)),
    ].filter(
      (viewport): viewport is "desktop" | "mobile" =>
        viewport === "desktop" || viewport === "mobile",
    );
    const calls = urls.map((url) => ({
      tool: "idiom_quick",
      arguments: { url, ...(viewports.length ? { viewports } : {}) },
    }));
    const [first] = calls;
    next =
      first === undefined
        ? null
        : {
            ...first,
            sourceRun: runId,
            // A run over several pages verifies with one call per page.
            ...(calls.length > 1 ? { calls } : {}),
          };
  } else {
    const states = [
      ...new Set(
        (selected.length ? selected : records).map(
          ({ finding }) => finding.state,
        ),
      ),
    ];
    verification = `Idiom can't reach these screens on its own. Verify by rerunning the Playwright test that judged state(s) ${states.join(", ")}: \`npx playwright test <file>\`; toPassIdiom verifies.`;
    next = {
      tool: "playwright",
      arguments: { command: "npx playwright test <file>", states },
      sourceRun: runId,
    };
  }

  const prompt = await repairPrompt(
    { projectDirectory, catalog, designFile, summary },
    selected,
    eligible,
    { runId, coverage, verification, spec },
  );
  const markdown = join(runDirectory, "report.md");
  const html = join(runDirectory, "report.html");
  const { reportRoot: _root, ...sourceFields } = source;
  return {
    ...sourceFields,
    flow,
    prompt,
    selected,
    eligible,
    references,
    ...(coverage === undefined ? {} : { coverage }),
    next: selected.length ? next : null,
    reports: {
      markdown,
      findings: findingsPath,
      ...((await exists(html)) ? { html } : {}),
    },
  };
}
