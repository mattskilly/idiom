// One Idiom run per `playwright test` invocation. Playwright forks every
// worker from one runner process, so workers share `process.ppid`; they meet
// in a session file keyed by that pid and the project.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { withFileLock } from "../baseline/lock.js";
import { loadProjectContext } from "../validation.js";
import { type LiveRun, openRun } from "./run.js";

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
  })
  .strict();

type Session = z.infer<typeof sessionSchema>;

export type SessionOptions = {
  runnerPid: number;
  cwd?: string | undefined;
  /** Where session files live; the OS temp directory by default. */
  directory?: string | undefined;
  now?: (() => number) | undefined;
};

/**
 * Outside the project on purpose: every `.idiom/reports` walker treats a
 * directory there as a run, and the project's tree stays clean.
 */
export function defaultSessionDirectory(): string {
  return join(tmpdir(), "idiom-playwright-sessions");
}

async function sessionPath(options: SessionOptions): Promise<string> {
  const { projectDirectory } = await loadProjectContext({ cwd: options.cwd });
  const project = createHash("sha256")
    .update(projectDirectory)
    .digest("hex")
    .slice(0, 16);
  return join(
    options.directory ?? defaultSessionDirectory(),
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
  return stat(session.run.runDirectory).then(
    (found) => found.isDirectory(),
    () => false,
  );
}

/** Join this runner's run, opening it if this worker is the first. */
export async function joinSession(options: SessionOptions): Promise<LiveRun> {
  const path = await sessionPath(options);
  await mkdir(join(path, ".."), { recursive: true });
  const now = options.now ?? Date.now;
  return withSessionLock(path, async () => {
    const existing = await readSession(path);
    if (existing !== undefined && (await joinable(existing, now()))) {
      await writeSession(path, {
        ...existing,
        active: existing.active + 1,
        emptiedAt: undefined,
      });
      return existing.run;
    }
    const run = await openRun({ cwd: options.cwd });
    await writeSession(path, {
      version: 1,
      runnerPid: options.runnerPid,
      run,
      active: 1,
    });
    return run;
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
