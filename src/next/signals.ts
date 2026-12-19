/**
 * What a bare `idiom` reads before it recommends anything. Every collector is
 * read-only and never throws: a signal it cannot read is recorded as unknown
 * (an `error` string) and the others still arrive.
 */
import { execFile } from "node:child_process";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { DEV_PORTS } from "../../plugins/claude/hooks/lib.mjs";
import { baselineDirectory, baselinePath } from "../baseline/store.js";
import {
  designContextPaths,
  projectPrefix,
} from "../changed/design-context.js";
import { classifyByPath } from "../changed/non-ui.js";
import { decisionViews } from "../decisions/log.js";
import { readNamedDecisionLog } from "../decisions/named.js";
import { type DigestRecord, readDigestRecord } from "../digest/record.js";
import { flowTrend } from "../digest/trend.js";
import {
  findOptionalProjectDirectory,
  resolveProjectArgument,
} from "../project.js";
import type { Project } from "../schemas/project.js";
import { conditionStorePath, openConditions } from "../unattended/store.js";
import { loadProjectContext } from "../validation.js";

const exec = promisify(execFile);

/**
 * The localhost ports a bare `idiom` tries when there is no project to name a
 * readyUrl: the template default (3000) and the defaults of the common dev
 * servers (Vite, Astro, generic 8080/8000, Angular).
 */
export const COMMON_DEV_PORTS: readonly number[] = DEV_PORTS;

/** The whole server probe's budget: every request shares it. */
export const PROBE_BUDGET_MS = 300;

/** How many paths a file list keeps; `count` is the total. */
const PATH_CAP = 10;

export type GitRunner = (cwd: string, args: string[]) => Promise<string>;

/** Test seams for the bare run and idiom_next. */
export type NextDependencies = {
  fetch?: typeof fetch | undefined;
  ports?: readonly number[] | undefined;
  probeBudgetMs?: number | undefined;
  now?: (() => Date) | undefined;
  /** Whether stdout is a terminal; defaults to process.stdout.isTTY. */
  interactive?: boolean | undefined;
  git?: GitRunner | undefined;
};

export type FileList = { count: number; paths: string[] };

export type FlowReportSignal = {
  flow: string;
  runId: string;
  completedAt: string;
  ageMs: number;
  commit: string;
  /** Whether the run captured a dirty tree. */
  dirty: boolean;
  open: { blocker: number; major: number; minor: number };
};

/**
 * The newest complete run of any flow at any scope. A partial run (`check
 * --changed`, `--gate`, `--states`, …) counts here: UI-change freshness is
 * measured against it, while open counts stay with each flow's full run.
 */
export type LatestReportSignal = {
  flow: string;
  runId: string;
  completedAt: string;
  ageMs: number;
  commit: string;
  dirty: boolean;
  scope: "full" | "partial";
};

export type ConditionSignal = {
  key: string;
  cause: string;
  line: string;
  flows: string[];
  advisory?: boolean | undefined;
};

export type NextSignals = {
  project: {
    found: boolean;
    directory: string | null;
    valid: boolean;
    error?: string | undefined;
  };
  flows: { ids: string[]; error?: string | undefined };
  server: {
    up: boolean;
    /** The first URL that answered, else the configured readyUrl when there is one. */
    url: string | null;
    probed: string[];
    budgetMs: number;
  };
  git: {
    repository: boolean;
    dirty: boolean;
    uiFiles: FileList;
    /** UI files changed since the latest report of any scope; null without a report. */
    uiFilesSinceReport: FileList | null;
    /**
     * The latest report's commit when it resolves and HEAD has moved past it:
     * the base `check --changed` needs so committed changes are in its set.
     * Null when the report is at HEAD (the dirty tree alone is the change).
     */
    changedBase: string | null;
    error?: string | undefined;
  };
  report: {
    /** The newest full-scope run across flows, with its open counts. */
    newest: FlowReportSignal | null;
    /** The newest complete run of any scope; what UI changes are measured against. */
    latest: LatestReportSignal | null;
    flows: FlowReportSignal[];
    error?: string | undefined;
  };
  baselines: { present: string[]; missing: string[]; error?: string };
  unattended: { open: ConditionSignal[]; error?: string | undefined };
};

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Git that never takes optional locks, so it never refreshes `.git/index`. */
export const readOnlyGit: GitRunner = async (cwd, args) =>
  (
    await exec("git", ["--no-optional-locks", ...args], {
      cwd,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    })
  ).stdout;

/**
 * GETs every URL in parallel under one shared budget. Any HTTP response means
 * a server is answering; its body is never read. Returns the first answering
 * URL in the given order.
 */
export async function probeServer(
  urls: readonly string[],
  options: { fetch?: typeof fetch | undefined; budgetMs?: number } = {},
): Promise<string | undefined> {
  const get = options.fetch ?? fetch;
  const budget = options.budgetMs ?? PROBE_BUDGET_MS;
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<"timeout">((done) => {
    timer = setTimeout(() => {
      controller.abort();
      done("timeout");
    }, budget);
  });
  const answered: boolean[] = urls.map(() => false);
  const probes = urls.map(async (url, index) => {
    try {
      const response = await get(url, {
        method: "GET",
        signal: controller.signal,
        redirect: "manual",
      });
      answered[index] = true;
      await response.body?.cancel().catch(() => undefined);
    } catch {
      // Refused, aborted or unreachable: not answering.
    }
  });
  try {
    await Promise.race([Promise.all(probes), deadline]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  const index = answered.indexOf(true);
  return index === -1 ? undefined : urls[index];
}

async function flowIds(projectDirectory: string): Promise<string[]> {
  try {
    return (await readdir(join(projectDirectory, ".idiom", "flows")))
      .filter((entry) => entry.endsWith(".json"))
      .map((entry) => entry.slice(0, -".json".length))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

const cap = (paths: string[]): FileList => ({
  count: paths.length,
  paths: paths.slice(0, PATH_CAP),
});

/** NUL-separated porcelain v1: `XY path`, renames followed by their source. */
function parseStatus(
  output: string,
): Array<{ path: string; untracked: boolean }> {
  const fields = output.split("\0");
  const entries: Array<{ path: string; untracked: boolean }> = [];
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index] ?? "";
    if (field.length < 4) continue;
    const code = field.slice(0, 2);
    entries.push({ path: field.slice(3), untracked: code === "??" });
    if (code.includes("R") || code.includes("C")) index += 1;
  }
  return entries;
}

/**
 * The repository paths, inside the project at `prefix`, that can change the
 * UI: not under `.idiom/`, not a non-UI file by path. Sorted and unique.
 */
export function uiRepoPaths(
  paths: string[],
  prefix: string,
  project?: Pick<Project, "design" | "checks"> | undefined,
): string[] {
  const inside = (path: string) =>
    prefix === "" || path.startsWith(`${prefix}/`);
  const local = (path: string) =>
    prefix === "" ? path : path.slice(prefix.length + 1);
  const design = project?.design ?? {
    designFile: "DESIGN.md",
    productFile: "PRODUCT.md",
  };
  const context = designContextPaths(design, prefix);
  const nonUi = project?.checks.gate?.nonUi ?? [];
  const candidates = [...new Set(paths)]
    .filter(inside)
    .filter((path) => !/(?:^|\/)\.idiom\//.test(local(path)))
    .sort();
  return classifyByPath(
    candidates.map((path) => ({ path: local(path), repoPath: path })),
    nonUi,
    [context.design, context.product],
  )
    .map((file, index) => ({ ...file, repoPath: candidates[index] ?? "" }))
    .filter((file) => file.ui)
    .map((file) => file.repoPath);
}

/** A repository's uncommitted UI files (tracked changes and untracked), repo-relative. */
export async function dirtyUiFiles(
  top: string,
  git: GitRunner = readOnlyGit,
): Promise<string[]> {
  const status = parseStatus(
    await git(top, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
  );
  return uiRepoPaths(
    status.map((entry) => entry.path),
    "",
  );
}

async function collectGit(options: {
  projectDirectory: string;
  project: Project | undefined;
  latest: LatestReportSignal | null;
  git: GitRunner;
}): Promise<NextSignals["git"]> {
  const { projectDirectory, git } = options;
  let top: string;
  try {
    top = (
      await git(projectDirectory, ["rev-parse", "--show-toplevel"])
    ).trim();
  } catch {
    return {
      repository: false,
      dirty: false,
      uiFiles: cap([]),
      uiFilesSinceReport: null,
      changedBase: null,
    };
  }
  const status = parseStatus(
    await git(top, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
  );
  const prefix = await projectPrefix(top, projectDirectory);
  const ui = (paths: string[]) => uiRepoPaths(paths, prefix, options.project);
  const dirtyUi = ui(status.map((entry) => entry.path));
  const result: NextSignals["git"] = {
    repository: true,
    dirty: status.length > 0,
    uiFiles: cap(dirtyUi),
    uiFilesSinceReport: null,
    changedBase: null,
  };
  const newest = options.latest;
  if (newest === null) return result;
  const since = Date.parse(newest.completedAt);
  const modifiedAfter = async (path: string) => {
    try {
      return (await stat(join(top, path))).mtimeMs > since;
    } catch {
      // Deleted since the report: a change only when the commit tells us so.
      return undefined;
    }
  };
  let resolves = false;
  try {
    await git(top, ["cat-file", "-e", `${newest.commit}^{commit}`]);
    resolves = true;
  } catch {
    resolves = false;
  }
  let candidates: string[];
  if (resolves) {
    const [head, report] = await Promise.all(
      ["HEAD", newest.commit].map(async (revision) =>
        (
          await git(top, ["rev-parse", "--verify", `${revision}^{commit}`])
        ).trim(),
      ),
    );
    if (head !== report) result.changedBase = newest.commit;
    const diff = (
      await git(top, ["diff", "--name-only", "-z", newest.commit, "--"])
    )
      .split("\0")
      .filter((path) => path.length > 0);
    candidates = ui([
      ...diff,
      ...status.filter((entry) => entry.untracked).map((entry) => entry.path),
    ]);
  } else candidates = dirtyUi;
  const kept: string[] = [];
  for (const path of candidates) {
    const after = await modifiedAfter(path);
    if (after === true || (after === undefined && resolves && !newest.dirty))
      kept.push(path);
  }
  result.uiFilesSinceReport = cap(kept);
  return result;
}

/**
 * Every complete run's digest, any scope. Read directly, never through the run
 * lifecycle: listing complete runs there can recover a crashed run, which
 * writes. A run still marked running is skipped.
 */
async function digestRecords(reports: string): Promise<DigestRecord[]> {
  let entries: string[];
  try {
    entries = await readdir(reports);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const records = await Promise.all(
    entries
      .filter((name) => /^\d{4}-\d{2}-\d{2}T/.test(name))
      .map(async (name) => {
        const directory = join(reports, name);
        const status = await readFile(join(directory, "run.json"), "utf8")
          .then((text) => (JSON.parse(text) as { status?: unknown }).status)
          .catch(() => undefined);
        if (status !== undefined && status !== "complete") return undefined;
        return readDigestRecord(directory);
      }),
  );
  return records.filter((record) => record !== undefined);
}

async function collectReports(
  projectDirectory: string,
  now: Date,
): Promise<NextSignals["report"]> {
  const [records, views] = await Promise.all([
    digestRecords(join(projectDirectory, ".idiom", "reports")),
    readNamedDecisionLog(projectDirectory)
      .then(decisionViews)
      .catch(() => decisionViews([])),
  ]);
  const flowNames = [...new Set(records.map((record) => record.flow))].sort();
  const flows = flowNames
    .map((flow) => {
      const point = flowTrend(flow, records, views, 1).runs.at(-1);
      if (point === undefined) return undefined;
      return {
        flow,
        runId: point.runId,
        completedAt: point.completedAt,
        ageMs: Math.max(0, now.getTime() - Date.parse(point.completedAt)),
        commit: point.commit,
        dirty: point.dirty,
        open: {
          blocker: point.blocker,
          major: point.major,
          minor: point.minor,
        },
      } satisfies FlowReportSignal;
    })
    .filter((flow) => flow !== undefined);
  const newest =
    [...flows].sort(
      (left, right) =>
        right.completedAt.localeCompare(left.completedAt) ||
        right.runId.localeCompare(left.runId),
    )[0] ?? null;
  const record = [...records].sort(
    (left, right) =>
      right.completedAt.localeCompare(left.completedAt) ||
      right.runId.localeCompare(left.runId),
  )[0];
  const latest: LatestReportSignal | null =
    record === undefined
      ? null
      : {
          flow: record.flow,
          runId: record.runId,
          completedAt: record.completedAt,
          ageMs: Math.max(0, now.getTime() - Date.parse(record.completedAt)),
          commit: record.commit,
          dirty: record.dirty,
          scope: record.scope,
        };
  return { newest, latest, flows };
}

async function collectBaselines(
  projectDirectory: string,
  project: Project | undefined,
  flows: string[],
): Promise<NextSignals["baselines"]> {
  const directory =
    project === undefined
      ? resolve(projectDirectory, ".idiom", "baselines")
      : baselineDirectory(projectDirectory, project);
  const present: string[] = [];
  const missing: string[] = [];
  for (const flow of flows) {
    let path: string;
    try {
      path = baselinePath(directory, flow);
    } catch {
      missing.push(flow);
      continue;
    }
    ((await exists(path)) ? present : missing).push(flow);
  }
  return { present, missing };
}

async function collectUnattended(
  projectDirectory: string,
): Promise<NextSignals["unattended"]> {
  const open = await openConditions(
    await conditionStorePath({ projectDirectory }),
  );
  return {
    open: open.map((entry) => ({
      key: entry.key,
      cause: entry.cause,
      line: entry.line,
      flows: entry.flows,
      ...(entry.advisory === true ? { advisory: true } : {}),
    })),
  };
}

async function guarded<T>(
  work: () => Promise<T>,
  fallback: (error: string) => T,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    return fallback(message(error));
  }
}

/** Every signal, collected in parallel; nothing is written. */
export async function collectSignals(options: {
  project?: string | undefined;
  cwd: string;
  dependencies?: NextDependencies | undefined;
}): Promise<NextSignals> {
  const dependencies = options.dependencies ?? {};
  const now = (dependencies.now ?? (() => new Date()))();
  const git = dependencies.git ?? readOnlyGit;
  const budgetMs = dependencies.probeBudgetMs ?? PROBE_BUDGET_MS;
  const start = resolveProjectArgument(options.project, options.cwd);
  const projectDirectory = await findOptionalProjectDirectory(start).catch(
    () => undefined,
  );

  let project: Project | undefined;
  let projectError: string | undefined;
  if (projectDirectory !== undefined) {
    try {
      project = (await loadProjectContext({ project: projectDirectory }))
        .project;
    } catch (error) {
      projectError = message(error);
    }
  }

  const urls =
    project !== undefined
      ? [project.server.readyUrl]
      : projectDirectory !== undefined
        ? []
        : (dependencies.ports ?? COMMON_DEV_PORTS).map(
            (port) => `http://localhost:${port}/`,
          );
  const directory = projectDirectory ?? start;

  // The probe's budget overlaps every other read.
  const serverSignal = guarded(
    async (): Promise<NextSignals["server"]> => {
      const answered = await probeServer(urls, {
        fetch: dependencies.fetch,
        budgetMs,
      });
      return {
        up: answered !== undefined,
        url: answered ?? project?.server.readyUrl ?? null,
        probed: urls,
        budgetMs,
      };
    },
    () => ({ up: false, url: null, probed: urls, budgetMs }),
  );
  const [flows, report, unattended] = await Promise.all([
    projectDirectory === undefined
      ? Promise.resolve<NextSignals["flows"]>({ ids: [] })
      : guarded(
          async () => ({ ids: await flowIds(projectDirectory) }),
          (error) => ({ ids: [], error }),
        ),
    projectDirectory === undefined
      ? Promise.resolve<NextSignals["report"]>({
          newest: null,
          latest: null,
          flows: [],
        })
      : guarded(
          () => collectReports(projectDirectory, now),
          (error) => ({ newest: null, latest: null, flows: [], error }),
        ),
    projectDirectory === undefined
      ? Promise.resolve<NextSignals["unattended"]>({ open: [] })
      : guarded(
          () => collectUnattended(projectDirectory),
          (error) => ({ open: [], error }),
        ),
  ]);

  const [gitSignal, baselines, server] = await Promise.all([
    guarded(
      () =>
        collectGit({
          projectDirectory: directory,
          project,
          latest: report.latest,
          git,
        }),
      (error) => ({
        repository: false,
        dirty: false,
        uiFiles: cap([]),
        uiFilesSinceReport: null,
        changedBase: null,
        error,
      }),
    ),
    projectDirectory === undefined
      ? Promise.resolve<NextSignals["baselines"]>({ present: [], missing: [] })
      : guarded(
          () => collectBaselines(projectDirectory, project, flows.ids),
          (error) => ({ present: [], missing: [], error }),
        ),
    serverSignal,
  ]);

  return {
    project: {
      found: projectDirectory !== undefined,
      directory: projectDirectory ?? null,
      valid: projectDirectory !== undefined && projectError === undefined,
      ...(projectError === undefined ? {} : { error: projectError }),
    },
    flows,
    server,
    git: gitSignal,
    report,
    baselines,
    unattended,
  };
}
