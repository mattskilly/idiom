import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import { constants } from "node:fs";
import {
  access,
  cp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { withFileLock } from "../file-lock.js";
import {
  compareStartTokens,
  hostIdentity,
  processAlive,
  processStartToken,
} from "../process-identity.js";
import { readGroups } from "../review/groups.js";
import { loadFindingNames } from "../review/names.js";
import { appendRenameLedger } from "../review/rename-ledger.js";
import { findingSchema } from "../schemas/finding.js";
import { primaryProjectDirectory } from "../unattended/store.js";
import type { GitTopology } from "../verify/baseline.js";
import { directoryBytes, formatGB, GB } from "./directory-size.js";
import {
  BUILD_FILE,
  findKeptRun,
  KEPT_RUNS_DIRECTORY,
  type KeptBuild,
  type KeptRename,
  type KeptRun,
  keptContainers,
  keptRun,
  listKeptRuns,
} from "./kept-layout.js";

export {
  findKeptRun,
  KEPT_RUNS_DIRECTORY,
  type KeptBuild,
  type KeptRename,
  type KeptRun,
  keptContainers,
  listKeptRuns,
} from "./kept-layout.js";

const execFileAsync = promisify(execFile);

/**
 * Check runs made in a linked worktree are kept in the primary checkout under
 * `.idiom/reports/.builds/<runId>/`: a `build.json` sidecar beside the run
 * directory, copied byte for byte except finding names the primary checkout
 * gives to other findings, which are renamed (and recorded in `build.json`).
 * The dot-name keeps them out of every reader of the primary's own runs.
 */
export const BUILD_RUNS_DEFAULTS = { keep: 30, days: 14, maxGB: 4 } as const;
const STAGE_PREFIX = ".tmp-";
const STAGE_STALE_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type BuildRunsConfig = {
  keep?: number | undefined;
  days?: number | undefined;
  maxGB?: number | undefined;
};

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** The kept-runs root this project reads: the primary checkout's, else its own. */
export async function keptRunsRoot(
  projectDirectory: string,
  gitTopology?: GitTopology | undefined,
): Promise<string> {
  const primary = await primaryProjectDirectory({
    projectDirectory,
    gitTopology,
  });
  return resolve(
    primary ?? projectDirectory,
    ".idiom",
    "reports",
    KEPT_RUNS_DIRECTORY,
  );
}

/** A readable run kept from a build worktree, by id; undefined when there is none. */
export async function keptRunFor(
  projectDirectory: string,
  runId: string,
  gitTopology?: GitTopology | undefined,
): Promise<KeptRun | undefined> {
  return findKeptRun(await keptRunsRoot(projectDirectory, gitTopology), runId);
}

async function git(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      encoding: "utf8",
    });
    const value = stdout.trim();
    return value === "" ? undefined : value;
  } catch {
    return undefined;
  }
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const text = (value: unknown) =>
  typeof value === "string" && value !== "" ? value : undefined;

/** A finished run worth keeping: complete (or unrecorded) with a report. */
async function keepable(runDirectory: string): Promise<boolean> {
  const run = await readJson(join(runDirectory, "run.json"));
  if (run.status !== undefined && run.status !== "complete") return false;
  return exists(join(runDirectory, "report.html"));
}

export type KeepBuildRunsDependencies = {
  copy?: ((source: string, target: string) => Promise<void>) | undefined;
  /** Moves a directory; `rename` from node:fs/promises by default. */
  rename?: ((source: string, target: string) => Promise<void>) | undefined;
  lockWaitMs?: number | undefined;
  /** Bytes a kept container takes on disk; `directoryBytes` by default. */
  sizeOf?: ((container: string) => Promise<number>) | undefined;
};

async function cloneTree(source: string, target: string): Promise<void> {
  try {
    await cp(source, target, {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
    });
  } catch (error) {
    // A copy-on-write clone may be refused across volumes; copy plainly.
    await rm(target, { recursive: true, force: true });
    if ((error as NodeJS.ErrnoException).code === "ENOSPC") throw error;
    await cp(source, target, { recursive: true });
  }
}

const HOLDS = ".holds";
const HOLD_FILE = /^(.+)\.(\d+)\.json$/;

/** A foreign host's hold is stale this long after it was written. */
const FOREIGN_HOLD_MAX_MS = DAY_MS;

/** Who is alive, and since when; a test seam over `process-identity`. */
export type HoldLiveness = {
  host?: string | undefined;
  isAlive?: ((pid: number) => boolean) | undefined;
  startOf?: ((pid: number) => Promise<string | undefined>) | undefined;
};

type HoldRecord = {
  pid: number;
  host: string;
  startedAt?: string | undefined;
  at?: string | undefined;
};

/**
 * Hold a kept run while a review session has it open, so a keep from another
 * build never renames names under a reviewer's page and never prunes the run.
 * The hold records this process's host and start token: once the process is
 * gone (or its pid is reused), the next read clears it. The returned release
 * removes it and never throws.
 */
export async function holdKeptRun(options: {
  projectDirectory: string;
  runId: string;
  gitTopology?: GitTopology | undefined;
  now?: (() => Date) | undefined;
  liveness?: HoldLiveness | undefined;
}): Promise<() => Promise<void>> {
  const holds = join(
    await keptRunsRoot(options.projectDirectory, options.gitTopology),
    HOLDS,
  );
  const file = join(holds, `${options.runId}.${process.pid}.json`);
  await mkdir(holds, { recursive: true });
  const startedAt = await (options.liveness?.startOf ?? processStartToken)(
    process.pid,
  );
  const record = {
    version: 1,
    pid: process.pid,
    host: options.liveness?.host ?? hostIdentity(),
    ...(startedAt === undefined ? {} : { startedAt }),
    at: (options.now ?? (() => new Date()))().toISOString(),
  };
  // Written whole, then renamed, so a reader never parses half a record. The
  // temporary name never matches HOLD_FILE.
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(record)}\n`);
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  return () => rm(file, { force: true }).catch(() => undefined);
}

async function readHold(file: string): Promise<HoldRecord | undefined> {
  try {
    const raw = JSON.parse(await readFile(file, "utf8")) as Record<
      string,
      unknown
    >;
    if (
      typeof raw.pid !== "number" ||
      !Number.isInteger(raw.pid) ||
      typeof raw.host !== "string"
    )
      return undefined;
    return {
      pid: raw.pid,
      host: raw.host,
      startedAt: typeof raw.startedAt === "string" ? raw.startedAt : undefined,
      at: typeof raw.at === "string" ? raw.at : undefined,
    };
  } catch {
    return undefined;
  }
}

/**
 * Whether a hold's session still runs. A legacy or unreadable record has only
 * its file name's pid; one from this host is checked against its start token
 * (an unknown comparison counts as live); one from another host lives until
 * it is a day old.
 */
async function holdLive(
  file: string,
  filePid: number,
  now: Date,
  liveness: HoldLiveness | undefined,
): Promise<boolean> {
  const isAlive = liveness?.isAlive ?? processAlive;
  const record = await readHold(file);
  if (record === undefined) return isAlive(filePid);
  if (record.host !== (liveness?.host ?? hostIdentity())) {
    let written = record.at === undefined ? Number.NaN : Date.parse(record.at);
    if (Number.isNaN(written))
      written = await stat(file).then(
        (info) => info.mtimeMs,
        () => Number.NaN,
      );
    return (
      !Number.isNaN(written) && now.getTime() - written < FOREIGN_HOLD_MAX_MS
    );
  }
  if (!isAlive(record.pid)) return false;
  if (record.startedAt === undefined) return true;
  const current = await (liveness?.startOf ?? processStartToken)(record.pid);
  return compareStartTokens(record.startedAt, current) !== "different";
}

/** Run ids a live review session holds; a dead session's hold is removed. */
async function heldKeptRuns(
  root: string,
  options: { now: Date; liveness?: HoldLiveness | undefined },
): Promise<Set<string>> {
  const held = new Set<string>();
  let names: string[];
  try {
    names = await readdir(join(root, HOLDS));
  } catch {
    return held;
  }
  for (const name of names) {
    const match = HOLD_FILE.exec(name);
    if (match === null) continue;
    const [, runId, pid] = match as unknown as [string, string, string];
    const file = join(root, HOLDS, name);
    if (await holdLive(file, Number(pid), options.now, options.liveness))
      held.add(runId);
    else await rm(file, { force: true }).catch(() => {});
  }
  return held;
}

/**
 * Keep this linked worktree's finished check runs in the primary checkout.
 * Never throws: any failure is one `warn` line and the run stays local only.
 * Each keep also renames older kept runs whose names the primary checkout
 * has since given to other findings (a late collision), unless an open
 * `idiom report --review` session holds the run: its claim renames it.
 */
export async function keepBuildRuns(options: {
  projectDirectory: string;
  runDirectories: readonly string[];
  /** The project's `buildRuns`, or a loader read only in a linked worktree. */
  config?:
    | BuildRunsConfig
    | (() => Promise<BuildRunsConfig | undefined>)
    | undefined;
  gitTopology?: GitTopology | undefined;
  now?: (() => Date) | undefined;
  warn: (line: string) => void;
  dependencies?: KeepBuildRunsDependencies | undefined;
}): Promise<void> {
  if (options.runDirectories.length === 0) return;
  const now = options.now ?? (() => new Date());
  const stages: string[] = [];
  try {
    const primary = await primaryProjectDirectory({
      projectDirectory: options.projectDirectory,
      gitTopology: options.gitTopology,
    });
    if (primary === undefined) return;
    const config =
      typeof options.config === "function"
        ? await options.config().catch(() => undefined)
        : options.config;
    const keep = config?.keep ?? BUILD_RUNS_DEFAULTS.keep;
    const days = config?.days ?? BUILD_RUNS_DEFAULTS.days;
    const maxGB = config?.maxGB ?? BUILD_RUNS_DEFAULTS.maxGB;
    if (keep === 0) return;
    const reports = resolve(primary, ".idiom", "reports");
    const root = join(reports, KEPT_RUNS_DIRECTORY);
    const [branch, commit, worktree] = await Promise.all([
      git(options.projectDirectory, ["symbolic-ref", "--short", "-q", "HEAD"]),
      git(options.projectDirectory, ["rev-parse", "HEAD"]),
      git(options.projectDirectory, ["rev-parse", "--show-toplevel"]),
    ]);
    const copy = options.dependencies?.copy ?? cloneTree;
    const staged: { runId: string; stage: string }[] = [];
    for (const runDirectory of new Set(
      options.runDirectories.map((directory) => resolve(directory)),
    )) {
      const runId = basename(runDirectory);
      if (!(await keepable(runDirectory))) continue;
      if (await exists(join(root, runId))) continue;
      const stage = join(root, `${STAGE_PREFIX}${runId}-${randomUUID()}`);
      stages.push(stage);
      await mkdir(stage, { recursive: true });
      await copy(runDirectory, join(stage, runId));
      const digest = await readJson(join(runDirectory, "digest.json"));
      const run = await readJson(join(runDirectory, "run.json"));
      const flow = text(digest.flow) ?? text(run.flow);
      const completedAt = text(digest.completedAt);
      const build: KeptBuild = {
        version: 1,
        runId,
        ...(flow === undefined ? {} : { flow }),
        ...(completedAt === undefined ? {} : { completedAt }),
        ...(branch === undefined ? {} : { branch }),
        commit: commit ?? "unknown",
        worktree: worktree ?? resolve(options.projectDirectory),
        keptAt: now().toISOString(),
      };
      await writeFile(
        join(stage, BUILD_FILE),
        `${JSON.stringify(build, null, 2)}\n`,
      );
      staged.push({ runId, stage });
    }
    if (staged.length === 0) return;
    await withFileLock(
      join(reports, `${KEPT_RUNS_DIRECTORY}.lock`),
      async () => {
        // Held runs are neither renamed nor pruned under a reviewer.
        const held = await heldKeptRuns(root, { now: now() });
        const moved: string[] = [];
        for (const { runId, stage } of staged) {
          const target = join(root, runId);
          if (await exists(target)) continue;
          await rename(stage, target);
          moved.push(runId);
        }
        // A failed rename keeps the copy as it is: still readable, and
        // renamed again when it is first reviewed from the primary. Older
        // kept runs heal here too (a late collision), except a run an open
        // review session holds: its claim renames it.
        if (moved.length > 0) {
          await renameCollisionsLocked({
            root,
            primaryProject: primary,
            runIds: [
              ...new Set([
                ...moved,
                ...(await keptContainers(root))
                  .map((path) => basename(path))
                  .filter((runId) => !held.has(runId)),
              ]),
            ],
            dependencies: options.dependencies,
          }).catch(() => undefined);
        }
        // Before pruning, so a run about to go is in the ledger first.
        await syncRenameLedger(root, primary);
        await pruneKeptRuns({
          root,
          primaryProject: primary,
          keep,
          days,
          maxGB,
          sizeOf: options.dependencies?.sizeOf,
          now: now(),
          warn: options.warn,
          held,
        });
      },
      {
        label: "kept build runs",
        ...(options.dependencies?.lockWaitMs === undefined
          ? {}
          : { waitMs: options.dependencies.lockWaitMs }),
      },
    );
  } catch (error) {
    options.warn(
      `idiom: check run not kept in the primary checkout: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    await Promise.all(
      stages.map((stage) =>
        rm(stage, { recursive: true, force: true }).catch(() => undefined),
      ),
    );
  }
}

const FINDING_NAME_TOKEN = /\bfinding-[1-9]\d*\b/g;
const FINDING_NAME = /^finding-[1-9]\d*$/;
const RENAMED_FILE = /\.(json|md|html)$/;

/** Prior renames chained with new ones: `A → B` then `B → C` is `A → C`. */
function mergeRenames(
  prior: readonly KeptRename[],
  added: readonly KeptRename[],
): KeptRename[] {
  const merged = prior.map((item) => ({ ...item }));
  for (const rename of added) {
    const chained = merged.find(
      (item) =>
        item.to === rename.from && item.fingerprint === rename.fingerprint,
    );
    if (chained === undefined) merged.push({ ...rename });
    else chained.to = rename.to;
  }
  return merged.filter((item) => item.from !== item.to);
}

/** Rewrite one kept container's names into a stage and swap it in place. */
async function renameContainer(
  root: string,
  container: string,
  build: KeptBuild,
  renames: readonly KeptRename[],
  dependencies?: KeepBuildRunsDependencies | undefined,
): Promise<void> {
  const move = dependencies?.rename ?? rename;
  const map = new Map(renames.map((item) => [item.from, item.to]));
  const stage = join(root, `${STAGE_PREFIX}${build.runId}-${randomUUID()}`);
  try {
    await cloneTree(container, stage);
    const runDirectory = join(stage, build.runId);
    for (const entry of await readdir(runDirectory, { withFileTypes: true })) {
      if (!entry.isFile() || !RENAMED_FILE.test(entry.name)) continue;
      const path = join(runDirectory, entry.name);
      const before = await readFile(path, "utf8");
      // One pass, so swapped names (12 → 15, 15 → 16) never chain.
      const after = before.replace(
        FINDING_NAME_TOKEN,
        (name) => map.get(name) ?? name,
      );
      if (after !== before) await writeFile(path, after);
    }
    const findings = findingSchema
      .array()
      .parse(
        JSON.parse(await readFile(join(runDirectory, "findings.json"), "utf8")),
      );
    const ids = findings.map((finding) => finding.id);
    if (new Set(ids).size !== ids.length)
      throw new Error(`renaming run ${build.runId} would repeat a name`);
    // Deferred findings are named only in groups.json; one name, one finding.
    const named = [
      ...findings,
      ...((await readGroups(runDirectory)) ?? []).flatMap(
        (group) => group.members,
      ),
    ];
    const owners = new Map<string, string>();
    for (const { id, fingerprint } of named) {
      if ((owners.get(id) ?? fingerprint) !== fingerprint)
        throw new Error(`renaming run ${build.runId} would repeat ${id}`);
      owners.set(id, fingerprint);
    }
    for (const rename of renames)
      if (owners.get(rename.to) !== rename.fingerprint)
        throw new Error(`renaming run ${build.runId} missed ${rename.from}`);
    const updated: KeptBuild = {
      ...build,
      renames: mergeRenames(build.renames ?? [], renames),
    };
    await writeFile(
      join(stage, BUILD_FILE),
      `${JSON.stringify(updated, null, 2)}\n`,
    );
    const old = `${stage}-old`;
    await move(container, old);
    try {
      await move(stage, container);
    } catch (error) {
      // Never leave the run only under a stage name the sweep deletes.
      await move(old, container).catch(() => {
        throw new Error(
          `renaming run ${build.runId} failed and its copy is at ${old}; move it back to ${container}`,
          { cause: error },
        );
      });
      throw error;
    }
    await rm(old, { recursive: true, force: true });
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Every finding name a run's top-level report files mention. */
async function runNameTokens(runDirectory: string): Promise<Set<string>> {
  const tokens = new Set<string>();
  for (const entry of await readdir(runDirectory, { withFileTypes: true })) {
    if (!entry.isFile() || !RENAMED_FILE.test(entry.name)) continue;
    const content = await readFile(join(runDirectory, entry.name), "utf8");
    for (const token of content.match(FINDING_NAME_TOKEN) ?? [])
      tokens.add(token);
  }
  return tokens;
}

/**
 * Renames for findings named only in groups.json (deferred past the model's
 * budget, so absent from findings.json and the registry's evidence): the
 * primary's name for the fingerprint, or a fresh name when this checkout or
 * another rename gives theirs to a different finding. Fresh names stay clear
 * of every name the run already mentions.
 */
async function deferredRenames(
  runDirectory: string,
  renames: readonly KeptRename[],
  registry: {
    nameOf: ReadonlyMap<string, string>;
    registryNames: ReadonlySet<string>;
    next: number;
  },
): Promise<KeptRename[]> {
  const groups = await readGroups(runDirectory).catch(() => undefined);
  if (groups === undefined) return [];
  const listed = new Set(
    (await runFindings(runDirectory)).map((item) => item.fingerprint),
  );
  const taken = new Set([
    ...registry.registryNames,
    ...(await runNameTokens(runDirectory)),
    ...renames.map((item) => item.to),
  ]);
  const incoming = new Set(renames.map((item) => item.to));
  let next = registry.next;
  const added: KeptRename[] = [];
  const seen = new Set<string>();
  for (const { id, fingerprint } of groups.flatMap((group) => group.members)) {
    if (listed.has(fingerprint) || seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    if (!FINDING_NAME.test(id)) continue;
    let to = registry.nameOf.get(fingerprint);
    if (
      to === undefined &&
      (registry.registryNames.has(id) || incoming.has(id))
    ) {
      while (taken.has(`finding-${next}`)) next += 1;
      to = `finding-${next}`;
      taken.add(to);
    }
    if (to !== undefined && to !== id)
      added.push({ from: id, to, fingerprint });
  }
  return added;
}

/** A loaded registry indexed for `deferredRenames`. */
function registryIndex(names: Awaited<ReturnType<typeof loadFindingNames>>) {
  const nameOf = new Map<string, string>();
  const registryNames = new Set<string>();
  for (const entry of names.registry.entries) {
    registryNames.add(entry.name);
    for (const fingerprint of entry.fingerprints)
      nameOf.set(fingerprint, entry.name);
  }
  return { nameOf, registryNames, next: names.registry.next };
}

/**
 * Rename kept runs' finding names the primary checkout gives to other
 * findings (or names differently). Called under the kept-runs lock; returns
 * the renames applied by run id. A run with a record no rename can fix is
 * left as it is.
 */
async function renameCollisionsLocked(options: {
  root: string;
  primaryProject: string;
  runIds?: readonly string[] | undefined;
  dependencies?: KeepBuildRunsDependencies | undefined;
}): Promise<Map<string, KeptRename[]>> {
  const applied = new Map<string, KeptRename[]>();
  const names = await loadFindingNames({
    projectDirectory: options.primaryProject,
    renameKept: true,
  });
  const conflicted = new Set(
    (names.keptConflicts ?? []).map((path) => resolve(path)),
  );
  const byRun = new Map<string, KeptRename[]>();
  for (const item of names.keptRenames ?? []) {
    const runDirectory = resolve(item.runDirectory);
    const runId = basename(runDirectory);
    if (resolve(dirname(runDirectory)) !== resolve(options.root, runId))
      continue;
    if (options.runIds !== undefined && !options.runIds.includes(runId))
      continue;
    if (conflicted.has(runDirectory)) continue;
    const list = byRun.get(runId) ?? [];
    list.push({ from: item.from, to: item.to, fingerprint: item.fingerprint });
    byRun.set(runId, list);
  }
  const registry = registryIndex(names);
  const runIds =
    options.runIds ??
    (await keptContainers(options.root)).map((path) => basename(path));
  for (const runId of new Set(runIds)) {
    const run = await keptRun(join(options.root, runId));
    if (run === undefined || conflicted.has(resolve(run.runDirectory)))
      continue;
    const renames = [
      ...(byRun.get(runId) ?? []),
      ...(await deferredRenames(
        run.runDirectory,
        byRun.get(runId) ?? [],
        registry,
      )),
    ];
    if (renames.length === 0) continue;
    await renameContainer(
      options.root,
      run.container,
      run.build,
      renames,
      options.dependencies,
    );
    // The applied renames themselves, not build.json's chained list: a
    // ticket already rewritten to an intermediate name needs that hop.
    await appendRenameLedger(
      options.primaryProject,
      renames.map((item) => ({ ...item, runId })),
    );
    applied.set(runId, renames);
  }
  return applied;
}

/**
 * Copy every readable kept run's `build.json` renames into the ledger, oldest
 * first: runs renamed by earlier releases, and lines lost to a working-tree
 * reset while the run still exists. Called under the kept-runs lock; never
 * throws.
 */
async function syncRenameLedger(
  root: string,
  primaryProject: string,
): Promise<void> {
  try {
    const runs = (await listKeptRuns(root)).reverse();
    await appendRenameLedger(
      primaryProject,
      runs.flatMap((run) =>
        (run.build.renames ?? []).map((item) => ({
          from: item.from,
          to: item.to,
          fingerprint: item.fingerprint,
          runId: run.runId,
        })),
      ),
      { restore: true },
    );
  } catch {
    // The ledger is restored on the next keep or claim.
  }
}

/**
 * Before a kept run is decided or planned from: rename its finding names the
 * primary checkout gives to other findings. Only the primary checkout renames
 * (a linked worktree's names differ, and the run would flip-flop).
 */
export async function renameKeptCollisions(options: {
  projectDirectory: string;
  runId: string;
  gitTopology?: GitTopology | undefined;
  dependencies?: KeepBuildRunsDependencies | undefined;
}): Promise<KeptRename[]> {
  if (
    (await primaryProjectDirectory({
      projectDirectory: options.projectDirectory,
      gitTopology: options.gitTopology,
    })) !== undefined
  )
    return [];
  const reports = resolve(options.projectDirectory, ".idiom", "reports");
  const root = join(reports, KEPT_RUNS_DIRECTORY);
  if ((await findKeptRun(root, options.runId)) === undefined) return [];
  const applied = await withFileLock(
    join(reports, `${KEPT_RUNS_DIRECTORY}.lock`),
    async () => {
      const primaryProject = resolve(options.projectDirectory);
      const renamed = await renameCollisionsLocked({
        root,
        primaryProject,
        runIds: [options.runId],
        dependencies: options.dependencies,
      });
      await syncRenameLedger(root, primaryProject);
      return renamed;
    },
    { label: "kept build runs" },
  );
  return applied.get(options.runId) ?? [];
}

/**
 * Whether this checkout gives one of a kept run's finding names to another
 * finding (after any rename), so the run cannot be decided or planned from
 * here. Deferred group members, named only in `groups.json`, count too: a
 * rename they would still need is a conflict. `linked` says whether the
 * primary checkout could do it instead.
 */
export async function keptRunConflict(options: {
  projectDirectory: string;
  runDirectory: string;
  gitTopology?: GitTopology | undefined;
}): Promise<{ linked: boolean } | undefined> {
  const real = (path: string) => realpath(path).catch(() => resolve(path));
  const run = await real(options.runDirectory);
  const names = await loadFindingNames({
    projectDirectory: options.projectDirectory,
    gitTopology: options.gitTopology,
  });
  const conflicts = await Promise.all((names.keptConflicts ?? []).map(real));
  if (
    !conflicts.includes(run) &&
    (await deferredRenames(options.runDirectory, [], registryIndex(names)))
      .length === 0
  )
    return undefined;
  return {
    linked:
      (await primaryProjectDirectory({
        projectDirectory: options.projectDirectory,
        gitTopology: options.gitTopology,
      })) !== undefined,
  };
}

/**
 * The gate before a kept run's names are written to (decided, reviewed or
 * planned from): rename the names the primary checkout gives to other
 * findings, then report whether any still conflict here. Callers word the
 * refusal for their own verb.
 */
export async function claimKeptRun(options: {
  projectDirectory: string;
  runId: string;
  runDirectory: string;
  gitTopology?: GitTopology | undefined;
  dependencies?: KeepBuildRunsDependencies | undefined;
}): Promise<{
  renames: KeptRename[];
  conflict: { linked: boolean } | undefined;
}> {
  const renames = await renameKeptCollisions(options);
  const conflict = await keptRunConflict(options);
  return { renames, conflict };
}

type DecisionMark = {
  fingerprint: string;
  findingId?: string | undefined;
  commit: string;
  at: string;
};
const PINNING = new Set(["accept", "reject", "acknowledge", "unacknowledge"]);

/** Decisions that can pin a run; `undefined` when the log cannot be read. */
async function decisionMarks(
  primaryProject: string,
): Promise<DecisionMark[] | undefined> {
  let raw: string;
  try {
    raw = await readFile(
      join(primaryProject, ".idiom", "decisions.jsonl"),
      "utf8",
    );
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : undefined;
  }
  const marks: DecisionMark[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return undefined;
    }
    if (
      typeof record.decision === "string" &&
      PINNING.has(record.decision) &&
      typeof record.fingerprint === "string" &&
      typeof record.commit === "string" &&
      typeof record.at === "string"
    )
      marks.push({
        fingerprint: record.fingerprint,
        ...(typeof record.findingId === "string"
          ? { findingId: record.findingId }
          : {}),
        commit: record.commit,
        at: record.at,
      });
  }
  return marks;
}

/** Each finding in a kept run as `<fingerprint>\u0000<commit>`. */
async function runOccurrences(run: KeptRun): Promise<Set<string>> {
  const keys = new Set<string>();
  const findings = await readJson(join(run.runDirectory, "findings.json"));
  const list = Array.isArray(findings)
    ? findings
    : Array.isArray(findings.findings)
      ? findings.findings
      : [];
  for (const finding of list as unknown[]) {
    if (typeof finding !== "object" || finding === null) continue;
    const { fingerprint, commit } = finding as Record<string, unknown>;
    if (typeof fingerprint === "string" && typeof commit === "string")
      keys.add(`${fingerprint}\u0000${commit}`);
  }
  const digest = await readJson(join(run.runDirectory, "digest.json"));
  if (typeof digest.commit === "string" && Array.isArray(digest.occurrences))
    for (const occurrence of digest.occurrences as unknown[]) {
      const fingerprint = (occurrence as Record<string, unknown> | null)
        ?.fingerprint;
      if (typeof fingerprint === "string")
        keys.add(`${fingerprint}\u0000${digest.commit}`);
    }
  return keys;
}

/** A run's findings as `{ id, fingerprint }`; empty when unreadable. */
async function runFindings(
  runDirectory: string,
): Promise<Array<{ id?: string; fingerprint: string }>> {
  let value: unknown;
  try {
    value = JSON.parse(
      await readFile(join(runDirectory, "findings.json"), "utf8"),
    );
  } catch {
    return [];
  }
  const list = Array.isArray(value) ? value : [];
  const findings: Array<{ id?: string; fingerprint: string }> = [];
  for (const item of list as unknown[]) {
    if (typeof item !== "object" || item === null) continue;
    const { id, fingerprint } = item as Record<string, unknown>;
    if (typeof fingerprint === "string")
      findings.push({
        ...(typeof id === "string" ? { id } : {}),
        fingerprint,
      });
  }
  return findings;
}

/** The primary checkout's own run directories, by run id. */
async function ownRunDirectories(
  primaryProject: string,
): Promise<Array<{ runId: string; runDirectory: string }>> {
  const reports = join(primaryProject, ".idiom", "reports");
  let entries: Dirent<string>[];
  try {
    entries = await readdir(reports, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => ({
      runId: entry.name,
      runDirectory: join(reports, entry.name),
    }));
}

type PinTest = (run: KeptRun) => Promise<boolean>;

/**
 * Whether a decision made at or after a run finished pins it: one on the same
 * fingerprint at the same commit, or one on a finding first seen in this run
 * (no run with an earlier id, kept or the primary's own, holds it).
 * Undefined when the decision log can't be read.
 */
async function decisionPins(
  primaryProject: string,
  runs: readonly KeptRun[],
): Promise<PinTest | undefined> {
  const marks = await decisionMarks(primaryProject);
  if (marks === undefined) return undefined;
  const others = [
    ...runs.map((run) => ({
      runId: run.runId,
      runDirectory: run.runDirectory,
    })),
    ...(await ownRunDirectories(primaryProject)),
  ];
  const prints = new Map<string, Promise<Set<string>>>();
  const printsOf = (runDirectory: string) => {
    let cached = prints.get(runDirectory);
    if (cached === undefined) {
      cached = runFindings(runDirectory).then(
        (findings) => new Set(findings.map((item) => item.fingerprint)),
      );
      prints.set(runDirectory, cached);
    }
    return cached;
  };
  const firstSeen = async (run: KeptRun, fingerprint: string) => {
    for (const other of others)
      if (
        other.runId.localeCompare(run.runId) < 0 &&
        (await printsOf(other.runDirectory)).has(fingerprint)
      )
        return false;
    return true;
  };
  return async (run) => {
    const since = Date.parse(run.build.completedAt ?? run.build.keptAt);
    const recent = marks.filter((mark) => Date.parse(mark.at) >= since);
    if (recent.length === 0) return false;
    const occurrences = await runOccurrences(run);
    if (
      recent.some((mark) =>
        occurrences.has(`${mark.fingerprint}\u0000${mark.commit}`),
      )
    )
      return true;
    for (const finding of await runFindings(run.runDirectory)) {
      const decided = recent.some(
        (mark) =>
          mark.fingerprint === finding.fingerprint ||
          (mark.findingId !== undefined && mark.findingId === finding.id),
      );
      if (decided && (await firstSeen(run, finding.fingerprint))) return true;
    }
    return false;
  };
}

/**
 * Drop kept runs past the newest `keep` or older than `days`, then, while the
 * rest take more than `maxGB` in total, the oldest of those (unreadable
 * containers first), with one line naming them. A container that can't be
 * read also goes once it is older than `days`. Never a run a decision pins
 * (`decisionPins`), nor one an open review session holds (`holdKeptRun`): it
 * goes on a later pass once the hold is gone. Both count toward the total, so
 * it can stay over the cap. Called under the kept-runs lock.
 */
export async function pruneKeptRuns(options: {
  root: string;
  primaryProject: string;
  keep: number;
  days: number;
  /** Total size cap in GB; no cap when absent. */
  maxGB?: number | undefined;
  sizeOf?: KeepBuildRunsDependencies["sizeOf"];
  now: Date;
  warn?: ((line: string) => void) | undefined;
  /** Run ids open review sessions hold; read from the holds when absent. */
  held?: ReadonlySet<string> | undefined;
  liveness?: HoldLiveness | undefined;
}): Promise<void> {
  let entries: Dirent<string>[] = [];
  try {
    entries = await readdir(options.root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries)
    if (entry.name.startsWith(STAGE_PREFIX)) {
      const path = join(options.root, entry.name);
      const age = await stat(path).then(
        (info) => options.now.getTime() - info.mtimeMs,
        () => 0,
      );
      if (age > STAGE_STALE_MS)
        await rm(path, { recursive: true, force: true });
    }
  const held =
    options.held ??
    (await heldKeptRuns(options.root, {
      now: options.now,
      liveness: options.liveness,
    }));
  const cutoff = options.now.getTime() - options.days * DAY_MS;
  const runs = await listKeptRuns(options.root);
  const readable = new Set(runs.map((run) => run.container));
  for (const container of await keptContainers(options.root)) {
    if (readable.has(container) || held.has(basename(container))) continue;
    const modified = await stat(container).then(
      (info) => info.mtimeMs,
      () => undefined,
    );
    if (modified === undefined || modified >= cutoff) continue;
    await rm(container, { recursive: true, force: true });
    options.warn?.(
      `idiom: removed unreadable kept run ${basename(container)} (no readable build.json or report.html) older than ${options.days} days`,
    );
  }
  // Decisions pin runs; undefined when the log can't be read, so nothing
  // readable is pruned.
  let loaded: Promise<PinTest | undefined> | undefined;
  const pinTest = () => {
    loaded ??= decisionPins(options.primaryProject, runs);
    return loaded;
  };
  const remove = (container: string) =>
    rm(container, { recursive: true, force: true });
  const removable = async (run: KeptRun) => {
    if (held.has(run.runId)) return false;
    const pinned = await pinTest();
    return pinned !== undefined && !(await pinned(run));
  };
  for (const [rank, run] of runs.entries())
    if (
      (rank >= options.keep || Date.parse(run.build.keptAt) < cutoff) &&
      (await removable(run))
    )
      await remove(run.container);

  if (options.maxGB === undefined) return;
  const sizeOf = options.sizeOf ?? directoryBytes;
  const sizes = new Map<string, number>();
  for (const container of await keptContainers(options.root))
    sizes.set(container, await sizeOf(container));
  const cap = options.maxGB * GB;
  let total = [...sizes.values()].reduce((sum, bytes) => sum + bytes, 0);
  if (total <= cap) return;
  const unreadable: { container: string; modified: number }[] = [];
  for (const container of sizes.keys())
    if (!readable.has(container) && !held.has(basename(container)))
      unreadable.push({
        container,
        modified: await stat(container).then(
          (info) => info.mtimeMs,
          () => 0,
        ),
      });
  unreadable.sort((left, right) => left.modified - right.modified);
  const removed: string[] = [];
  let freed = 0;
  const free = async (container: string) => {
    await remove(container);
    const bytes = sizes.get(container) ?? 0;
    total -= bytes;
    freed += bytes;
    removed.push(basename(container));
  };
  for (const { container } of unreadable) {
    if (total <= cap) break;
    await free(container);
  }
  for (const run of [...runs].reverse()) {
    if (total <= cap) break;
    if (sizes.has(run.container) && (await removable(run)))
      await free(run.container);
  }
  if (removed.length > 0)
    options.warn?.(
      `idiom: kept build runs exceeded buildRuns.maxGB (${options.maxGB} GB): removed ${removed.join(", ")}; freed ${formatGB(freed)}`,
    );
}
