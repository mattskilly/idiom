// Finishing live runs a stopped test run left behind. A runner killed outright
// (SIGKILL) never runs its exit handler, so its run keeps `live-run.json`
// without findings.json or a report, invisible to decide, report and rate.
// Each process that may write to a run records its pid, host and start token
// in the run's `.processes/` (./run.ts), including the finalizer itself.
// Finalize removes the records it saw last. A run none of whose recorded
// processes can still write is orphaned, and finalizing it here gives it
// findings.json, a report and its unfinished states.
//
// Never finalize under live work: a record from another host (a test run in
// a container sharing the project directory) cannot be checked here, so it
// counts as alive until the run has been idle for FOREIGN_HOST_ORPHAN_AGE_MS.
// A local pid with a comparable but different start token was reused: dead.
// A start token that cannot be compared counts as alive.
//
// The scan runs a third time under the run lock, ignoring the recoverer's own
// record: an exit-time finalizer that started but had not yet recorded itself
// when the scan ran may have finished the run meanwhile.
import { spawn } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { type LockOptions, withFileLock } from "../baseline/lock.js";
import {
  compareStartTokens,
  hostIdentity,
  processAlive,
  processStartToken,
} from "../process-identity.js";
import {
  findOptionalProjectDirectory,
  resolveProjectArgument,
} from "../project.js";
import { RECOVER_ENV } from "./env.js";
import {
  finalizeRun,
  LEDGER_FILE,
  LiveLedgerUnreadable,
  type LiveRun,
  LiveRunNotOrphaned,
  PENDING_DIRECTORY,
  RUN_LOCK_HEARTBEAT_MS,
  readRunProcesses,
  STAGING_DIRECTORY,
} from "./run.js";
import { finalizedRunSummary } from "./session.js";

/**
 * A run from before process records is orphaned once nothing in it changed
 * for this long: far beyond any test run.
 */
export const LEGACY_ORPHAN_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * A run recorded by a process on another host (or in a container with its
 * own pids) cannot be checked here. It is orphaned only once it has been
 * idle this long: no ledger write and no judgement begun or staged, by the
 * latest of `live-run.json`, `.pending` and `.staging` modification times.
 * Long on purpose: finalizing under live work loses judgements, a container
 * run stopped by SIGTERM finalizes itself, and clocks across a bind mount can
 * disagree by minutes. A macOS hostname that changes with the network makes
 * a local record look foreign too: recovery is delayed, never early.
 */
export const FOREIGN_HOST_ORPHAN_AGE_MS = 6 * 60 * 60 * 1000;

function hoursText(ms: number): string {
  const hours = ms / (60 * 60 * 1000);
  return `${hours} hour${hours === 1 ? "" : "s"}`;
}

type Liveness = {
  /** Whether a local process exists; a real check by default. */
  isAlive?: ((pid: number) => boolean) | undefined;
  /** A local process's start token; read from the OS by default. */
  startOf?: ((pid: number) => Promise<string | undefined>) | undefined;
  /** This host's identity, as records name it; this one by default. */
  host?: string | undefined;
  now?: (() => number) | undefined;
};

/** Why a run is orphaned. */
export type OrphanReason =
  | { reason: "stopped" }
  | { reason: "other-host-idle"; host: string };

async function modifiedAt(path: string): Promise<number | undefined> {
  return stat(path).then(
    (found) => found.mtimeMs,
    () => undefined,
  );
}

async function orphaned(
  runDirectory: string,
  options: Liveness,
  /** Record names to leave out: the recoverer's own, under the run lock. */
  ignoreRecords?: ReadonlySet<string>,
): Promise<OrphanReason | undefined> {
  const ledger = await modifiedAt(join(runDirectory, LEDGER_FILE));
  if (ledger === undefined) return undefined;
  const activity = async () =>
    [
      ledger,
      ...(await Promise.all(
        [
          join(runDirectory, PENDING_DIRECTORY),
          join(runDirectory, STAGING_DIRECTORY),
        ].map(modifiedAt),
      )),
    ].filter((time): time is number => time !== undefined);
  const now = (options.now ?? Date.now)();
  let records: Awaited<ReturnType<typeof readRunProcesses>> | undefined;
  try {
    records = await readRunProcesses({ runDirectory });
  } catch {
    records = undefined;
  }
  if (records !== undefined && ignoreRecords !== undefined) {
    const all = records.length;
    records = records.filter(({ name }) => !ignoreRecords.has(name));
    if (records.length < all && records.length === 0)
      // Only the recoverer's own record is left: whoever removed the others
      // finalized the run, unless it predates records (the scan before the
      // lock applied the age rule; our record has since touched the run).
      return (await modifiedAt(join(runDirectory, "findings.json"))) ===
        undefined
        ? { reason: "stopped" }
        : undefined;
  }
  if (records !== undefined) {
    if (records.length === 0) return undefined;
    const host = options.host ?? hostIdentity();
    const isAlive = options.isAlive ?? processAlive;
    const startOf = options.startOf ?? processStartToken;
    let foreign: string | undefined;
    for (const { record } of records) {
      if (record === undefined) {
        foreign ??= "an unreadable process record";
        continue;
      }
      if ("legacy" in record) {
        if (isAlive(record.pid)) return undefined;
        continue;
      }
      if (record.host !== host) {
        foreign ??= record.host;
        continue;
      }
      if (!isAlive(record.pid)) continue;
      if (record.startedAt === undefined) return undefined;
      const current = await startOf(record.pid);
      if (compareStartTokens(record.startedAt, current) !== "different")
        return undefined;
      // Reused: the recorded process is gone.
    }
    if (foreign === undefined) return { reason: "stopped" };
    const idle = (await activity()).every(
      (time) => now - time >= FOREIGN_HOST_ORPHAN_AGE_MS,
    );
    return idle ? { reason: "other-host-idle", host: foreign } : undefined;
  }
  // No process record: finalized cleanly, or opened before records existed.
  if ((await modifiedAt(join(runDirectory, "findings.json"))) !== undefined)
    return undefined;
  const times = [...(await activity()), await modifiedAt(runDirectory)].filter(
    (time): time is number => time !== undefined,
  );
  return times.every((time) => now - time >= LEGACY_ORPHAN_AGE_MS)
    ? { reason: "stopped" }
    : undefined;
}

export type OrphanedLiveRun = LiveRun & OrphanReason;

/** The project's live runs no process can still finish, oldest first. */
export async function findOrphanedLiveRuns(
  options: { projectDirectory: string } & Liveness,
): Promise<OrphanedLiveRun[]> {
  const reports = join(options.projectDirectory, ".idiom", "reports");
  let names: string[];
  try {
    names = (await readdir(reports, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
  const runs: OrphanedLiveRun[] = [];
  for (const runId of names) {
    const runDirectory = join(reports, runId);
    try {
      const why = await orphaned(runDirectory, options);
      if (why !== undefined)
        runs.push({
          runId,
          runDirectory,
          projectDirectory: options.projectDirectory,
          ...why,
        });
    } catch {
      // An unreadable entry is no run to recover.
    }
  }
  return runs;
}

/** Where a recovery failed when it failed before any one run. */
export type RecoveryStep = "project" | "scan" | "lock" | "recovery";

export type LiveRunRecovery = {
  recovered: Array<{
    runId: string;
    /** Why the run was orphaned. */
    reason: OrphanReason["reason"];
    /** The other host that left it, for `other-host-idle`. */
    host?: string | undefined;
    findingCount: number;
    unfinished: string[];
    reportPath?: string | undefined;
  }>;
  failed: Array<{
    /** The run that could not be finished; absent when recovery itself failed. */
    runId?: string | undefined;
    step?: RecoveryStep | undefined;
    message: string;
    /** Its `live-run.json` is unreadable: no retry can finish it. */
    ledgerUnreadable?: true | undefined;
  }>;
};

type RecoverOptions = {
  project?: string | undefined;
  cwd?: string | undefined;
  /** The project directory, when already resolved. */
  projectDirectory?: string | undefined;
  /** Merged into the `.live-recover.lock` options (a test seam). */
  lock?: Partial<LockOptions> | undefined;
  /** Finalizes each orphaned run (a test seam; `finalizeRun` by default). */
  finalize?: typeof finalizeRun | undefined;
} & Liveness;

async function projectDirectoryFor(
  options: Pick<RecoverOptions, "project" | "cwd" | "projectDirectory">,
): Promise<string | undefined> {
  return (
    options.projectDirectory ??
    findOptionalProjectDirectory(
      resolveProjectArgument(options.project, options.cwd),
    )
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Finalize every orphaned live run of the project. Under a project lock that
 * re-scans inside it, so two recoverers announce a run once, and each run is
 * checked again under its run lock, so a run an exit-time finalizer finished
 * meanwhile is left alone and not announced. Never throws: a
 * run that cannot be finalized, or a failure of recovery itself, is reported
 * in `failed`. The recovery lock beats while held; a recoverer that finds it
 * taken stops before the next run and reports a `recovery` failure.
 */
export async function recoverOrphanedLiveRuns(
  options: RecoverOptions = {},
): Promise<LiveRunRecovery> {
  const result: LiveRunRecovery = { recovered: [], failed: [] };
  let step: RecoveryStep = "project";
  try {
    const projectDirectory = await projectDirectoryFor(options);
    if (projectDirectory === undefined) return result;
    step = "scan";
    if (
      (await findOrphanedLiveRuns({ ...options, projectDirectory })).length ===
      0
    )
      return result;
    step = "lock";
    await withFileLock(
      join(projectDirectory, ".idiom", ".live-recover.lock"),
      {
        waitMs: 120_000,
        staleMs: 300_000,
        heartbeatMs: RUN_LOCK_HEARTBEAT_MS,
        pollMs: 50,
        describe: "live run recovery",
        ...options.lock,
      },
      async (held) => {
        step = "scan";
        const runs = await findOrphanedLiveRuns({
          ...options,
          projectDirectory,
        });
        step = "recovery";
        const finalize = options.finalize ?? finalizeRun;
        for (const run of runs) {
          // Outside the per-run catch: a lost lock ends the whole recovery.
          await held.assertHeld();
          try {
            const done = await finalize(run, {
              report: "always",
              proceed: async ({ records }) =>
                (await orphaned(
                  run.runDirectory,
                  options,
                  new Set(records),
                )) !== undefined,
            });
            result.recovered.push({
              runId: run.runId,
              reason: run.reason,
              ...(run.reason === "other-host-idle" ? { host: run.host } : {}),
              findingCount: done.findingCount,
              unfinished: done.unfinished,
              ...(done.htmlReportPath === undefined
                ? {}
                : { reportPath: done.htmlReportPath }),
            });
          } catch (error) {
            // Finished by another finalizer while we waited: nothing to say.
            if (error instanceof LiveRunNotOrphaned) continue;
            result.failed.push({
              runId: run.runId,
              message: messageOf(error),
              ...(error instanceof LiveLedgerUnreadable
                ? { ledgerUnreadable: true as const }
                : {}),
            });
          }
        }
      },
    );
  } catch (error) {
    result.failed.push({ step, message: messageOf(error) });
  }
  return result;
}

const STEP_PHRASES: Record<RecoveryStep, string | undefined> = {
  project: "finding the project",
  scan: "looking for unfinished runs",
  lock: "waiting for the recovery lock",
  recovery: undefined,
};

/** What a recovery prints: recovered runs to stdout, failures to stderr. */
export function recoveryLines(result: LiveRunRecovery): {
  out: string[];
  err: string[];
} {
  return {
    out: result.recovered.map((run) => {
      const summary = finalizedRunSummary(
        { runDirectory: join(".idiom", "reports", run.runId) },
        { ...run, htmlReportPath: run.reportPath },
      );
      const cause =
        run.reason === "other-host-idle"
          ? `a test run on another host (${run.host ?? "unknown"}) with no activity for ${hoursText(FOREIGN_HOST_ORPHAN_AGE_MS)}`
          : "a stopped test run";
      return `Idiom recovered run ${run.runId}, left unfinished by ${cause}: ${summary}`;
    }),
    err: result.failed.map((failure) => {
      if (failure.runId === undefined) {
        const phrase =
          failure.step === undefined ? undefined : STEP_PHRASES[failure.step];
        return `idiom: could not recover unfinished runs${phrase === undefined ? "" : ` (${phrase})`}: ${failure.message}`;
      }
      return failure.ledgerUnreadable === true
        ? `idiom: could not recover run ${failure.runId}: ${failure.message}; delete .idiom/reports/${failure.runId} to dismiss it`
        : `idiom: could not recover run ${failure.runId}: ${failure.message}; Idiom retries it the next time tests start or idiom doctor or idiom report runs`;
    }),
  };
}

/**
 * In the runner process, after it registers: look for orphaned runs without
 * waiting, and only when there are any, finalize them in a detached child
 * running `bundle` with RECOVER_ENV. Synchronous, and never throws: a failure
 * is one stderr line and the new run goes on.
 */
export function startOrphanRecovery(options: {
  cwd: string;
  bundle: string;
  scan?: ((cwd: string) => Promise<unknown[]>) | undefined;
  launch?: ((options: { cwd: string; bundle: string }) => void) | undefined;
  writeError?: ((line: string) => void) | undefined;
}): void {
  const writeError =
    options.writeError ??
    ((line: string) => {
      process.stderr.write(`${line}\n`);
    });
  const report = (error: unknown) => {
    try {
      writeError(
        `idiom: could not recover unfinished runs: ${error instanceof Error ? error.message : String(error)}`,
      );
    } catch {
      // Nowhere left to say it.
    }
  };
  try {
    const scan =
      options.scan ??
      (async (cwd: string) => {
        const projectDirectory = await projectDirectoryFor({ cwd });
        return projectDirectory === undefined
          ? []
          : findOrphanedLiveRuns({ projectDirectory });
      });
    const launch =
      options.launch ?? ((target) => launchRecovery(target, report));
    void scan(options.cwd)
      .then((orphans) => {
        if (orphans.length > 0)
          launch({ cwd: options.cwd, bundle: options.bundle });
      })
      .catch(report);
  } catch (error) {
    report(error);
  }
}

function launchRecovery(
  target: { cwd: string; bundle: string },
  report: (error: unknown) => void,
): void {
  const child = spawn(process.execPath, [target.bundle], {
    cwd: target.cwd,
    env: { ...process.env, [RECOVER_ENV]: target.cwd },
    stdio: "inherit",
    detached: true,
    windowsHide: true,
  });
  child.on("error", report);
  child.unref();
}
