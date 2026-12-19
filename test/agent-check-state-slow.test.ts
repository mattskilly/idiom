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

// The lock test releases a held lock at a point the test controls: just before
// the waiter's second open attempt. Releasing on a timer could unlink the lock
// between the waiter's failed open and its lstat, which drops the completion.
const gate = vi.hoisted(
  () =>
    ({ path: undefined, attempts: 0 }) as {
      path: string | undefined;
      attempts: number;
    },
);
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const open = (async (path: unknown, flags: unknown, ...rest: unknown[]) => {
    if (gate.path !== undefined && path === gate.path && flags === "wx") {
      gate.attempts += 1;
      if (gate.attempts >= 2) {
        await real.unlink(gate.path);
        gate.path = undefined;
      }
    }
    return (real.open as (...args: unknown[]) => unknown)(path, flags, ...rest);
  }) as typeof real.open;
  return { ...real, default: { ...real, open }, open };
});

const roots: string[] = [];
afterEach(async () => {
  slow.ms = 0;
  gate.path = undefined;
  gate.attempts = 0;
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
