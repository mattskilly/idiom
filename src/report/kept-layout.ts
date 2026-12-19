import type { Dirent } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";

/**
 * The layout of runs kept from build worktrees: `.idiom/reports/.builds/
 * <runId>/` holds a `build.json` sidecar beside the run directory. A leaf
 * module, so name loading and baseline discovery can read it without cycles.
 */
export const KEPT_RUNS_DIRECTORY = ".builds";
export const BUILD_FILE = "build.json";

export type KeptRename = { from: string; to: string; fingerprint: string };

export type KeptBuild = {
  version: 1;
  runId: string;
  flow?: string | undefined;
  completedAt?: string | undefined;
  /** Absent on a detached HEAD. */
  branch?: string | undefined;
  /** The worktree's HEAD, "unknown" when it could not be read. */
  commit: string;
  worktree: string;
  keptAt: string;
  /**
   * Finding names rewritten in the kept copy because the primary checkout
   * gives them to other findings; `from` is the name the build minted.
   */
  renames?: KeptRename[] | undefined;
};

export const keptBuildSchema = z.looseObject({
  version: z.literal(1),
  runId: z.string().min(1),
  flow: z.string().optional(),
  completedAt: z.string().optional(),
  branch: z.string().optional(),
  commit: z.string(),
  worktree: z.string(),
  keptAt: z.string(),
  renames: z
    .array(
      z.object({ from: z.string(), to: z.string(), fingerprint: z.string() }),
    )
    .optional(),
});

export type KeptRun = {
  runId: string;
  runDirectory: string;
  reportPath: string;
  /** `.builds/<runId>`: a report root holding just this run. */
  container: string;
  build: KeptBuild;
};

/** Kept containers under a root, sorted by run id; no reads beyond readdir. */
export async function keptContainers(root: string): Promise<string[]> {
  let entries: Dirent<string>[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort()
    .map((name) => join(root, name));
}

async function readBuild(container: string): Promise<KeptBuild | undefined> {
  try {
    const parsed = keptBuildSchema.parse(
      JSON.parse(await readFile(join(container, BUILD_FILE), "utf8")),
    );
    if (parsed.runId !== basename(container)) return undefined;
    return parsed as KeptBuild;
  } catch {
    return undefined;
  }
}

/** The readable run in a container: `build.json` and `report.html` present. */
export async function keptRun(container: string): Promise<KeptRun | undefined> {
  const build = await readBuild(container);
  if (build === undefined) return undefined;
  const runDirectory = join(container, build.runId);
  const reportPath = join(runDirectory, "report.html");
  try {
    if (!(await lstat(reportPath)).isFile()) return undefined;
  } catch {
    return undefined;
  }
  return { runId: build.runId, runDirectory, reportPath, container, build };
}

const newestFirst = (left: KeptRun, right: KeptRun) =>
  right.build.keptAt.localeCompare(left.build.keptAt) ||
  right.runId.localeCompare(left.runId);

/** Every readable kept run, newest first. */
export async function listKeptRuns(root: string): Promise<KeptRun[]> {
  const runs = (
    await Promise.all((await keptContainers(root)).map(keptRun))
  ).filter((run) => run !== undefined);
  return runs.sort(newestFirst);
}

export async function findKeptRun(
  root: string,
  runId: string,
): Promise<KeptRun | undefined> {
  if (
    runId === "" ||
    runId.startsWith(".") ||
    runId.includes("/") ||
    runId.includes("\\")
  )
    return undefined;
  return keptRun(join(root, runId));
}
