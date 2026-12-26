import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  createBudget,
  mutateState,
  publishCheck,
  resolveContext,
  snapshot,
} from "../plugins/claude/hooks/lib.mjs";
import {
  beginCheckRecording,
  completeCheckRecording,
} from "../src/agent/check-state.js";
import { initProject } from "../src/commands/init.js";
import type { ReportCoverage } from "../src/report/coverage.js";
import { commit, git } from "./baseline-support.js";

// A loaded host: every UI snapshot takes longer than the hooks' whole 140ms
// deadline. The budget default is deliberately not mocked (unlike
// agent-check-state.test.ts), so a check that recorded under the hook
// deadline would silently drop its completion here.
const slow = vi.hoisted(() => ({ ms: 0 }));
vi.mock("../plugins/claude/hooks/lib.mjs", async (importOriginal) => {
  const lib =
    await importOriginal<typeof import("../plugins/claude/hooks/lib.mjs")>();
  return {
    ...lib,
    snapshot: async (...args: Parameters<typeof lib.snapshot>) => {
      if (slow.ms) await new Promise((done) => setTimeout(done, slow.ms));
      return lib.snapshot(...args);
    },
  };
});

// The lock tests release a held lock at points the tests control, never on a
// timer. The gate releases just before the waiter's second open attempt; the
// lock seam runs a callback inside acquireLock's open, lstat or unlink of the
// lock, so a test can release or take it between any two of those calls.
const gate = vi.hoisted(
  () =>
    ({ path: undefined, attempts: 0 }) as {
      path: string | undefined;
      attempts: number;
    },
);
type Fs = typeof import("node:fs/promises");
const lockSeam = vi.hoisted(
  () =>
    ({ path: undefined, opens: 0, lstats: 0 }) as {
      path: string | undefined;
      opens: number;
      lstats: number;
      // Runs before the real `wx` open of the lock, with its 1-based call number.
      open?: ((real: Fs, call: number) => Promise<void>) | undefined;
      // Runs before the real lstat, with its 1-based call number on the lock.
      lstat?: ((real: Fs, call: number) => Promise<void>) | undefined;
      // One-shot: runs before the next real unlink of the lock.
      unlink?: ((real: Fs) => Promise<void>) | undefined;
    },
);
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const open = (async (path: unknown, flags: unknown, ...rest: unknown[]) => {
    if (
      lockSeam.path !== undefined &&
      path === lockSeam.path &&
      flags === "wx"
    ) {
      lockSeam.opens += 1;
      await lockSeam.open?.(real, lockSeam.opens);
    }
    if (gate.path !== undefined && path === gate.path && flags === "wx") {
      gate.attempts += 1;
      if (gate.attempts >= 2) {
        await real.unlink(gate.path);
        gate.path = undefined;
      }
    }
    return (real.open as (...args: unknown[]) => unknown)(path, flags, ...rest);
  }) as typeof real.open;
  const lstat = (async (path: unknown, ...rest: unknown[]) => {
    if (lockSeam.path !== undefined && path === lockSeam.path) {
      lockSeam.lstats += 1;
      await lockSeam.lstat?.(real, lockSeam.lstats);
    }
    return (real.lstat as (...args: unknown[]) => unknown)(path, ...rest);
  }) as typeof real.lstat;
  const unlink = (async (path: unknown) => {
    if (lockSeam.path !== undefined && path === lockSeam.path) {
      const hook = lockSeam.unlink;
      lockSeam.unlink = undefined;
      await hook?.(real);
    }
    return real.unlink(path as string);
  }) as typeof real.unlink;
  return {
    ...real,
    default: { ...real, open, lstat, unlink },
    open,
    lstat,
    unlink,
  };
});

const roots: string[] = [];
afterEach(async () => {
  slow.ms = 0;
  gate.path = undefined;
  gate.attempts = 0;
  lockSeam.path = undefined;
  lockSeam.opens = 0;
  lockSeam.lstats = 0;
  lockSeam.open = undefined;
  lockSeam.lstat = undefined;
  lockSeam.unlink = undefined;
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function fixture() {
  const project = await mkdtemp(join(tmpdir(), "idiom-check-state-slow-"));
  roots.push(project);
  await initProject({ project, yes: true });
  await mkdir(join(project, "src"));
  await writeFile(join(project, "src/Page.tsx"), "before");
  await git(project, "init", "-q", "-b", "main");
  await commit(project, "fixture");
  return project;
}
const coverage: ReportCoverage = {
  flow: "studio",
  purpose: "test",
  declaredStateCount: 1,
  states: ["home"],
  viewports: [{ name: "desktop", width: 800, height: 600 }],
  colorSchemes: ["light"],
  selectedTuples: 1,
  successfulTuples: 1,
  commits: [],
  limitations: [],
};
const state = async (project: string) =>
  JSON.parse(
    await readFile(join(project, ".idiom/agent-hooks/state.json"), "utf8"),
  );
const lockPath = (project: string) => join(project, ".idiom/agent-hooks/lock");

async function check(project: string) {
  const recording = await beginCheckRecording({ project, flow: "studio" });
  expect(recording).toBeDefined();
  await completeCheckRecording(recording, coverage);
  // Read at once, without polling: completion is recorded before it returns.
  return (await state(project)).check;
}

test("a completed check records itself even when snapshots outlast the hook deadline", async () => {
  const project = await fixture();
  slow.ms = 300;
  const first = await check(project);
  expect(first).toMatchObject({
    flow: "studio",
    id: expect.any(String),
    completedAt: expect.any(Number),
  });
  const second = await check(project);
  expect(second.id).not.toBe(first.id);
  expect(second.startedAt).toBeGreaterThan(first.startedAt);
});

test("check completion waits for a briefly held state lock", async () => {
  const project = await fixture();
  const first = await check(project);
  const recording = await beginCheckRecording({ project, flow: "studio" });
  await writeFile(lockPath(project), "held");
  // The hooks open the lock under the project's realpath (/private/var on macOS).
  gate.path = join(await realpath(project), ".idiom/agent-hooks/lock");
  try {
    await completeCheckRecording(recording, coverage);
  } finally {
    gate.path = undefined;
  }
  // It contended on the held lock at least once before the release.
  expect(gate.attempts).toBeGreaterThanOrEqual(2);
  const second = (await state(project)).check;
  expect(second.id).not.toBe(first.id);
});

test("hooks still never wait for the lock, and a waiting check stays bounded and silent", async () => {
  const project = await fixture();
  await check(project);
  await writeFile(lockPath(project), "held");
  const fresh = new Date();
  await utimes(lockPath(project), fresh, fresh);
  const context = await resolveContext(project, createBudget(10_000));
  if (!context) throw new Error("no hook context");

  const started = performance.now();
  expect(await mutateState(context, createBudget(), () => true)).toBe(false);
  expect(performance.now() - started).toBeLessThan(100);

  const start = await snapshot(context, createBudget(10_000), [], false);
  const metadata = {
    startedAt: performance.timeOrigin + performance.now(),
    flow: "studio",
  };
  const waited = performance.now();
  await expect(
    publishCheck(
      context,
      start,
      start,
      metadata,
      createBudget(100),
      undefined,
      { waitForLock: true },
    ),
  ).resolves.toBe(false);
  expect(performance.now() - waited).toBeGreaterThanOrEqual(90);
  expect(await readFile(lockPath(project), "utf8")).toBe("held");
});

// Holds the lock with the given age, resolves the hook context, and arms the
// seam on the lock's realpath only after the fixture's own first check.
async function heldLock(ageMs = 0) {
  const project = await fixture();
  const first = await check(project);
  await writeFile(lockPath(project), "held");
  const at = new Date(Date.now() - ageMs);
  await utimes(lockPath(project), at, at);
  const context = await resolveContext(project, createBudget(10_000));
  if (!context) throw new Error("no hook context");
  lockSeam.path = join(await realpath(project), ".idiom/agent-hooks/lock");
  return { project, first, context, lock: lockSeam.path };
}
const waiting = { waitForLock: true };

test("a lock released between the failed open and its lstat is retried", async () => {
  const { context, lock } = await heldLock();
  lockSeam.lstat = async (real, call) => {
    if (call === 1) await real.unlink(lock);
  };
  expect(
    await mutateState(
      context,
      createBudget(10_000),
      () => true,
      undefined,
      waiting,
    ),
  ).toBe(true);
  expect(lockSeam.opens).toBe(2);
  await expect(readFile(lock)).rejects.toMatchObject({ code: "ENOENT" });
});

test("a waiting check completion records its check across that release", async () => {
  const { project, first, lock } = await heldLock();
  const recording = await beginCheckRecording({ project, flow: "studio" });
  lockSeam.lstat = async (real, call) => {
    if (call === 1) await real.unlink(lock);
  };
  await completeCheckRecording(recording, coverage);
  expect(lockSeam.opens).toBeGreaterThanOrEqual(2);
  expect((await state(project)).check.id).not.toBe(first.id);
});

test("other lstat errors on the lock still fail closed", async () => {
  const { context, lock } = await heldLock();
  lockSeam.lstat = async () => {
    throw Object.assign(new Error("denied"), { code: "EACCES" });
  };
  const update = vi.fn(() => true);
  expect(
    await mutateState(
      context,
      createBudget(10_000),
      update,
      undefined,
      waiting,
    ),
  ).toBe(false);
  expect(lockSeam.opens).toBe(1);
  expect(update).not.toHaveBeenCalled();
  expect(await readFile(lock, "utf8")).toBe("held");
});

test.each([
  ["its second lstat", "lstat"],
  ["its unlink", "unlink"],
] as const)(
  "a stale lock that vanishes before %s is retried",
  async (_, at) => {
    const { context, lock } = await heldLock(60_000);
    if (at === "lstat")
      lockSeam.lstat = async (real, call) => {
        if (call === 2) await real.unlink(lock);
      };
    else lockSeam.unlink = (real) => real.unlink(lock);
    expect(
      await mutateState(
        context,
        createBudget(10_000),
        () => true,
        undefined,
        waiting,
      ),
    ).toBe(true);
    expect(lockSeam.opens).toBe(2);
  },
);

// Another writer takes the lock between the stale-lock unlink and the retry open.
const takenOnRetry =
  (lock: string, release: boolean) => async (real: Fs, call: number) => {
    if (call === 2) await real.writeFile(lock, "other");
    if (call === 3 && release) await real.unlink(lock);
  };

test("a waiter that loses the retry after clearing a stale lock waits and then records", async () => {
  const { context, lock } = await heldLock(60_000);
  lockSeam.open = takenOnRetry(lock, true);
  const update = vi.fn(() => true);
  expect(
    await mutateState(
      context,
      createBudget(10_000),
      update,
      undefined,
      waiting,
    ),
  ).toBe(true);
  expect(lockSeam.opens).toBe(3);
  expect(update).toHaveBeenCalledOnce();
  await expect(readFile(lock)).rejects.toMatchObject({ code: "ENOENT" });
});

test("a hook that never waits skips a lock lost on the retry", async () => {
  const { context, lock } = await heldLock(60_000);
  lockSeam.open = takenOnRetry(lock, false);
  const update = vi.fn(() => true);
  expect(await mutateState(context, createBudget(10_000), update)).toBe(false);
  expect(lockSeam.opens).toBe(2);
  expect(update).not.toHaveBeenCalled();
  expect(await readFile(lock, "utf8")).toBe("other");
});

test("other errors from the retry open after a stale-lock unlink still fail closed", async () => {
  const { context } = await heldLock(60_000);
  lockSeam.open = async (_, call) => {
    if (call === 2)
      throw Object.assign(new Error("denied"), { code: "EACCES" });
  };
  const update = vi.fn(() => true);
  expect(
    await mutateState(
      context,
      createBudget(10_000),
      update,
      undefined,
      waiting,
    ),
  ).toBe(false);
  expect(lockSeam.opens).toBe(2);
  expect(update).not.toHaveBeenCalled();
});
