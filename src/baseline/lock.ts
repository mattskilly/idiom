import { randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { hostname } from "node:os";
import { dirname } from "node:path";
import { formatCritiqueTimeout } from "../duration.js";
import { IdiomError } from "../errors.js";
import { hostIdentity } from "../process-identity.js";

export type LockOptions = {
  /** How long to wait for a live holder before failing loudly. */
  waitMs: number;
  /**
   * A holder older than this is taken over, alive or not. For a holder that
   * recorded a heartbeat, age is counted from its last refresh.
   */
  staleMs: number;
  pollMs?: number | undefined;
  /** What the holder is doing, recorded for whoever waits on it. */
  describe?: string | undefined;
  /** JSON-serialisable facts about the work, recorded for a waiter to read. */
  data?: unknown;
  /**
   * Called on every poll that finds a live, readable holder, before the wait
   * can time out. A throw abandons the wait: it propagates, `work` never runs
   * and the holder's file is left alone.
   */
  whileWaiting?: ((holder: LockHolder) => void | Promise<void>) | undefined;
  now?: (() => number) | undefined;
  /** Whether a PID in this host's pid namespace is still running. */
  isAlive?: ((pid: number) => boolean) | undefined;
  /** This process's host identity; `hostIdentity()` by default (a test seam). */
  host?: string | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
  /** Who a waiter is told holds the lock (default: another Idiom process). */
  holderLabel?: string | undefined;
  /** While `work` runs, refresh the lock's mtime this often. */
  heartbeatMs?: number | undefined;
  /**
   * A holder this process cannot check (another host identity, or a
   * malformed file) is taken over once it has gone this long without a
   * refresh. A readable holder qualifies only when it recorded a heartbeat.
   */
  unverifiedStaleMs?: number | undefined;
  /** Called once per lock file removed as stale, naming its holder and why. */
  onTakeover?: ((holder: string, reason: TakeoverReason) => void) | undefined;
  /**
   * Called at most once, when a heartbeat or `assertHeld` finds the file no
   * longer carries this holder's token, naming whoever holds it now. Never
   * after release: a beat that lands once `work` has finished reports nothing.
   */
  onLost?: ((holder: string) => void) | undefined;
  /** Runs `beat` every `ms`; returns a cancel (a test seam; `setInterval` by default). */
  schedule?:
    | ((beat: () => Promise<void>, ms: number) => () => void)
    | undefined;
};

/**
 * Why a holder was taken over: its process is gone (`dead`), it is older than
 * `staleMs` (`aged`), it can't be checked and its heartbeat has been silent
 * past `unverifiedStaleMs` (`silent`), or the file is malformed (`unreadable`).
 */
export type TakeoverReason = "dead" | "aged" | "silent" | "unreadable";

/** This holder's lock file was taken over (or removed) while it worked. */
export class LockLost extends IdiomError {
  constructor(
    readonly path: string,
    readonly holder: string,
  ) {
    super(`${path} was taken over by ${holder}`);
    this.name = "LockLost";
  }
}

/**
 * What `work` gets while it holds the lock: a signal that aborts (with a
 * `LockLost`) once the lock is found taken, and `assertHeld`, which re-reads
 * the file and throws `LockLost` when it no longer carries this token. Call
 * `assertHeld` right before a write the lock guards. `waited` says whether
 * another holder kept the lock first, and `update` replaces the recorded
 * `data` (throwing `LockLost` when the lock was taken).
 */
export type HeldLock = {
  signal: AbortSignal;
  assertHeld(): Promise<void>;
  waited: boolean;
  update(data: unknown): Promise<void>;
};

type Holder = {
  token: string;
  pid: number;
  hostname: string;
  host?: string | undefined;
  startedAt: string;
  description?: string | undefined;
  heartbeatMs?: number | undefined;
  data?: unknown;
};

/** What a waiter is told about the lock's live holder. `data` is unchecked. */
export type LockHolder = Pick<
  Holder,
  "token" | "pid" | "hostname" | "startedAt" | "description" | "data"
>;

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function parseHolder(text: string): Holder | undefined {
  try {
    const value = JSON.parse(text) as Partial<Holder>;
    if (
      typeof value.token === "string" &&
      typeof value.pid === "number" &&
      typeof value.hostname === "string" &&
      typeof value.startedAt === "string"
    ) {
      if (typeof value.host !== "string") delete value.host;
      if (typeof value.heartbeatMs !== "number") delete value.heartbeatMs;
      return value as Holder;
    }
  } catch {
    /* Malformed or mid-write. */
  }
  return undefined;
}

async function readHolder(path: string): Promise<Holder | undefined> {
  /* Unreadable or mid-write: treated as malformed. */
  return readFile(path, "utf8").then(parseHolder, () => undefined);
}

async function modifiedAt(path: string): Promise<number | undefined> {
  return stat(path).then(
    (entry) => entry.mtimeMs,
    () => undefined,
  );
}

function describeHolder(holder: Holder | undefined): string {
  if (holder === undefined) return "an unreadable holder";
  return `pid ${holder.pid} on ${holder.hostname}${holder.description ? `, ${holder.description}` : ""}, since ${holder.startedAt}`;
}

/**
 * Whether the file still carries `token`. Only a removed file, unreadable
 * content or a different token is a loss; any other read error is unknown.
 */
async function inspect(
  path: string,
  token: string,
): Promise<"ours" | { lost: string } | "unknown"> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { lost: "no holder (the lock file was removed)" };
    return "unknown";
  }
  // Our own file was fully written before work started, so unreadable
  // content is someone else's.
  const holder = parseHolder(text);
  if (holder?.token === token) return "ours";
  return { lost: describeHolder(holder) };
}

function defaultSchedule(beat: () => Promise<void>, ms: number): () => void {
  const timer = setInterval(() => void beat(), ms);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * Run `work` while holding an exclusive lock file. A holder whose process is
 * gone, on this host and in this pid namespace, or that is older than
 * `staleMs` is taken over. A holder that can't be checked is waited on until
 * `staleMs` (or `unverifiedStaleMs`, when it records a heartbeat); after
 * `waitMs` the wait fails loudly naming it. With `heartbeatMs`, the holder
 * refreshes the file's mtime while it works, and a waiter counts a beating
 * holder's age from its last refresh, so long work keeps its lock. A holder
 * can record `data` about its work; a waiter reads it in `whileWaiting` and
 * may throw there to stop waiting without the lock. Release
 * removes the file only while it still carries this holder's token.
 *
 * A holder that was only paused past the stale bound may find its lock taken
 * when it resumes. A heartbeat (or `assertHeld`) that finds a foreign token or
 * no file marks the lock lost, once: `onLost` names the new holder and the
 * `HeldLock` signal aborts, so `work` can stop before writing further.
 * Release marks the lock released before it removes the file, so a beat in
 * flight at release (which may then read no file) never reports a loss.
 */
export async function withFileLock<T>(
  path: string,
  options: LockOptions,
  work: (held: HeldLock) => Promise<T>,
): Promise<T> {
  const now = options.now ?? Date.now;
  const isAlive = options.isAlive ?? processAlive;
  const pollMs = options.pollMs ?? 1000;
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const host = options.host ?? hostIdentity();
  const token = randomUUID();
  const started = now();
  let waited = false;
  let holder: Holder;
  await mkdir(dirname(path), { recursive: true });
  for (;;) {
    holder = {
      token,
      pid: process.pid,
      hostname: hostname(),
      host,
      startedAt: new Date(now()).toISOString(),
      ...(options.describe === undefined
        ? {}
        : { description: options.describe }),
      ...(options.heartbeatMs === undefined
        ? {}
        : { heartbeatMs: options.heartbeatMs }),
      ...(options.data === undefined ? {} : { data: options.data }),
    };
    try {
      const handle = await open(path, "wx");
      try {
        await handle.writeFile(`${JSON.stringify(holder)}\n`);
      } finally {
        await handle.close();
      }
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const current = await readHolder(path);
    const unverified = options.unverifiedStaleMs;
    let stale: TakeoverReason | undefined;
    if (current === undefined) {
      // Malformed (or being written): stale only once it is old by mtime.
      const modified = await modifiedAt(path);
      if (modified === undefined) continue; // Released meanwhile: retry.
      if (now() - modified > Math.min(options.staleMs, unverified ?? Infinity))
        stale = "unreadable";
    } else {
      let last = Date.parse(current.startedAt);
      if (current.heartbeatMs !== undefined) {
        const modified = await modifiedAt(path);
        if (modified === undefined) continue; // Released meanwhile: retry.
        last = Math.max(last, modified);
      }
      const age = now() - last;
      const checkable = (current.host ?? current.hostname) === host;
      if (!(age <= options.staleMs)) stale = "aged";
      else if (checkable && !isAlive(current.pid)) stale = "dead";
      else if (
        !checkable &&
        current.heartbeatMs !== undefined &&
        unverified !== undefined &&
        age > unverified
      )
        stale = "silent";
    }
    if (stale !== undefined) {
      // Only remove what was read; a fresh holder that raced in stays.
      const again = await readHolder(path);
      if (again?.token === current?.token) {
        await rm(path, { force: true }).catch(() => undefined);
        options.onTakeover?.(describeHolder(current), stale);
      }
      continue;
    }
    if (current !== undefined) await options.whileWaiting?.(current);
    if (now() - started >= options.waitMs)
      throw new IdiomError(
        `${options.holderLabel ?? "another Idiom process"} holds ${path} (${describeHolder(current)}); waited ${formatCritiqueTimeout(options.waitMs)}`,
      );
    waited = true;
    await sleep(Math.max(1, Math.min(pollMs, options.waitMs)));
  }
  let cancel: (() => void) | undefined;
  const controller = new AbortController();
  let lost: LockLost | undefined;
  let released = false;
  const markLost = (holder: string): LockLost => {
    if (lost !== undefined) return lost;
    // After release a missing file is this holder's own removal, not a loss.
    if (released) return new LockLost(path, holder);
    lost = new LockLost(path, holder);
    controller.abort(lost);
    cancel?.();
    options.onLost?.(holder);
    return lost;
  };
  const assertHeld = async () => {
    if (lost !== undefined) throw lost;
    const state = await inspect(path, token);
    // Unknown counts as held, as a missed beat does.
    if (typeof state === "object") throw markLost(state.lost);
  };
  const update = async (data: unknown) => {
    await assertHeld();
    // Renamed into place, so a waiter never reads a half-written file.
    const next = `${path}.${token}.tmp`;
    try {
      await writeFile(next, `${JSON.stringify({ ...holder, data })}\n`);
      await rename(next, path);
    } catch (error) {
      await rm(next, { force: true });
      throw error;
    }
  };
  if (options.heartbeatMs !== undefined) {
    const beat = async () => {
      if (lost !== undefined || released) return;
      try {
        const state = await inspect(path, token);
        if (released) return;
        if (typeof state === "object") {
          markLost(state.lost);
          return;
        }
        if (state === "unknown") return;
        const time = new Date(now());
        await utimes(path, time, time);
      } catch {
        // A missed beat only shortens how long the lock looks fresh.
      }
    };
    cancel = (options.schedule ?? defaultSchedule)(beat, options.heartbeatMs);
  }
  try {
    return await work({
      signal: controller.signal,
      assertHeld,
      waited,
      update,
    });
  } finally {
    released = true;
    cancel?.();
    const current = await readHolder(path);
    if (current?.token === token) await rm(path, { force: true });
  }
}
