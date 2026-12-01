import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { baseCachePath, readBaseCache } from "../src/baseline/base-cache.js";
import { baselinePath, writeBaselineRecord } from "../src/baseline/store.js";
import type { CaptureDependencies } from "../src/capture/run.js";
import type { BrowserTuple, TupleResult } from "../src/capture/types.js";
import { run } from "../src/cli.js";
import { checkChanged } from "../src/commands/check-changed.js";
import { checkChangedJsonContract } from "../src/interface/surfaces.js";
import { changedFixture } from "./changed-support.js";

function pass(tuple: BrowserTuple): TupleResult {
  return {
    ok: true,
    status: 200,
    dom: `<html><body><main><h1>${tuple.state.id}</h1></main></body></html>`,
    screenshot: Buffer.from("png"),
    console: [],
    axe: { violations: [] },
    observations: {
      version: 1,
      viewport: { width: 800, height: 600 },
      document: {
        scrollWidth: 800,
        scrollHeight: 600,
        clientWidth: 800,
        clientHeight: 600,
      },
      elements: [],
      headings: [],
      tokens: { status: "not-configured" },
    },
    mismatches: [],
    startedAt: "2026-11-28T00:00:00Z",
    endedAt: "2026-11-28T00:00:00Z",
  };
}

/**
 * A fake browser on a clock the test can move forward: the real clock plus
 * a skip, so server readiness still waits on real time.
 */
function harness(
  onCapture: (tuple: BrowserTuple, skip: (ms: number) => void) => void = () =>
    undefined,
  onCaptureStart: (call: number, skip: (ms: number) => void) => void = () =>
    undefined,
) {
  let offset = 0;
  let starts = 0;
  const skip = (ms: number) => {
    offset += ms;
  };
  const calls: string[] = [];
  const capture: CaptureDependencies = {
    monotonicNow: () => performance.now() + offset,
    // Read once as each capture run starts.
    readHost: () => {
      starts += 1;
      onCaptureStart(starts, skip);
      return { load: [0, 0, 0], coreCount: 8 };
    },
    measureReadyUrl: async () => 1,
    browserLauncher: async () => ({
      version: "Budget fixture",
      close: async () => {},
      capture: async (tuple) => {
        calls.push(tuple.state.id);
        onCapture(tuple, skip);
        return pass(tuple);
      },
    }),
  };
  return { calls, capture };
}

async function cli(
  directory: string,
  flags: string[],
  capture?: CaptureDependencies,
) {
  const out: string[] = [];
  const err: string[] = [];
  const status = await run(
    ["node", "idiom", "--project", directory, "check", ...flags],
    {
      stdout: (value) => out.push(value),
      stderr: (value) => err.push(value),
      ...(capture === undefined ? {} : { review: { capture } }),
    },
  );
  return { status, out: out.join("\n"), err: err.join("\n") };
}

async function changeAll(
  f: Awaited<ReturnType<typeof changedFixture>>,
  n: number,
) {
  for (let index = 0; index < n; index++)
    await f.write(
      `app/r${index}/page.tsx`,
      "export default function Page() { return <article />; }\n",
    );
}

test("a budget reached mid-run exits 3, names the unreached states and never counts them as passing", async () => {
  const f = await changedFixture({}, 3);
  const hookPath = join(f.directory, ".idiom/agent-hooks/state.json");
  try {
    await changeAll(f, 3);
    // The budget runs out while s1 is captured: s1 finishes, s2 never starts.
    const { calls, capture } = harness((tuple, skip) => {
      if (tuple.state.id === "s1") skip(31 * 60_000);
    });
    const response = await cli(
      f.directory,
      ["site", "--changed", "--all", "--budget", "30m", "--json"],
      capture,
    );
    expect(response.status, response.err).toBe(3);
    expect(calls).toEqual(["s0", "s1"]);
    expect(response.err).toContain(
      "budget reached: checked 2 of 3 states; not reached: site/s2",
    );
    const output = JSON.parse(response.out);
    checkChangedJsonContract.parse(output);
    expect(output.budget).toMatchObject({
      budgetMs: 30 * 60_000,
      reached: true,
      notReached: [{ flow: "site", state: "s2" }],
    });
    expect(output.checkedStates).toBe(2);
    expect(output.verdict).toBe("deferred");
    expect(output.budgetTuples).toEqual([
      { flow: "site", state: "s2", viewport: "wide", colorScheme: "light" },
    ]);
    const summary = output.checks[0].summary;
    expect(summary.verdict).toBe("deferred");
    expect(summary.coverage.failedTuples).toEqual([
      expect.objectContaining({ state: "s2" }),
    ]);
    expect(summary.captureFailures).toEqual([
      expect.objectContaining({
        state: "s2",
        stage: "run-budget",
        budgetDeferred: true,
      }),
    ]);
    // An unreached state is never a finding, so --fail-on cannot fire on it.
    expect(
      summary.findings.filter(
        (finding: { state?: string }) => finding.state === "s2",
      ),
    ).toEqual([]);
    const baseline = await readFile(
      join(summary.runDirectory, "baseline.md"),
      "utf8",
    );
    expect(baseline).toContain(
      "Budget reached: 1 of 3 tuples not reached: s2.",
    );
    const report = await readFile(summary.reportPath, "utf8");
    expect(report).toContain(
      "Review deferred: budget reached before this state.",
    );
    expect(
      await readFile(join(summary.runDirectory, "report.html"), "utf8"),
    ).toContain("Review deferred: budget reached before this state.");
    // A partial check is never acknowledged as a finished one.
    await expect(access(hookPath)).rejects.toThrow();

    // --deferred warn lets the deferral through to the severity gates.
    const warned = await cli(
      f.directory,
      [
        "site",
        "--changed",
        "--all",
        "--budget",
        "30m",
        "--deferred",
        "warn",
        "--fail-on",
        "never",
      ],
      harness((tuple, skip) => {
        if (tuple.state.id === "s1") skip(31 * 60_000);
      }).capture,
    );
    expect(warned.status, warned.err).toBe(0);
    expect(warned.err).toContain(
      "budget reached: checked 2 of 3 states; not reached: site/s2",
    );
    expect(warned.err).toContain(
      "Warning: budget reached; review is incomplete (deferred).",
    );
  } finally {
    await f.cleanup();
  }
}, 120_000);

test("--changed defaults to checks.gate.budgetMs and an unspent budget changes nothing", async () => {
  const f = await changedFixture({}, 2);
  try {
    const project = JSON.parse(
      await readFile(join(f.directory, ".idiom/project.json"), "utf8"),
    );
    project.checks.gate = { budgetMs: 45_000 };
    await f.write(".idiom/project.json", JSON.stringify(project));
    await changeAll(f, 2);
    const response = await cli(
      f.directory,
      ["site", "--changed", "--all", "--json", "--fail-on", "never"],
      harness().capture,
    );
    expect(response.status, response.err).toBe(0);
    const output = JSON.parse(response.out);
    expect(output.budget).toMatchObject({
      budgetMs: 45_000,
      reached: false,
      notReached: [],
    });
    expect(output.checkedStates).toBe(2);
    expect(output.verdict).toBeUndefined();
    expect(response.err).not.toContain("budget reached");
  } finally {
    await f.cleanup();
  }
}, 60_000);

test("--budget needs --gate or --changed, and --changed refuses a unitless sub-second budget before starting", async () => {
  const f = await changedFixture({}, 1);
  try {
    const { calls, capture } = harness();
    const plain = await cli(f.directory, ["site", "--budget", "3m"], capture);
    expect(plain.status).toBe(1);
    expect(plain.err).toContain("--budget requires --gate or --changed");
    const bare = await cli(
      f.directory,
      ["site", "--changed", "--all", "--budget", "30"],
      capture,
    );
    expect(bare.status).toBe(1);
    expect(bare.err).toContain(
      "--budget 30 is 30ms; give a unit, e.g. --budget 30m",
    );
    expect(calls).toEqual([]);
    // The gate keeps reading a bare number as milliseconds.
    const gate = await cli(
      f.directory,
      ["--gate", "--budget", "30", "--plan-only"],
      capture,
    );
    expect(gate.err).not.toContain("give a unit");
    expect(gate.status, gate.err).toBe(0);
  } finally {
    await f.cleanup();
  }
}, 60_000);

test("an already spent budget still checks the first state; a later flow it skips is listed, not passed", async () => {
  const f = await changedFixture({}, 3);
  try {
    await f.write(
      ".idiom/flows/zzz.json",
      JSON.stringify({
        id: "zzz",
        title: "Later",
        setup: [],
        intent: [],
        states: [{ id: "later", description: "Later", url: "/r0", expect: {} }],
      }),
    );
    await f.commit();
    await changeAll(f, 3);
    // Spent before the head capture starts.
    const { calls, capture } = harness(undefined, (_call, skip) =>
      skip(10 * 60_000),
    );
    const result = await checkChanged({
      project: f.directory,
      changed: true,
      all: true,
      budget: { ms: 60_000 },
      dependencies: { capture },
    });
    expect(calls).toEqual(["s0"]);
    expect(result.checkedStates).toBe(1);
    expect(result.checks.find((entry) => entry.flow === "zzz")).toEqual({
      flow: "zzz",
      status: "not-checked",
      reason: "budget reached before this flow started",
    });
    expect(result.budget?.reached).toBe(true);
    expect(result.budget?.notReached).toEqual([
      { flow: "site", state: "s1" },
      { flow: "site", state: "s2" },
      { flow: "zzz", state: "later" },
    ]);
  } finally {
    await f.cleanup();
  }
}, 60_000);

test("the base capture gets half the budget and the changed states keep the rest", async () => {
  const f = await changedFixture({}, 3);
  try {
    await changeAll(f, 3);
    // Capture run 1 is the base; its first state spends 60% of a 10m budget.
    let run = 0;
    const { calls, capture } = harness(
      (tuple, skip) => {
        if (run === 1 && tuple.state.id === "s0") skip(6 * 60_000);
      },
      (call) => {
        run = call;
      },
    );
    const result = await checkChanged({
      project: f.directory,
      changed: true,
      budget: { ms: 10 * 60_000 },
      dependencies: { capture },
    });
    // Base: s0 only (its share ran out); head: every changed state.
    expect(calls).toEqual(["s0", "s0", "s1", "s2"]);
    expect(result.checkedStates).toBe(3);
    expect(result.budget?.reached).toBe(false);
    const entry = result.checks[0];
    if (entry?.status !== "checked") throw new Error("not checked");
    expect(entry.summary.baseline?.notes).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^base capture failed for .*s1.*s2.* \(budget share reached\)/,
        ),
      ]),
    );
    // Cut base tuples are never cached as captured; the captured one is.
    const cached = (
      await readBaseCache(await baseCachePath(f.directory, "site"), "site")
    ).flatMap((entry) => entry.tuples.map((tuple) => tuple.state));
    expect(cached).toContain("s0");
    expect(cached).not.toContain("s1");
    expect(cached).not.toContain("s2");
  } finally {
    await f.cleanup();
  }
}, 120_000);

test("with less than the base share left, a later flow's base capture is skipped and its states still checked", async () => {
  const f = await changedFixture({}, 1);
  try {
    await f.write(
      ".idiom/flows/zzz.json",
      JSON.stringify({
        id: "zzz",
        title: "Later",
        setup: [],
        intent: [],
        states: [{ id: "later", description: "Later", url: "/r0", expect: {} }],
      }),
    );
    await f.commit();
    await changeAll(f, 1);
    // Runs: 1 = site base, 2 = site head (spends 60%), then zzz head only.
    const { calls, capture } = harness(undefined, (call, skip) => {
      if (call === 2) skip(6 * 60_000);
    });
    const result = await checkChanged({
      project: f.directory,
      changed: true,
      budget: { ms: 10 * 60_000 },
      dependencies: { capture },
    });
    expect(calls).toEqual(["s0", "s0", "later"]);
    expect(result.checkedStates).toBe(2);
    const later = result.checks.find((entry) => entry.flow === "zzz");
    if (later?.status !== "checked") throw new Error("not checked");
    expect(later.summary.baselineNotApplied).toContain(
      "base capture skipped: budget reserved for the changed states",
    );
  } finally {
    await f.cleanup();
  }
}, 120_000);

test("a turn-end check never captures a base, and a flow it cannot run is listed and never recorded as checked", async () => {
  const f = await changedFixture({}, 2);
  try {
    await changeAll(f, 2);
    const { calls, capture } = harness();
    const result = await checkChanged({
      project: f.directory,
      changed: true,
      budget: { ms: 10 * 60_000 },
      baseCapture: false,
      dependencies: { capture },
    });
    // Head states only: no base capture run.
    expect(calls).toEqual(["s0", "s1"]);
    const entry = result.checks[0];
    if (entry?.status !== "checked") throw new Error("not checked");
    expect(entry.summary.baselineNotApplied).toContain(
      "a turn-end check uses only the running app",
    );

    const hookState = async () =>
      JSON.parse(
        await readFile(
          join(f.directory, ".idiom/agent-hooks/state.json"),
          "utf8",
        ).catch(() => "{}"),
      );
    const published = (await hookState()).check?.id;
    await f.write(
      "app/r0/page.tsx",
      "export default function Page() { return <section />; }\n",
    );
    const skipped = harness();
    const ineligible = await checkChanged({
      project: f.directory,
      changed: true,
      baseCapture: false,
      flowEligible: () => "needs its own build; not run at turn end",
      dependencies: { capture: skipped.capture },
    });
    expect(skipped.calls).toEqual([]);
    expect(ineligible.checks).toEqual([
      {
        flow: "site",
        status: "not-checked",
        reason: "needs its own build; not run at turn end",
      },
    ]);
    // Never acknowledged as a complete check: the last published one stands.
    expect((await hookState()).check?.id).toBe(published);
  } finally {
    await f.cleanup();
  }
}, 120_000);

test("a turn-end check leaves a flow unjudged when its only baseline is from another checks configuration", async () => {
  const f = await changedFixture({}, 1);
  try {
    const recorded = await f.commit("recorded");
    const record = (configHash: string) => ({
      commit: recorded,
      recordedAt: new Date().toISOString(),
      idiomVersion: "test",
      configHash,
      tuples: [
        {
          state: "s0",
          viewport: "wide",
          colorScheme: "light" as const,
          findings: [],
        },
      ],
    });
    await writeBaselineRecord(
      baselinePath(join(f.directory, ".idiom/baselines"), "site"),
      "site",
      record(`sha256:${"0".repeat(64)}`),
    );
    // The base moves past the record, so only a fallback comparison exists.
    await f.commit("later");
    await changeAll(f, 1);
    const { capture } = harness();
    const result = await checkChanged({
      project: f.directory,
      changed: true,
      baseCapture: false,
      dependencies: { capture },
    });
    const entry = result.checks[0];
    if (entry?.status !== "checked") throw new Error("not checked");

    expect(entry.summary.baselineNotApplied).toMatch(
      /stale \(checks configuration changed since it was recorded\)/,
    );
  } finally {
    await f.cleanup();
  }
}, 120_000);
