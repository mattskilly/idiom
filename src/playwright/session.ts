// One Idiom run per `playwright test` invocation. Playwright forks every
// worker from one runner process, so workers share `process.ppid`; they meet
// in a session file keyed by that pid and the project.
//
// The runner process loads `@mattskilly/idiom/playwright` too, before it forks
// workers. There it writes a runner marker with a fresh token and, when it
// exits, finalizes each session carrying that token: once, after every worker,
// including restarted and killed ones. It also puts the token in its
// environment, which every worker inherits: a worker trusts the marker only
// when the tokens match, so a marker a killed runner left under a pid the OS
// later reused is ignored and removed. Each runner start also sweeps markers
// (and their sessions) of runner pids that no longer exist. Without a trusted
// marker (tests loaded out of process), the last worker to leave finalizes.
//
// Every join also records the runner and worker processes in the run
// directory's `.processes/` (pid, host and start token). Finalize records
// itself too, then removes, as its last step, only the records it saw when it
// began, so a worker rejoining during finalize keeps its own. A runner killed
// outright never finalizes, so ./recover.ts finalizes a run none of whose
// recorded processes can write.
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { withFileLock } from "../baseline/lock.js";
import { processAlive } from "../process-identity.js";
import { loadProjectContext } from "../validation.js";
import {
  type FinalizedLiveRun,
  finalizeRun,
  type LiveRun,
  openRun,
  readLedger,
  recordRunProcesses,
} from "./run.js";

export { processAlive } from "../process-identity.js";

/** A worker Playwright restarts after a failure rejoins within this window. */
export const REJOIN_WINDOW_MS = 30_000;

const sessionSchema = z
  .object({
    version: z.literal(1),
    runnerPid: z.number().int(),
    run: z
      .object({
        runId: z.string().min(1),
        runDirectory: z.string().min(1),
        projectDirectory: z.string().min(1),
      })
      .strict(),
    active: z.number().int().min(0),
    emptiedAt: z.number().optional(),
    /** The runner marker's token: the runner process finalizes this run. */
    runnerToken: z.string().optional(),
    /** Pids of the workers that joined under the runner's token. */
    workerPids: z.array(z.number().int()).optional(),
  })
  .strict();

const markerSchema = z
  .object({
    version: z.literal(1),
    pid: z.number().int(),
    token: z.string().min(1),
  })
  .strict();

type Session = z.infer<typeof sessionSchema>;

export type SessionOptions = {
  runnerPid: number;
  cwd?: string | undefined;
  /** Where session files live; the OS temp directory by default. */
  directory?: string | undefined;
  now?: (() => number) | undefined;
  /** The joining worker's pid; this process's by default. */
  workerPid?: number | undefined;
  /** The token this worker inherited from its runner process. */
  runnerToken?: string | undefined;
  /** The host process records name; this one by default (a test seam). */
  host?: string | undefined;
  /** Each pid's start token; read from the OS by default (a test seam). */
  startOf?: ((pid: number) => Promise<string | undefined>) | undefined;
};

/**
 * Outside the project on purpose: every `.idiom/reports` walker treats a
 * directory there as a run, and the project's tree stays clean.
 */
export function defaultSessionDirectory(): string {
  return join(tmpdir(), "idiom-playwright-sessions");
}

function sessionDirectory(options: { directory?: string | undefined }) {
  return options.directory ?? defaultSessionDirectory();
}

export function runnerMarkerPath(directory: string, pid: number): string {
  return join(directory, `runner-${pid}.json`);
}

function readMarker(
  directory: string,
  pid: number,
): z.infer<typeof markerSchema> | undefined {
  try {
    const parsed = markerSchema.safeParse(
      JSON.parse(readFileSync(runnerMarkerPath(directory, pid), "utf8")),
    );
    return parsed.success && parsed.data.pid === pid ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

type RunnerOptions = {
  pid: number;
  directory?: string | undefined;
  /** Whether a process exists; a real liveness check by default. */
  isAlive?: ((pid: number) => boolean) | undefined;
};

/**
 * Remove the markers of runner processes that no longer exist (killed before
 * their exit handler ran), with the sessions opened under their tokens.
 * Best-effort: a failure here never stops a run from starting.
 */
function sweepDeadRunners(directory: string, options: RunnerOptions): void {
  const isAlive = options.isAlive ?? processAlive;
  try {
    const names = readdirSync(directory);
    for (const name of names) {
      const match = /^runner-(\d+)\.json$/.exec(name);
      if (match === null) continue;
      const pid = Number(match[1]);
      if (pid === options.pid || isAlive(pid)) continue;
      const marker = readMarker(directory, pid);
      if (marker !== undefined)
        for (const session of names) {
          if (
            session.startsWith("runner-") ||
            !session.endsWith(`-${pid}.json`)
          )
            continue;
          const path = join(directory, session);
          try {
            const parsed = sessionSchema.safeParse(
              JSON.parse(readFileSync(path, "utf8")),
            );
            if (!parsed.success || parsed.data.runnerToken !== marker.token)
              continue;
            rmSync(path, { force: true });
            rmSync(`${path}.lock`, { recursive: true, force: true });
          } catch {
            // An unreadable session belongs to no marker.
          }
        }
      rmSync(join(directory, name), { force: true });
    }
  } catch {
    // Leftovers stay; workers still ignore a marker without their token.
  }
}

/**
 * In the runner process: announce that this process finalizes its workers'
 * runs. A fresh token, so a session left under a reused pid is never joined.
 * First sweeps what runners that no longer exist left behind.
 */
export function registerRunner(options: RunnerOptions): { token: string } {
  const directory = sessionDirectory(options);
  mkdirSync(directory, { recursive: true });
  sweepDeadRunners(directory, options);
  const token = randomUUID();
  const path = runnerMarkerPath(directory, options.pid);
  const temporary = `${path}.${token}.tmp`;
  writeFileSync(
    temporary,
    `${JSON.stringify({ version: 1, pid: options.pid, token })}\n`,
  );
  try {
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
  return { token };
}

/** The session files this runner's workers opened under its current token. */
export function runnerSessions(options: RunnerOptions): string[] {
  const directory = sessionDirectory(options);
  const marker = readMarker(directory, options.pid);
  if (marker === undefined) return [];
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return [];
  }
  return names
    .filter(
      (name) =>
        name.endsWith(`-${options.pid}.json`) && !name.startsWith("runner-"),
    )
    .map((name) => join(directory, name))
    .filter((path) => {
      try {
        const parsed = sessionSchema.safeParse(
          JSON.parse(readFileSync(path, "utf8")),
        );
        return parsed.success && parsed.data.runnerToken === marker.token;
      } catch {
        return false;
      }
    })
    .sort();
}

/**
 * Whether a worker that joined one of this runner's runs is still alive, and
 * so may still write. A pid the OS reused counts as alive: never finalize
 * early.
 */
export function runnerWorkersAlive(options: RunnerOptions): boolean {
  return runnerSessions(options).some((path) => {
    let pids: number[];
    try {
      pids =
        sessionSchema.parse(JSON.parse(readFileSync(path, "utf8")))
          .workerPids ?? [];
    } catch {
      return false;
    }
    return pids.some(processAlive);
  });
}

export function unregisterRunner(options: RunnerOptions): void {
  rmSync(runnerMarkerPath(sessionDirectory(options), options.pid), {
    force: true,
  });
}

async function sessionPath(options: SessionOptions): Promise<string> {
  const { projectDirectory } = await loadProjectContext({ cwd: options.cwd });
  const project = createHash("sha256")
    .update(projectDirectory)
    .digest("hex")
    .slice(0, 16);
  return join(
    sessionDirectory(options),
    `${project}-${options.runnerPid}.json`,
  );
}

async function readSession(path: string): Promise<Session | undefined> {
  try {
    const parsed = sessionSchema.safeParse(
      JSON.parse(await readFile(path, "utf8")),
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

async function writeSession(path: string, session: Session): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(session)}\n`);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function withSessionLock<T>(path: string, work: () => Promise<T>) {
  return withFileLock(
    `${path}.lock`,
    {
      waitMs: 60_000,
      staleMs: 120_000,
      pollMs: 25,
      describe: "playwright session",
    },
    work,
  );
}

function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );
}

async function joinable(
  session: Session | undefined,
  now: number,
): Promise<boolean> {
  if (session === undefined) return false;
  // A reused runner pid finds an old session: join only a live one.
  const recent =
    session.active > 0 ||
    (session.emptiedAt !== undefined &&
      now - session.emptiedAt < REJOIN_WINDOW_MS);
  if (!recent) return false;
  return isDirectory(session.run.runDirectory);
}

/** Who finalizes a joined run: the runner process, or the last worker. */
export type Finalizer = "runner" | "workers";

/** Join this runner's run, opening it if this worker is the first. */
export async function joinSession(
  options: SessionOptions,
): Promise<{ run: LiveRun; finalizer: Finalizer }> {
  const path = await sessionPath(options);
  await mkdir(join(path, ".."), { recursive: true });
  const directory = sessionDirectory(options);
  const marker = readMarker(directory, options.runnerPid);
  // A marker is this worker's runner's only with the token it inherited.
  // Otherwise a runner killed before its exit handler left it, and the OS
  // reused its pid for this run's runner, which never registered.
  const own = marker !== undefined && marker.token === options.runnerToken;
  if (marker !== undefined && !own)
    try {
      rmSync(runnerMarkerPath(directory, options.runnerPid), { force: true });
    } catch {
      // Left in place it is still ignored, and swept by the next runner.
    }
  const now = options.now ?? Date.now;
  const workerPid = options.workerPid ?? process.pid;
  const joined = async (run: LiveRun, finalizer: Finalizer) => {
    await recordRunProcesses(run, [options.runnerPid, workerPid], {
      host: options.host,
      startOf: options.startOf,
    });
    return { run, finalizer };
  };
  return withSessionLock(path, async () => {
    const existing = await readSession(path);
    if (own) {
      if (
        existing?.runnerToken === marker.token &&
        (await isDirectory(existing.run.runDirectory))
      ) {
        const workerPids = existing.workerPids ?? [];
        if (!workerPids.includes(workerPid))
          await writeSession(path, {
            ...existing,
            workerPids: [...workerPids, workerPid],
          });
        return joined(existing.run, "runner");
      }
      const run = await openRun({ cwd: options.cwd, pid: workerPid });
      await writeSession(path, {
        version: 1,
        runnerPid: options.runnerPid,
        run,
        active: 0,
        runnerToken: marker.token,
        workerPids: [workerPid],
      });
      return joined(run, "runner");
    }
    // A session under a runner token is a dead runner's: replace it.
    if (
      existing !== undefined &&
      existing.runnerToken === undefined &&
      (await joinable(existing, now()))
    ) {
      await writeSession(path, {
        ...existing,
        active: existing.active + 1,
        emptiedAt: undefined,
      });
      return joined(existing.run, "workers");
    }
    const run = await openRun({ cwd: options.cwd, pid: workerPid });
    await writeSession(path, {
      version: 1,
      runnerPid: options.runnerPid,
      run,
      active: 1,
    });
    return joined(run, "workers");
  });
}

/** Leave the run; `last` is true for the worker that empties it. */
export async function leaveSession(
  options: SessionOptions,
): Promise<{ last: boolean }> {
  const path = await sessionPath(options);
  const now = options.now ?? Date.now;
  return withSessionLock(path, async () => {
    const existing = await readSession(path);
    if (existing === undefined) return { last: true };
    const active = Math.max(0, existing.active - 1);
    await writeSession(path, {
      ...existing,
      active,
      ...(active === 0 ? { emptiedAt: now() } : {}),
    });
    return { last: active === 0 };
  });
}

export type FinalizedSession = {
  run: LiveRun;
  done: FinalizedLiveRun;
  /** How many state and scheme tuples the run holds. */
  tuples: number;
};

/**
 * Finalize the run a session file names, then remove the session. A missing
 * or unreadable session (already finalized) returns undefined.
 */
export async function finalizeSession(
  path: string,
): Promise<FinalizedSession | undefined> {
  const session = await readSession(path);
  if (session === undefined) return undefined;
  if (!(await isDirectory(session.run.runDirectory))) {
    await removeSession(path);
    return undefined;
  }
  const done = await finalizeRun(session.run);
  const tuples = (await readLedger(session.run)).tuples.length;
  await removeSession(path);
  return { run: session.run, done, tuples };
}

async function removeSession(path: string): Promise<void> {
  await rm(path, { force: true });
  await rm(`${path}.lock`, { recursive: true, force: true });
}

/** The parts after a run's id: findings, unfinished states, where to look. */
export function finalizedRunSummary(
  run: Pick<LiveRun, "runDirectory">,
  done: Pick<
    FinalizedLiveRun,
    "findingCount" | "unfinished" | "htmlReportPath"
  >,
): string {
  const parts = [
    `${done.findingCount} finding${done.findingCount === 1 ? "" : "s"}`,
  ];
  if (done.unfinished.length > 0)
    parts.push(
      `${done.unfinished.length} state${done.unfinished.length === 1 ? "" : "s"} unfinished: ${done.unfinished.join(", ")}`,
    );
  parts.push(done.htmlReportPath ?? run.runDirectory);
  return parts.join(" · ");
}

/**
 * The line a finalized run is announced with, or undefined when the run
 * judged nothing and left nothing unfinished.
 */
export function announcement(finalized: FinalizedSession): string | undefined {
  const { run, done, tuples } = finalized;
  if (tuples === 0 && done.unfinished.length === 0) return undefined;
  return `Idiom run ${run.runId}: ${finalizedRunSummary(run, done)}`;
}
