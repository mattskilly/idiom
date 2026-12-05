import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { runCapture } from "../src/capture/run.js";
import { RunBudget } from "../src/capture/run-budget.js";
import type { BrowserTuple, TupleResult } from "../src/capture/types.js";
import { missingStateCheck } from "../src/checks/missing-state.js";
import { loadCaptureRun } from "../src/review/artifacts.js";
import { flowSchema } from "../src/schemas/flow.js";
import { projectSchema } from "../src/schemas/project.js";
import { productionFixture } from "./production-support.js";

function observations(version: 1 | 2 = 1) {
  return {
    version,
    viewport: { width: 800, height: 600 },
    document: {
      scrollWidth: 800,
      scrollHeight: 600,
      clientWidth: 800,
      clientHeight: 600,
    },
    elements: [],
    headings: [],
    tokens: { status: "not-configured" as const },
    ...(version === 2 ? { maskMembership: [] } : {}),
  };
}

function pass(tuple: BrowserTuple): TupleResult {
  return {
    ok: true,
    status: 200,
    dom: `<body>${tuple.state.id}</body>`,
    screenshot: Buffer.from("png"),
    console: [],
    axe: { violations: [] },
    observations: observations() as TupleResult["observations"],
    mismatches: [],
    startedAt: "2026-11-28T00:00:00Z",
    endedAt: "2026-11-28T00:00:00Z",
  };
}

const states = (ids: string[]) =>
  ids.map((id) => ({ id, description: id, url: "/", expect: {} }));

/** A clock the test moves: the budget expires when the test says so. */
function testClock() {
  let now = 0;
  return {
    now: () => now,
    expire: (budget: RunBudget) => {
      now = budget.deadlineAt + 1;
    },
  };
}

test("an expired run budget finishes the started state and records the rest as not reached", async () => {
  const f = await productionFixture();
  try {
    const clock = testClock();
    const budget = new RunBudget(60_000, clock.now);
    const calls: string[] = [];
    const run = await runCapture({
      projectDirectory: f.directory,
      project: projectSchema.parse({
        ...f.project,
        checks: { probe: { enabled: false } },
        capture: { ...f.project.capture, concurrency: 1 },
        viewports: [
          { name: "desktop", width: 800, height: 600 },
          { name: "mobile", width: 390, height: 700 },
        ],
      }),
      flow: flowSchema.parse({
        ...f.flow,
        states: states(["a", "b", "c", "d", "e"]),
      }),
      runBudget: { budget, exemptFirstState: true },
      dependencies: {
        readHost: () => ({ load: [0, 0, 0], coreCount: 8 }),
        measureReadyUrl: async () => 1,
        browserLauncher: async () => ({
          version: "test",
          close: async () => {},
          capture: async (tuple) => {
            calls.push(`${tuple.state.id}/${tuple.viewport.name}`);
            // The budget runs out while state b is being captured.
            if (tuple.state.id === "b") clock.expire(budget);
            return pass(tuple);
          },
        }),
      },
    });
    // b had started, so its other lane still ran; c, d and e never did.
    expect(calls).toEqual(["a/desktop", "b/desktop", "a/mobile", "b/mobile"]);
    const unreached = ["c", "d", "e"].flatMap((state) =>
      ["desktop", "mobile"].map((viewport) => ({
        state,
        viewport,
        colorScheme: "light",
      })),
    );
    expect(
      [...(run.scope?.budgetTuples ?? [])].sort((l, r) =>
        `${l.state}${l.viewport}`.localeCompare(`${r.state}${r.viewport}`),
      ),
    ).toEqual(unreached);
    expect(run.scope?.budget).toEqual({ ms: 60_000, reached: true });
    expect(run.counts).toEqual({ total: 10, passed: 4, failed: 6 });
    const metadata = JSON.parse(
      await readFile(
        join(run.runDirectory, "c", "desktop", "metadata.json"),
        "utf8",
      ),
    );
    expect(metadata.failure).toMatchObject({ stage: "run-budget" });
    expect(metadata.failure.message).toContain("not reached");
    // Review defers them: never passing, never a missing-state finding.
    const loaded = await loadCaptureRun({
      runDirectory: run.runDirectory,
      expectedFlow: f.flow.id,
    });
    const c = loaded.tuples.find(
      (tuple) => tuple.state === "c" && tuple.viewport === "desktop",
    );
    expect(c?.failure).toMatchObject({
      stage: "run-budget",
      budgetDeferred: true,
    });
    expect(
      loaded.tuples.find((tuple) => tuple.state === "a")?.failure,
    ).toBeUndefined();
    const checked = await missingStateCheck.run({
      tuple: c,
    } as Parameters<typeof missingStateCheck.run>[0]);
    expect(checked.candidates).toHaveLength(0);
    // Without the flag the same failure would be a blocker.
    const ordinary = await missingStateCheck.run({
      tuple: { ...c, failure: { ...c?.failure, budgetDeferred: false } },
    } as Parameters<typeof missingStateCheck.run>[0]);
    expect(ordinary.candidates).toHaveLength(1);
    const report = await readFile(run.reportPath, "utf8");
    expect(report).toContain(
      "Budget reached: 6 of 10 tuples not reached: c, d, e.",
    );
    expect(report).toContain("6 selected captures failed");
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});

test("an already spent budget still checks the head capture's first state, and none for a base capture", async () => {
  const f = await productionFixture();
  try {
    for (const exemptFirstState of [true, false]) {
      const clock = testClock();
      const budget = new RunBudget(1000, clock.now);
      clock.expire(budget);
      const calls: string[] = [];
      const run = await runCapture({
        projectDirectory: f.directory,
        project: projectSchema.parse({
          ...f.project,
          checks: { probe: { enabled: false } },
        }),
        flow: flowSchema.parse({ ...f.flow, states: states(["a", "b"]) }),
        runBudget: { budget, exemptFirstState },
        dependencies: {
          readHost: () => ({ load: [0, 0, 0], coreCount: 8 }),
          measureReadyUrl: async () => 1,
          browserLauncher: async () => ({
            version: "test",
            close: async () => {},
            capture: async (tuple) => {
              calls.push(tuple.state.id);
              return pass(tuple);
            },
          }),
        },
      });
      expect(calls).toEqual(exemptFirstState ? ["a"] : []);
      expect(run.scope?.budgetTuples?.map((tuple) => tuple.state)).toEqual(
        exemptFirstState ? ["b"] : ["a", "b"],
      );
    }
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});

test("a spent run budget starts no retry: the timed-out tuple keeps its failure", async () => {
  const f = await productionFixture();
  try {
    const clock = testClock();
    const budget = new RunBudget(60_000, clock.now);
    let attempts = 0;
    const run = await runCapture({
      projectDirectory: f.directory,
      project: projectSchema.parse({
        ...f.project,
        checks: { probe: { enabled: false } },
      }),
      flow: flowSchema.parse({ ...f.flow, states: states(["a", "b"]) }),
      runBudget: { budget, exemptFirstState: true },
      dependencies: {
        readHost: () => ({ load: [0, 0, 0], coreCount: 8 }),
        measureReadyUrl: async () => 1,
        browserLauncher: async () => ({
          version: "test",
          close: async () => {},
          capture: async (tuple) => {
            attempts += 1;
            clock.expire(budget);
            return {
              ...pass(tuple),
              ok: false,
              stage: "navigation",
              message: "navigation expired",
              timeout: { kind: "navigation", timeoutMs: 30_000 },
            } as TupleResult;
          },
        }),
      },
    });
    expect(attempts).toBe(1);
    expect(run.scope?.retries).toEqual([]);
    expect(run.scope?.budgetTuples?.map((tuple) => tuple.state)).toEqual(["b"]);
    const metadata = JSON.parse(
      await readFile(
        join(run.runDirectory, "a", "desktop", "metadata.json"),
        "utf8",
      ),
    );
    expect(metadata.failure).toMatchObject({ stage: "navigation" });
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});

test("a spent run budget starts no probe round; planned controls are not reached for the run budget", async () => {
  const f = await productionFixture();
  try {
    const clock = testClock();
    const budget = new RunBudget(60_000, clock.now);
    const probeCalls: string[] = [];
    const run = await runCapture({
      projectDirectory: f.directory,
      project: f.project,
      flow: flowSchema.parse({ ...f.flow, states: states(["a"]) }),
      runBudget: { budget, exemptFirstState: true },
      dependencies: {
        readHost: () => ({ load: [0, 0, 0], coreCount: 8 }),
        measureReadyUrl: async () => 1,
        browserLauncher: async () => ({
          version: "test",
          planProbes: true,
          close: async () => {},
          capture: async (tuple) => {
            if (tuple.probe === true && tuple.enumerateProbe !== true)
              probeCalls.push(tuple.state.id);
            // The budget runs out during the enumerate pass.
            clock.expire(budget);
            return {
              ...pass(tuple),
              observations: {
                ...observations(2),
                probe: {
                  status: "ran",
                  results: [],
                  candidates: [
                    {
                      path: "main > button",
                      selector: "#go",
                      name: "Go",
                      repeated: false,
                      region: "main",
                    },
                  ],
                },
              } as TupleResult["observations"],
            };
          },
        }),
      },
    });
    expect(probeCalls).toEqual([]);
    const loaded = await loadCaptureRun({
      runDirectory: run.runDirectory,
      expectedFlow: f.flow.id,
    });
    const tuple = loaded.tuples[0];
    if (tuple?.observations?.version !== 2)
      throw new Error("missing observations");
    // The state was reached; its unclicked control says why, never passing.
    expect(tuple.failure).toBeUndefined();
    expect(tuple.observations.probe?.results).toEqual([
      expect.objectContaining({
        selector: "#go",
        status: "not-reached",
        skipped: "not reached: run budget reached",
      }),
    ]);
    expect(run.scope?.budget).toEqual({ ms: 60_000, reached: false });
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});
