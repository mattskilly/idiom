import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Page } from "playwright";
import { summarizeFinding } from "../baseline/summary.js";
import {
  type ArtifactTuple,
  tupleRelativeDirectory,
  writeTupleArtifacts,
} from "../capture/artifacts.js";
import { captureLivePage } from "../capture/browser.js";
import { captureTupleKey } from "../capture/resolve.js";
import { loadDesignComponents } from "../checks/design-components.js";
import { loadTokenDeclarations } from "../checks/observe.js";
import { projectChecksConfig } from "../checks/project-config.js";
import { runDeterministicChecks } from "../checks/registry.js";
import {
  acknowledgements as acknowledgementEntries,
  judgments,
} from "../decisions/log.js";
import { readNamedIdentifiedDecisions } from "../decisions/named.js";
import { IdiomError } from "../errors.js";
import { loadCaptureRun } from "../review/artifacts.js";
import { loadReviewCatalog } from "../review/catalog.js";
import { attachCrops } from "../review/crops.js";
import {
  applyRulesToDrafts,
  buildDeterministicDrafts,
  dedupeFindingDrafts,
  type FindingDraft,
  sortFindingDrafts,
  suppressFindingDrafts,
} from "../review/findings.js";
import { acknowledgementStamper } from "../review/run.js";
import type { Finding } from "../schemas/finding.js";
import type { ColorScheme } from "../schemas/project.js";
import type { FindingSeverity } from "../schemas/severity.js";
import { loadProjectContext } from "../validation.js";
import {
  failsAt,
  isPreExisting,
  liveBaselineEntry,
  readLiveBaseline,
  recordLiveBaseline,
} from "./baseline.js";
import {
  beginLiveState,
  finalizeRun,
  type LiveRun,
  openRun,
  publishLiveTuple,
  readLedger,
  recordRunProcesses,
  stagingDirectoryFor,
} from "./run.js";
import { assertLiveStateId, liveFlow, liveViewport } from "./state.js";

export type LiveFinding = {
  rule: string;
  /** The element's selector. */
  element: string;
  /** What was measured, in words. */
  measured: string;
  fix: string;
  /** Absolute path of the finding's crop, else of the page screenshot. */
  crop?: string | undefined;
};

export type JudgeLivePageResult = {
  pass: boolean;
  newFindings: LiveFinding[];
  runDirectory: string;
};

export type JudgeLivePageOptions = {
  page: Page;
  /** Names the judged page: its directory in the run and its baseline. */
  state: string;
  /** The least severe finding that fails the judgement. */
  failOn?: FindingSeverity | undefined;
  colorSchemes?: ColorScheme[] | undefined;
  /** Selectors masked out of screenshots and pixel evidence. */
  mask?: string[] | undefined;
  /** The click probe and focus sweep; not supported on a live page yet. */
  probe?: boolean | undefined;
  /** A shared run from `openRun`; omitted, the call opens and finalizes its own. */
  run?: LiveRun | undefined;
  /** Record this state's findings as its baseline instead of judging them. */
  update?: boolean | undefined;
  project?: string | undefined;
  cwd?: string | undefined;
};

/**
 * Judge the page a test already holds against the project's checks,
 * decisions, rulings and design context. Writes the state's evidence into
 * the run; findings already decided, acknowledged or in the state's live
 * baseline do not fail it.
 */
export async function judgeLivePage(
  options: JudgeLivePageOptions,
): Promise<JudgeLivePageResult> {
  assertLiveStateId(options.state);
  if (options.probe === true)
    throw new IdiomError("probe on a live page is not supported yet");
  if (options.run !== undefined)
    return judgeIntoRun(options, options.run, { shared: true });
  const run = await openRun({ project: options.project, cwd: options.cwd });
  let result: JudgeLivePageResult;
  try {
    result = await judgeIntoRun(options, run);
  } catch (error) {
    // The run is this call's own and holds nothing finished.
    await rm(run.runDirectory, { recursive: true, force: true });
    throw error;
  }
  await finalizeRun(run);
  return result;
}

async function judgeIntoRun(
  options: JudgeLivePageOptions,
  run: LiveRun,
  { shared = false }: { shared?: boolean } = {},
): Promise<JudgeLivePageResult> {
  const context = await loadProjectContext({ project: run.projectDirectory });
  const { project, projectDirectory } = context;
  const stateDirectory = context.stateProjectDirectory ?? projectDirectory;
  const ledger = await readLedger(run);
  // A shared run's opener may have exited: record this process, so the run
  // is not recovered while it judges and is recovered if it is killed.
  if (shared) await recordRunProcesses(run, [process.pid]);
  const failOn = options.failOn ?? "major";
  const schemes = [
    ...new Set(
      options.colorSchemes ??
        project.colorSchemes ?? [project.capture.colorScheme],
    ),
  ];
  if (schemes.length === 0)
    throw new IdiomError("colorSchemes must name at least one scheme");
  // A shared run outlives this call: mark the state's schemes begun, so a
  // worker that stops before writing one is reported unfinished.
  const end = shared
    ? await beginLiveState(run, options.state, schemes)
    : async () => undefined;
  try {
    return await judgeSchemes();
  } finally {
    await end();
  }

  async function judgeSchemes(): Promise<JudgeLivePageResult> {
    const colorSchemeAxis =
      schemes.length > 1 || project.colorSchemes !== undefined;
    const url = options.page.url();
    const flow = liveFlow(
      [{ id: options.state, url, mask: options.mask }],
      schemes,
    );
    const state = flow.states[0] as (typeof flow.states)[number];
    const viewport = liveViewport(options.page.viewportSize());
    const checks = await projectChecksConfig(context);
    const tokens = await loadTokenDeclarations(
      projectDirectory,
      project.design.tokensFile,
      project.design.tokens,
    );
    const designComponents = await loadDesignComponents(
      projectDirectory,
      project,
    );
    const decisionLog = (
      await readNamedIdentifiedDecisions(stateDirectory)
    ).map((entry) => entry.record);
    const decisions = judgments(decisionLog);
    // Read-only: names are assigned once, when the run is finalized.
    const acknowledged = acknowledgementStamper({
      catalog: await loadReviewCatalog({ project: projectDirectory }),
      entries: acknowledgementEntries(decisionLog),
      projectDirectory: stateDirectory,
      now: new Date(),
    });
    const baseline = options.update
      ? undefined
      : await readLiveBaseline(projectDirectory, project, options.state);
    const browserVersion =
      options.page.context().browser()?.version() ?? "unknown";
    const origin = URL.canParse(url) ? new URL(url).origin : url;

    const newFindings: LiveFinding[] = [];
    for (const colorScheme of schemes) {
      const result = await captureLivePage({
        page: options.page,
        project,
        state,
        colorScheme,
        tokens,
        designComponents,
      });
      const tuple: ArtifactTuple = {
        flow,
        state,
        viewport,
        colorScheme,
        colorSchemeAxis,
        metadataUrl: { kind: "literal", origin, url },
        result,
      };
      const staging = await stagingDirectoryFor(run);
      let drafts: FindingDraft[];
      try {
        await writeTupleArtifacts({
          stagingDirectory: staging,
          tuple,
          source: ledger.source,
          browserVersion,
          fallbackTimestamp: new Date().toISOString(),
        });
        const loaded = await loadCaptureRun({
          runDirectory: staging,
          expectedFlow: flow.id,
        });
        const reviewed = runDeterministicChecks(
          loaded.tuples,
          [
            captureTupleKey({
              state: state.id,
              viewport: viewport.name,
              colorScheme,
            }),
          ],
          checks,
        );
        const built = buildDeterministicDrafts({
          config: checks,
          tuples: loaded.tuples,
          runId: run.runId,
          entries: reviewed.candidates,
          legacyColorScheme: project.capture.colorScheme,
        });
        const ruled = applyRulesToDrafts(built, context.rules);
        const kept = dedupeFindingDrafts(
          sortFindingDrafts(suppressFindingDrafts(ruled.kept, decisions).kept),
        ).map((draft, index) => ({
          ...draft,
          // A placeholder: finalizeRun names drafts through the registry.
          finding: {
            ...draft.finding,
            id: `draft-${options.state}-${colorScheme}-${index + 1}`,
          },
        }));
        const cropped = await attachCrops(
          staging,
          kept.map((draft) => draft.finding),
          loaded.tuples,
        );
        const stamped = await acknowledged.stamp(cropped);
        drafts = kept.map((draft, index) => ({
          ...draft,
          finding: stamped[index] as Finding,
        }));
      } catch (error) {
        await rm(staging, { recursive: true, force: true });
        throw error;
      }
      await publishLiveTuple(run, staging, {
        state: options.state,
        url,
        viewport: viewport.name,
        colorScheme,
        directory: tupleRelativeDirectory(tuple).split(/[\\/]/).join("/"),
        drafts,
      });

      // Acknowledged findings stay in the run, as review keeps them, but never fail.
      const open = drafts.filter(
        (draft) => draft.finding.acknowledgement === undefined,
      );
      if (options.update) {
        await recordLiveBaseline(
          projectDirectory,
          project,
          options.state,
          colorScheme,
          open.map((draft) =>
            liveBaselineEntry(draft.finding, draft.fingerprintAliases),
          ),
        );
        continue;
      }
      for (const draft of open) {
        const finding = draft.finding;
        if (!failsAt(finding.severity, failOn)) continue;
        if (
          isPreExisting(baseline, colorScheme, [
            finding.fingerprint,
            ...(draft.fingerprintAliases ?? []),
          ])
        )
          continue;
        newFindings.push(
          liveFinding(draft, run.runDirectory, projectDirectory),
        );
      }
    }
    return {
      pass: newFindings.length === 0,
      newFindings,
      runDirectory: run.runDirectory,
    };
  }
}

function liveFinding(
  draft: FindingDraft,
  runDirectory: string,
  projectDirectory: string,
): LiveFinding {
  const { finding } = draft;
  const summary = summarizeFinding(finding, { runDirectory }, projectDirectory);
  const screenshot =
    finding.evidence.screenshots.find((path) => path.includes("/crops/")) ??
    finding.evidence.screenshots[0];
  return {
    rule: finding.rule ?? finding.category,
    element: summary.selector ?? draft.selectorHint,
    measured: summary.problem,
    fix: summary.fix.join(" "),
    ...(screenshot === undefined
      ? {}
      : { crop: resolve(join(runDirectory, screenshot)) }),
  };
}
