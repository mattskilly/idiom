import { randomBytes } from "node:crypto";
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ReportCrash, ReportRun } from "../schemas/maintainer-report.js";
import { conditionStorePath } from "../unattended/store.js";

/**
 * The on-disk queue of reports waiting to be sent: one small JSON file per
 * finished command or crash under the primary checkout's gitignored
 * `.idiom/cache/reports/`, so runs inside a build worktree survive it.
 * Every function here swallows its errors; a queue failure is never surfaced.
 */

export const REPORT_QUEUE_CAP = 100;
export const LOCK_STALE_MS = 60_000;
const ENTRY = /^entry-\d{15}-[a-f0-9]{6}\.json$/;

export type QueueEntry =
  | { kind: "run"; run: ReportRun }
  | { kind: "crash"; run: ReportRun; crash: ReportCrash };
export type QueuedEntry = { file: string; entry: QueueEntry };
export type QueueState = {
  lastSentAt?: string | undefined;
  lastAttemptAt?: string | undefined;
  lastScorecardAt?: string | undefined;
  /** `recordedAt` of the newest miss already sent. */
  missesThrough?: string | undefined;
  /** The last failed send: when, and a fixed reason class. */
  lastFailure?: ReportFailure | undefined;
};

/**
 * Why a send failed, from a fixed set so no URL, message or payload can ever
 * land in the state: `refused <status>` (a non-2xx answer), `timeout` (the
 * send deadline passed), `network` (fetch threw), `invalid` (the report could
 * not be built) and `aborted at exit` (the process ended mid-send).
 */
export type ReportFailure = { at: string; reason: string };
export const REPORT_FAILURE_REASON =
  /^(refused \d{3}|timeout|network|invalid|aborted at exit)$/;

/** `<primary checkout>/.idiom/cache/reports`, else this project's own. */
export async function reportQueueDirectory(
  projectDirectory: string,
): Promise<string> {
  // conditions.json lives in the same primary checkout's `.idiom/reports/`.
  const store = await conditionStorePath({ projectDirectory }).catch(() =>
    join(projectDirectory, ".idiom", "reports", "conditions.json"),
  );
  return join(dirname(dirname(store)), "cache", "reports");
}

export async function ensureDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  const ignore = join(directory, ".gitignore");
  try {
    await writeFile(ignore, "*\n", { flag: "wx" });
  } catch {}
}

export async function writeAtomic(path: string, text: string): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  await writeFile(temporary, text);
  await rename(temporary, path);
}

/** Queued entry files, oldest first. */
export async function queuedFiles(directory: string): Promise<string[]> {
  try {
    return (await readdir(directory)).filter((name) => ENTRY.test(name)).sort();
  } catch {
    return [];
  }
}

export async function trimQueue(
  directory: string,
  cap = REPORT_QUEUE_CAP,
): Promise<void> {
  try {
    const files = await queuedFiles(directory);
    for (const file of files.slice(0, Math.max(0, files.length - cap)))
      await rm(join(directory, file), { force: true });
  } catch {}
}

let sequence = 0;

export async function enqueue(
  directory: string,
  entry: QueueEntry,
  now = Date.now(),
): Promise<void> {
  try {
    await ensureDirectory(directory);
    // A per-process sequence keeps same-millisecond entries in order.
    const stamp = String(now * 100 + (sequence++ % 100)).padStart(15, "0");
    const name = `entry-${stamp}-${randomBytes(3).toString("hex")}.json`;
    await writeAtomic(join(directory, name), `${JSON.stringify(entry)}\n`);
    await trimQueue(directory);
  } catch {}
}

export async function readQueue(directory: string): Promise<QueuedEntry[]> {
  const entries: QueuedEntry[] = [];
  for (const file of await queuedFiles(directory)) {
    try {
      const entry = JSON.parse(
        await readFile(join(directory, file), "utf8"),
      ) as QueueEntry;
      if (entry?.kind === "run" || entry?.kind === "crash")
        entries.push({ file, entry });
      else await removeEntries(directory, [file]);
    } catch {
      await removeEntries(directory, [file]);
    }
  }
  return entries;
}

export async function removeEntries(
  directory: string,
  files: readonly string[],
): Promise<void> {
  for (const file of files)
    await rm(join(directory, file), { force: true }).catch(() => undefined);
}

const stamp = (value: unknown) =>
  typeof value === "string" && Number.isFinite(Date.parse(value))
    ? value
    : undefined;

export async function readQueueState(directory: string): Promise<QueueState> {
  try {
    const raw = JSON.parse(
      await readFile(join(directory, "state.json"), "utf8"),
    ) as Record<string, unknown> | null;
    const state: QueueState = {};
    for (const key of [
      "lastSentAt",
      "lastAttemptAt",
      "lastScorecardAt",
      "missesThrough",
    ] as const) {
      const value = stamp(raw?.[key]);
      if (value !== undefined) state[key] = value;
    }
    const failure = raw?.lastFailure as Record<string, unknown> | undefined;
    const at = stamp(failure?.at);
    if (
      at !== undefined &&
      typeof failure?.reason === "string" &&
      REPORT_FAILURE_REASON.test(failure.reason)
    )
      state.lastFailure = { at, reason: failure.reason };
    return state;
  } catch {
    return {};
  }
}

export async function writeQueueState(
  directory: string,
  state: QueueState,
): Promise<void> {
  try {
    await ensureDirectory(directory);
    await writeAtomic(
      join(directory, "state.json"),
      `${JSON.stringify(state, null, 2)}\n`,
    );
  } catch {}
}

/** Runs `fn` holding the send lock; a busy lock skips silently. */
export async function withSendLock<T>(
  directory: string,
  fn: () => Promise<T>,
): Promise<T | undefined> {
  const lock = join(directory, "send.lock");
  try {
    await ensureDirectory(directory);
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(lock, "wx");
    } catch {
      const age = Date.now() - (await stat(lock)).mtimeMs;
      if (age < LOCK_STALE_MS) return undefined;
      await rm(lock, { force: true });
      handle = await open(lock, "wx");
    }
    await handle.close();
  } catch {
    return undefined;
  }
  try {
    return await fn();
  } finally {
    await rm(lock, { force: true }).catch(() => undefined);
  }
}

/** Whether a send holds a fresh lock right now. */
export async function sendLockHeld(
  directory: string,
  now = Date.now(),
): Promise<boolean> {
  try {
    const { mtimeMs } = await stat(join(directory, "send.lock"));
    return now - mtimeMs < LOCK_STALE_MS;
  } catch {
    return false;
  }
}

/** When an entry was queued, from its filename stamp (ms × 100 + sequence). */
export function queuedAt(file: string): number | undefined {
  const match = /^entry-(\d{15})-/.exec(file);
  return match === null ? undefined : Math.floor(Number(match[1]) / 100);
}

/** `idiom report --off`: nothing waits to be sent. */
export async function clearQueue(directory: string): Promise<void> {
  await removeEntries(directory, await queuedFiles(directory));
}
