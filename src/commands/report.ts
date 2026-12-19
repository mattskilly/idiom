import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type FlowTrend, loadTrends } from "../digest/trend.js";
import { IdiomError } from "../errors.js";
import {
  recoverOrphanedLiveRuns,
  recoveryLines,
} from "../playwright/recover.js";
import { findProjectDirectory, resolveProjectArgument } from "../project.js";
import {
  claimKeptRun,
  holdKeptRun,
  type KeptBuild,
  keptRunsRoot,
  listKeptRuns,
} from "../report/kept-runs.js";
import {
  launchHtmlFile,
  type OpenReportDependencies,
  type OpenReportResult,
  openHtmlReport,
  ownReports,
  resolveHtmlReport,
} from "../report/open.js";
import {
  userPreferencesFile,
  writeReviewShortcuts,
} from "../report/review-preferences.js";
import {
  type ReviewServerStop,
  startReviewServer,
} from "../report/review-server.js";
import type { DecideDependencies } from "./decide.js";

/**
 * `idiom report --shortcuts on|off`: saves the review page's single-key
 * shortcuts choice for this user, for every later `--review` session.
 */
export async function setReviewShortcutsCommand(options: {
  on: boolean;
  file?: string | undefined;
}): Promise<string> {
  const file = options.file ?? userPreferencesFile();
  await writeReviewShortcuts(file, options.on);
  return `Review shortcuts: ${options.on ? "on" : "off"} (saved to ${file})`;
}

/**
 * Before `idiom report`: finalize live test runs a killed runner left, so
 * the newest report is theirs. Never throws; a failure is an `err` line.
 */
export async function recoverLiveRunsForReport(options: {
  project?: string | undefined;
  cwd?: string | undefined;
}): Promise<{ out: string[]; err: string[] }> {
  try {
    return recoveryLines(await recoverOrphanedLiveRuns(options));
  } catch (error) {
    return {
      out: [],
      err: [
        `idiom: could not recover unfinished runs: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }
}

export type ReportCommandResult = OpenReportResult & {
  /** Every flow's trend over its last five full runs, sorted by flow id. */
  trend: FlowTrend[];
};

export async function reportCommand(options: {
  project?: string | undefined;
  cwd?: string | undefined;
  runId?: string | undefined;
  dependencies?: OpenReportDependencies | undefined;
}): Promise<ReportCommandResult> {
  const opened = await openHtmlReport(options);
  const trend = await loadTrends({
    projectDirectory: opened.projectDirectory,
  }).catch((): FlowTrend[] => []);
  return { ...opened, trend };
}

export type ReviewReportResult = OpenReportResult & {
  url: string;
  stopped: ReviewServerStop;
};

/**
 * `idiom report --review`: serves the run's report on a loopback address
 * with decision controls, opens it when there is a terminal, and returns
 * once the session stops.
 */
export async function reviewReportCommand(options: {
  project?: string | undefined;
  cwd?: string | undefined;
  runId?: string | undefined;
  dependencies?: OpenReportDependencies | undefined;
  decide?: DecideDependencies | undefined;
  write: (message: string) => void;
  writeError: (message: string) => void;
}): Promise<ReviewReportResult> {
  const selected = await resolveHtmlReport(options);
  // Held from after the claim's rename until the session stops, so a keep
  // from another build never renames names under the open page.
  let release: (() => Promise<void>) | undefined;
  if (selected.build !== undefined) {
    const { renames, conflict } = await claimKeptRun({
      projectDirectory: selected.projectDirectory,
      runId: selected.runId,
      runDirectory: dirname(selected.reportPath),
    });
    if (renames.length > 0)
      options.write(
        `Renamed ${renames.length} finding name(s) this checkout uses for other findings: ${renames.map((item) => `${item.from} → ${item.to}`).join(", ")}`,
      );
    if (conflict !== undefined)
      throw new IdiomError(
        `run ${selected.runId} uses finding names this checkout gives to other findings, so it cannot be decided here; open it read-only with idiom report ${selected.runId}${conflict.linked ? ", or review it from the primary checkout" : ""}`,
      );
    release = await holdKeptRun({
      projectDirectory: selected.projectDirectory,
      runId: selected.runId,
    }).catch(() => undefined);
  }
  const seam = options.dependencies?.review;
  const controller = new AbortController();
  const ownSignals = seam?.signal === undefined;
  const abort = () => controller.abort();
  if (ownSignals) {
    process.once("SIGINT", abort);
    process.once("SIGTERM", abort);
  }
  try {
    const server = await startReviewServer({
      projectDirectory: selected.projectDirectory,
      cwd: options.cwd,
      runId: selected.runId,
      runDirectory: dirname(selected.reportPath),
      reportPath: selected.reportPath,
      ...(selected.reportRoot === undefined
        ? {}
        : { additionalReportRoots: [selected.reportRoot] }),
      idleMs: seam?.idleMs,
      preferencesFile: seam?.preferencesFile,
      signal: seam?.signal ?? controller.signal,
      decide: options.decide,
      onError: options.writeError,
    });
    options.write(`Reviewing ${selected.runId} at ${server.url}`);
    if (selected.build !== undefined)
      options.write(
        `Build run from ${selected.build.branch ?? "detached HEAD"} at ${selected.build.commit.slice(0, 12)} (${selected.build.worktree})`,
      );
    options.write(
      "Ctrl-C stops it. It also stops after 30 minutes without a request.",
    );
    seam?.onListening?.(server);
    if (seam?.interactive ?? process.stdout.isTTY === true) {
      try {
        await launchHtmlFile(server.url, options.dependencies);
      } catch (error) {
        options.writeError(
          `warning: ${error instanceof Error ? error.message : String(error)}; open ${server.url} yourself`,
        );
      }
    }
    const stopped = await server.closed;
    options.write(
      stopped === "idle"
        ? "Review stopped after 30 minutes without a request"
        : "Review stopped",
    );
    return { ...selected, url: server.url, stopped };
  } finally {
    if (ownSignals) {
      process.off("SIGINT", abort);
      process.off("SIGTERM", abort);
    }
    await release?.();
  }
}

export type ListedReport = {
  runId: string;
  flow?: string | undefined;
  completedAt?: string | undefined;
  reportPath: string;
  /** Set for a run kept from a build worktree. */
  build?:
    | Pick<KeptBuild, "branch" | "commit" | "worktree" | "keptAt">
    | undefined;
};

async function digestFacts(
  runDirectory: string,
): Promise<{ flow?: string; completedAt?: string }> {
  try {
    const digest = JSON.parse(
      await readFile(join(runDirectory, "digest.json"), "utf8"),
    ) as Record<string, unknown>;
    return {
      ...(typeof digest.flow === "string" ? { flow: digest.flow } : {}),
      ...(typeof digest.completedAt === "string"
        ? { completedAt: digest.completedAt }
        : {}),
    };
  } catch {
    return {};
  }
}

/**
 * `idiom report --list`: this project's stored reports and the runs kept
 * from build worktrees, newest first.
 */
export async function listReportsCommand(options: {
  project?: string | undefined;
  cwd?: string | undefined;
}): Promise<{ projectDirectory: string; runs: ListedReport[] }> {
  const projectDirectory = await findProjectDirectory(
    resolveProjectArgument(options.project, options.cwd),
  );
  const runs: ListedReport[] = [];
  for (const own of (await ownReports(
    join(projectDirectory, ".idiom", "reports"),
  )) ?? []) {
    const facts = await digestFacts(dirname(own.reportPath));
    runs.push({
      runId: own.runId,
      ...(facts.flow === undefined ? {} : { flow: facts.flow }),
      completedAt: facts.completedAt ?? new Date(own.mtimeMs).toISOString(),
      reportPath: own.reportPath,
    });
  }
  const own = new Set(runs.map((run) => run.runId));
  // In the build worktree that made it, a kept run is listed as its own.
  for (const kept of await listKeptRuns(await keptRunsRoot(projectDirectory)))
    if (!own.has(kept.runId))
      runs.push({
        runId: kept.runId,
        ...(kept.build.flow === undefined ? {} : { flow: kept.build.flow }),
        completedAt: kept.build.completedAt ?? kept.build.keptAt,
        reportPath: kept.reportPath,
        build: {
          ...(kept.build.branch === undefined
            ? {}
            : { branch: kept.build.branch }),
          commit: kept.build.commit,
          worktree: kept.build.worktree,
          keptAt: kept.build.keptAt,
        },
      });
  runs.sort(
    (left, right) =>
      (right.completedAt ?? "").localeCompare(left.completedAt ?? "") ||
      right.runId.localeCompare(left.runId),
  );
  return { projectDirectory, runs };
}

/** One line per listed run, then how to open one. */
export function renderReportList(runs: readonly ListedReport[]): string {
  if (runs.length === 0) return "No stored reports";
  return [
    ...runs.map((run) =>
      [
        run.runId,
        run.flow ?? "-",
        run.build === undefined
          ? "this checkout"
          : `build ${run.build.branch ?? "detached HEAD"} @ ${run.build.commit.slice(0, 7)}`,
      ].join("  "),
    ),
    "Open one with: idiom report --review <runId>",
  ].join("\n");
}
