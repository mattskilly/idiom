// One host-wide budget of heavy-file slots shared by every test run on this
// machine (test/support/test-slots-setup.ts takes one per heavy file). Each
// suite used to size its forks from the cores free when it started, so suites
// that started together each took the whole machine. A slot is a file
// `slot-<i>` (i < budget) created exclusively; a run that finds none free
// polls until one is released or its holder's process is gone.
// This module stays free of child_process: process identity is injected.
import { randomUUID } from "node:crypto";
import { closeSync, openSync, readFileSync, rmSync } from "node:fs";
import { mkdir, open, readdir, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import { withFileLock } from "../../src/file-lock.js";

/**
 * How many heavy files may run at once across the host. `IDIOM_TEST_SLOTS`
 * overrides the default of one less than the cores; `0` turns sharing off.
 */
export function slotBudget(env: NodeJS.ProcessEnv, cores: number): number {
  const raw = env.IDIOM_TEST_SLOTS?.trim();
  if (raw === undefined || raw === "") return Math.max(1, cores - 1);
  if (!/^\d+$/.test(raw))
    throw new Error(
      `IDIOM_TEST_SLOTS must be a whole number, 0 or more (got "${raw}")`,
    );
  return Number(raw);
}

/**
 * Where slots live: one directory per user for the whole host. A fixed
 * `/tmp`, not `os.tmpdir()`, because TMPDIR is per process and build sessions
 * relocate it, which would silently split the budget.
 */
export function slotDirectory(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  uid: number = os.userInfo().uid,
): string {
  const override = env.IDIOM_TEST_SLOTS_DIR?.trim();
  if (override) return override;
  if (platform === "win32") return join(os.tmpdir(), "idiom-test-slots");
  return `/tmp/idiom-test-slots-${uid}`;
}

/** This run's fork cap: never more forks than the host has slots. */
export function runForks(forks: number, budget: number): number {
  return budget > 0 ? Math.min(forks, budget) : forks;
}

export type SlotHolder = {
  token: string;
  /** The fork running the heavy file. */
  pid: number;
  /** The Vitest main process of the holder's run. */
  run: number;
  startToken?: string | undefined;
  file?: string | undefined;
  /** Epoch ms when the slot was taken. */
  at: number;
};

type SlotRead =
  | { index: number; holder: SlotHolder }
  | { index: number; unreadable: true; mtimeMs: number };

export type SlotProbe = {
  isAlive(pid: number): boolean;
  startToken(pid: number): Promise<string | undefined>;
  sameStart(
    recorded: string | undefined,
    current: string | undefined,
  ): "same" | "different" | "unknown";
};

export type WaitSummary = {
  budget: number;
  held: number;
  heldByOthers: number;
  otherRuns: number;
};

const slotPath = (dir: string, index: number) => join(dir, `slot-${index}`);

function parseHolder(text: string): SlotHolder | undefined {
  try {
    const value = JSON.parse(text) as Partial<SlotHolder>;
    if (
      typeof value.token === "string" &&
      Number.isInteger(value.pid) &&
      Number.isInteger(value.run) &&
      typeof value.at === "number"
    )
      return value as SlotHolder;
  } catch {
    // fall through
  }
  return undefined;
}

async function readSlot(
  dir: string,
  index: number,
): Promise<SlotRead | undefined> {
  const path = slotPath(dir, index);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return undefined;
  }
  const holder = parseHolder(text);
  if (holder) return { index, holder };
  const mtimeMs = await stat(path).then(
    (info) => info.mtimeMs,
    () => undefined,
  );
  return mtimeMs === undefined
    ? undefined
    : { index, unreadable: true, mtimeMs };
}

/** Every slot below `budget` that is currently held, readable or not. */
export async function readSlots(
  dir: string,
  budget: number,
): Promise<SlotRead[]> {
  const reads = await Promise.all(
    Array.from({ length: budget }, (_, index) => readSlot(dir, index)),
  );
  return reads.filter((read): read is SlotRead => read !== undefined);
}

const unreadableGraceMs = 30_000;

async function isGone(
  read: SlotRead,
  probe: SlotProbe,
  now: number,
  suspectMs: number,
): Promise<boolean> {
  if ("unreadable" in read) return now - read.mtimeMs > unreadableGraceMs;
  const { holder } = read;
  if (!probe.isAlive(holder.pid) || !probe.isAlive(holder.run)) return true;
  if (now - holder.at <= suspectMs) return false;
  const current = await probe.startToken(holder.pid);
  return probe.sameStart(holder.startToken, current) === "different";
}

function sameRead(a: SlotRead, b: SlotRead | undefined): boolean {
  if (!b) return false;
  if ("unreadable" in a) return "unreadable" in b && a.mtimeMs === b.mtimeMs;
  return "holder" in b && b.holder.token === a.holder.token;
}

/**
 * Take one slot, waiting as long as it takes. Slots whose holder is gone (its
 * fork or its run's main process dead, or an old record whose pid now names a
 * different process) are removed under a reclaim lock after a re-read, so two
 * waiters never both reclaim one slot. `onWait` fires once, on the first pass
 * that finds no free slot.
 */
export async function acquireSlot(options: {
  dir: string;
  budget: number;
  holder: Omit<SlotHolder, "token" | "at">;
  probe: SlotProbe;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  suspectMs?: number;
  onWait?: (summary: WaitSummary) => void;
}): Promise<{ release(): void }> {
  const {
    dir,
    budget,
    probe,
    now = Date.now,
    sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
    pollMs = 250,
    suspectMs = 600_000,
  } = options;
  const token = randomUUID();
  let waited = false;
  while (true) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    for (let index = 0; index < budget; index++) {
      const path = slotPath(dir, index);
      let handle: Awaited<ReturnType<typeof open>>;
      try {
        handle = await open(path, "wx");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw error;
      }
      const record: SlotHolder = { ...options.holder, token, at: now() };
      try {
        await handle.writeFile(JSON.stringify(record));
      } finally {
        await handle.close();
      }
      return { release: releaser(path, token) };
    }
    const reads = await readSlots(dir, budget);
    const gone: SlotRead[] = [];
    for (const read of reads)
      if (await isGone(read, probe, now(), suspectMs)) gone.push(read);
    if (gone.length > 0) {
      await reclaimSlots(dir, gone, probe);
      continue;
    }
    if (!waited) {
      waited = true;
      options.onWait?.(summarize(reads, budget, options.holder.run));
    }
    await sleep(pollMs + Math.random() * pollMs);
  }
}

/**
 * Remove the slots in `gone` that still name the same holder when re-read
 * under the reclaim lock, so a slot another waiter already reclaimed and
 * refilled is left alone. Also clears waiting markers of dead runs.
 */
export async function reclaimSlots(
  dir: string,
  gone: SlotRead[],
  probe: SlotProbe,
): Promise<void> {
  try {
    await withFileLock(
      join(dir, "reclaim.lock"),
      async () => {
        for (const read of gone) {
          const again = await readSlot(dir, read.index);
          if (!sameRead(read, again)) continue;
          await rm(slotPath(dir, read.index), { force: true });
        }
        for (const name of await readdir(dir).catch(() => [] as string[])) {
          const match = /^waiting-(\d+)$/.exec(name);
          if (match && !probe.isAlive(Number(match[1])))
            await rm(join(dir, name), { force: true });
        }
      },
      { label: "test slots", waitMs: 5_000, staleMs: 30_000 },
    );
  } catch {
    // Another waiter holds the reclaim lock; the next pass retries.
  }
}

function summarize(
  reads: SlotRead[],
  budget: number,
  run: number,
): WaitSummary {
  const others = reads.filter(
    (read): read is { index: number; holder: SlotHolder } =>
      "holder" in read && read.holder.run !== run,
  );
  return {
    budget,
    held: reads.length,
    heldByOthers: others.length,
    otherRuns: new Set(others.map((read) => read.holder.run)).size,
  };
}

function releaser(path: string, token: string): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      if (parseHolder(readFileSync(path, "utf8"))?.token === token)
        rmSync(path, { force: true });
    } catch {
      // Already reclaimed or removed.
    }
  };
}

/**
 * True for the first caller of a run, so a run prints its waiting line once
 * however many of its forks wait.
 */
export function claimWaitNotice(dir: string, run: number): boolean {
  try {
    closeSync(openSync(join(dir, `waiting-${run}`), "wx"));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/**
 * Forget a run's waiting notice. The run calls it at start and end, so a
 * marker left by an earlier run with the same pid never silences this one.
 */
export function clearWaitNotice(dir: string, run: number): void {
  rmSync(join(dir, `waiting-${run}`), { force: true });
}

export function waitingLine(summary: WaitSummary): string {
  const { budget, held, heldByOthers, otherRuns } = summary;
  const runs = `${otherRuns} other run${otherRuns === 1 ? "" : "s"}`;
  return `test slots: waiting for a heavy-file slot: ${held} of ${budget} held, ${heldByOthers} by ${runs} (IDIOM_TEST_SLOTS sets the budget; 0 turns sharing off)`;
}
