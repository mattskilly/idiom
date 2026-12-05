import { execFile } from "node:child_process";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import { expect, test } from "vitest";
import { findResumableRun } from "../src/baseline/resume.js";
import { createArtifactWorkspace } from "../src/capture/artifacts.js";
import type { CaptureDependencies } from "../src/capture/run.js";
import type { BrowserTuple, TupleResult } from "../src/capture/types.js";
import { run as runCli } from "../src/cli.js";
import { baselineRecordCommand } from "../src/commands/baseline.js";
import { checkWithReview, renderCheckSummary } from "../src/commands/check.js";
import { RunFailure } from "../src/errors.js";
import { productionFixture } from "./production-support.js";

// One state Idiom throws on is that state's failure alone: the others are
// judged, the report is written, and the run exits 3 (unjudged), or 1 when
// a blocking finding exists elsewhere.

const exec = promisify(execFile);

function pass(
  tuple: BrowserTuple | import("../src/capture/types.js").ElectronTuple,
  blocking: boolean,
): TupleResult {
  return {
    ok: true,
    status: 200,
    dom: '<html lang="en"><title>Ready</title><body><button id="save">Save</button></body></html>',
    screenshot: PNG.sync.write(new PNG({ width: 1, height: 1 })),
    axe: {
      violations:
        blocking && tuple.state.id === "home"
          ? [
              {
                id: "button-name",
                impact: "critical",
                nodes: [
                  { target: ["#save"], html: '<button id="save"></button>' },
                ],
              },
            ]
          : [],
    },
    console: [],
    observations: {
      version: 2,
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
      maskMembership: [],
    } as TupleResult["observations"],
    mismatches: [],
    startedAt: "2026-12-01T00:00:00Z",
    endedAt: "2026-12-01T00:00:00Z",
  };
}

/** `broken` (or the named state) throws; `home` carries a blocking finding when asked. */
function capture(
  options: { blocking?: boolean; throws?: () => Error; broken?: string } = {},
): CaptureDependencies {
  return {
    readHost: () => ({ load: [0, 0, 0], coreCount: 11 }),
    measureReadyUrl: async () => 1,
    browserLauncher: async () => ({
      version: "test",
      close: async () => {},
      capture: async (tuple) => {
        if (tuple.state.id === (options.broken ?? "broken"))
          throw options.throws?.() ?? new Error("probe exploded\n  at resize");
        return pass(tuple, options.blocking === true);
      },
    }),
  };
}

async function twoStateProject() {
  const f = await productionFixture({}, true);
  await writeFile(
    join(f.directory, ".idiom/flows/fixture.json"),
    JSON.stringify({
      ...f.flow,
      states: ["home", "broken"].map((id) => ({
        id,
        description: id,
        url: "/",
        expect: {},
      })),
    }),
  );
  await exec("git", ["add", "."], { cwd: f.directory });
  await exec(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "two states",
    ],
    { cwd: f.directory },
  );
  return f;
}

async function cli(directory: string, args: string[], deps = capture()) {
  let stdout = "";
  let stderr = "";
  const code = await runCli(["node", "idiom", "check", ...args], {
    cwd: directory,
    capture: deps,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
}

test("a state that throws is errored: the others are judged and the report names it", async () => {
  const f = await twoStateProject();
  try {
    const checked = await checkWithReview({
      project: f.directory,
      flow: "fixture",
      dependencies: { capture: capture({ blocking: true }) },
    });
    const summary = checked.summary;
    expect(summary.erroredStates).toEqual([
      {
        state: "broken",
        viewport: "desktop",
        colorScheme: "light",
        message: "probe exploded\n  at resize",
      },
    ]);
    expect(summary.verdict).toBeUndefined();
    // home was judged; broken raises no missing-state finding.
    expect(
      summary.findings.some((finding) => finding.where.startsWith("home/")),
    ).toBe(true);
    expect(
      summary.findings.filter((finding) => finding.where.startsWith("broken/")),
    ).toEqual([]);
    const metadata = JSON.parse(
      await readFile(
        join(summary.runDirectory, "broken", "desktop", "metadata.json"),
        "utf8",
      ),
    );
    expect(metadata.failure).toMatchObject({ stage: "errored" });
    // A run that completed keeps no partial list beside run.json.
    await expect(
      readFile(join(summary.runDirectory, "partial-report.json")),
    ).rejects.toThrow();
    expect(renderCheckSummary(summary)).toContain(
      "Errored states:\n  broken/desktop/light: errored: probe exploded",
    );
    expect(await readFile(checked.review.reportPath, "utf8")).toContain(
      "Errored: probe exploded",
    );
    expect(await readFile(checked.review.htmlReportPath, "utf8")).toContain(
      "<strong>Errored:</strong> probe exploded",
    );
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
}, 60_000);

test.each([
  [["--fail-on", "major"], false, 3],
  [["--deferred", "warn"], false, 3],
  [["--fail-on", "major"], true, 1],
  [["--deferred", "warn"], true, 1],
] as const)(
  "CLI check with an errored state exits by the ladder (%j, blocking %s → %i)",
  async (flags, blocking, expected) => {
    const f = await twoStateProject();
    try {
      const { code, stdout, stderr } = await cli(
        f.directory,
        ["fixture", "--json", ...flags],
        capture({ blocking }),
      );
      expect(code, stderr).toBe(expected);
      expect(JSON.parse(stdout).erroredStates).toHaveLength(1);
      expect(stderr).not.toContain("continuing because --deferred warn");
      expect(stderr.includes("1 state(s) errored and were not judged")).toBe(
        !blocking,
      );
    } finally {
      await rm(f.directory, { recursive: true, force: true });
    }
  },
  60_000,
);

test("a setup failure thrown from capture still ends the run with exit 2", async () => {
  const f = await twoStateProject();
  try {
    const { code } = await cli(
      f.directory,
      ["fixture"],
      capture({
        throws: () =>
          new RunFailure({
            stage: "capture",
            cause: "browser-launch",
            headline: "capture failed to start",
            hint: "reinstall",
          }),
      }),
    );
    expect(code).toBe(2);
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
}, 60_000);

test("a throw in the probe pass errors only that state: the check judges the rest and writes the report", async () => {
  const f = await twoStateProject();
  try {
    const probed: string[] = [];
    const checked = await checkWithReview({
      project: f.directory,
      flow: "fixture",
      dependencies: {
        capture: {
          readHost: () => ({ load: [0, 0, 0], coreCount: 8 }),
          measureReadyUrl: async () => 1,
          browserLauncher: async () => ({
            version: "test",
            planProbes: true,
            close: async () => {},
            capture: async (tuple) => {
              const probePass =
                tuple.probe === true && tuple.enumerateProbe !== true;
              if (probePass) probed.push(tuple.state.id);
              if (probePass && tuple.state.id === "broken")
                throw new Error("resize-handles probe exploded");
              const result = pass(tuple, true);
              // The enumerate pass leaves candidates; only a merged probe
              // pass removes them, so a stale file would fail the load.
              return {
                ...result,
                observations: {
                  ...result.observations,
                  probe: {
                    status: "ran",
                    results: [],
                    candidates: [
                      {
                        path: "main > button",
                        selector: "#save",
                        name: "Save",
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
      },
    });
    expect(probed.filter((state) => state === "broken")).toHaveLength(1);
    const summary = checked.summary;
    expect(summary.erroredStates).toEqual([
      expect.objectContaining({
        state: "broken",
        message: "resize-handles probe exploded",
      }),
    ]);
    expect(
      summary.findings.some((finding) => finding.where.startsWith("home/")),
    ).toBe(true);
    expect(
      summary.findings.filter((finding) => finding.where.startsWith("broken/")),
    ).toEqual([]);
    await expect(
      readFile(
        join(summary.runDirectory, "broken", "desktop", "observations.json"),
      ),
    ).rejects.toThrow();
    expect(await readFile(checked.review.reportPath, "utf8")).toContain(
      "Errored: resize-handles probe exploded",
    );
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
}, 60_000);

test("check --gate exits 3 for an errored state, and --deferred warn does not waive it", async () => {
  const { changedFixture } = await import("./changed-support.js");
  const f = await changedFixture();
  try {
    await f.write(
      "app/r1/page.tsx",
      "export default function Page() { return <article /> }",
    );
    let stdout = "";
    let stderr = "";
    const code = await runCli(
      [
        "node",
        "idiom",
        "check",
        "--gate",
        "--budget",
        "30m",
        "--fail-on",
        "major",
        "--deferred",
        "warn",
        "--json",
      ],
      {
        cwd: f.directory,
        capture: capture({ broken: "s1" }),
        stdout: (value) => {
          stdout += value;
        },
        stderr: (value) => {
          stderr += value;
        },
      },
    );
    expect(code, stderr).toBe(3);
    expect(stderr).toContain("1 state(s) errored and were not judged (site/s1");
    expect(JSON.parse(stdout).erroredStates).toEqual([
      expect.objectContaining({ flow: "site", state: "s1" }),
    ]);
  } finally {
    await f.cleanup();
  }
}, 120_000);

async function configureBudget(
  directory: string,
  options: {
    time?: boolean;
    electron?: boolean;
    design?: boolean;
    multiple?: boolean;
  } = {},
) {
  const projectPath = join(directory, ".idiom/project.json");
  const project = JSON.parse(await readFile(projectPath, "utf8"));
  project.capture = {
    ...project.capture,
    concurrency: 1,
    ...(options.time ? { stateMaxMinutes: 0.01 } : {}),
  };
  if (options.multiple)
    project.viewports = ["desktop", "small", "compact"].map((name, i) => ({
      name,
      width: 800 - i * 100,
      height: 600,
    }));
  await writeFile(projectPath, JSON.stringify(project));
  const path = join(directory, ".idiom/flows/fixture.json");
  const flow = JSON.parse(await readFile(path, "utf8"));
  flow.states.reverse(); // Victim first; healthy work must continue afterward.
  if (options.electron) {
    flow.target = {
      kind: "electron",
      launch: { executablePath: "/unused/electron" },
      window: { title: "Fixture" },
    };
    delete flow.health;
    flow.setup = [];
    for (const state of flow.states) delete state.url;
  }
  if (options.design)
    flow.states[0].design = { source: "https://example.com/design" };
  await writeFile(path, JSON.stringify(flow));
  await exec("git", ["add", "."], { cwd: directory });
  await exec(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "budget fixture",
    ],
    { cwd: directory },
  );
}

function waitForAbort(signal: AbortSignal | undefined, onAbort = () => {}) {
  if (!signal) throw new Error("state signal missing");
  return new Promise<void>((resolve) => {
    const done = () => {
      onAbort();
      resolve();
    };
    if (signal.aborted) done();
    else signal.addEventListener("abort", done, { once: true });
  });
}

/** Real budget expiry, with injected pressure only while the victim is active. */
function budgetCapture(
  options: {
    time?: boolean;
    blocking?: boolean;
    broken?: string;
    phase?: "probe" | "design" | undefined;
  } = {},
): CaptureDependencies {
  let high = false;
  let designs = 0;
  return {
    ...capture(),
    readHeap: () => ({ used: high ? 90 : 10, limit: 100 }),
    browserLauncher: async () => ({
      version: "budget test",
      planProbes: options.phase === "probe",
      close: async () => {},
      capture: async (tuple) => {
        const victim =
          options.phase === "design"
            ? tuple.state.id === "design"
            : tuple.state.id === (options.broken ?? "broken");
        const phase =
          options.phase !== "probe" || (tuple.probe && !tuple.enumerateProbe);
        if (
          victim &&
          phase &&
          (options.phase !== "design" || ++designs === 2)
        ) {
          high = !options.time;
          await waitForAbort(tuple.signal, () => {
            high = false;
          });
          throw new Error("adapter cancellation");
        }
        const result = pass(tuple, options.blocking === true);
        if (options.phase === "probe")
          return {
            ...result,
            observations: {
              ...result.observations,
              probe: {
                status: "ran",
                results: [],
                ...(tuple.state.id === "broken" && tuple.enumerateProbe
                  ? {
                      candidates: [
                        {
                          path: "main > button",
                          selector: "#save",
                          name: "Save",
                          repeated: false,
                          region: "main",
                        },
                      ],
                    }
                  : {}),
              },
            } as TupleResult["observations"],
          };
        return result;
      },
    }),
  };
}

test.each([false, true])(
  "expiry on resume invalidates carried evidence too (time=%s)",
  async (time) => {
    const f = await twoStateProject();
    try {
      await configureBudget(f.directory, { multiple: true, time });
      const controller = new AbortController();
      await expect(
        baselineRecordCommand({
          project: f.directory,
          flow: "fixture",
          dependencies: {
            capture: {
              ...capture({ broken: "unused" }),
              readHeap: () => ({ used: 10, limit: 100 }),
              signal: controller.signal,
              createArtifactWorkspace: async (options) => {
                const workspace = await createArtifactWorkspace(options);
                const lifecycle = workspace.lifecycle;
                if (!lifecycle) throw new Error("missing lifecycle");
                const checkpoint = lifecycle.checkpoint.bind(lifecycle);
                lifecycle.checkpoint = async (
                  where,
                  timing,
                  commit,
                  options,
                ) => {
                  await checkpoint(where, timing, commit, options);
                  if (options?.final && !controller.signal.aborted)
                    controller.abort(
                      new Error("interrupt after first final tuple"),
                    );
                };
                return workspace;
              },
            },
          },
        }),
      ).rejects.toThrow("interrupt after first final tuple");
      const interrupted = await findResumableRun(
        join(f.directory, ".idiom/reports"),
        "fixture",
      );
      expect(interrupted.record.finalTuples).toEqual([
        { state: "broken", viewport: "desktop", colorScheme: "light" },
      ]);
      const carried = join(interrupted.directory, "broken/desktop");
      const original = await readFile(join(carried, "metadata.json"), "utf8");
      expect(JSON.parse(original).failure).toBeNull();
      expect(await readFile(join(carried, "screenshot.png"))).toBeTruthy();

      const resumed = await baselineRecordCommand({
        project: f.directory,
        flow: "fixture",
        resume: true,
        dependencies: { capture: budgetCapture({ time, blocking: true }) },
      });
      expect(resumed.resumed).toMatchObject({ carried: 1, captured: 5 });
      expect(resumed.stateBudgetFailures).toEqual([
        expect.objectContaining({
          state: "broken",
          tuples: 3,
          message: expect.stringContaining(
            time ? "capture.stateMaxMinutes" : "heap watchdog",
          ),
        }),
      ]);
      const baseline = JSON.parse(await readFile(resumed.path, "utf8"))
        .records[0];
      expect(
        baseline.tuples.map((tuple: { state: string }) => tuple.state),
      ).toEqual(["home", "home", "home"]);
      let composedId: string | undefined;
      const reports = join(f.directory, ".idiom/reports");
      for (const name of await readdir(reports)) {
        if (name.startsWith(".")) continue;
        const record = JSON.parse(
          await readFile(join(reports, name, "run.json"), "utf8"),
        );
        if (record.resumedFrom) composedId = name;
      }
      if (!composedId) throw new Error("missing composed run");
      const checked = await checkWithReview({
        project: f.directory,
        flow: "fixture",
        from: composedId,
        all: true,
      });
      await assertBudgetReport(
        checked,
        time ? "capture.stateMaxMinutes" : "heap watchdog",
        3,
      );
      // Composition must not mutate the interrupted source's reusable evidence.
      expect(await readFile(join(carried, "metadata.json"), "utf8")).toBe(
        original,
      );
      expect(await readFile(join(carried, "screenshot.png"))).toBeTruthy();
    } finally {
      await rm(f.directory, { recursive: true, force: true });
    }
  },
  60_000,
);

async function assertBudgetReport(
  checked: Awaited<ReturnType<typeof checkWithReview>>,
  reason: string,
  count: number,
) {
  const { summary, review } = checked;
  expect(summary.erroredStates).toHaveLength(count);
  expect(summary.erroredStates).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        state: "broken",
        message: expect.stringContaining(reason),
      }),
    ]),
  );
  expect(
    summary.captureFailures
      ?.filter((entry) => entry.state === "broken")
      .every((entry) => entry.errored),
  ).toBe(true);
  expect(
    summary.findings.some((finding) => finding.where.startsWith("home/")),
  ).toBe(true);
  expect(
    summary.findings.filter((finding) => finding.where.startsWith("broken/")),
  ).toEqual([]);
  for (const state of summary.erroredStates ?? []) {
    const directory = join(summary.runDirectory, state.state, state.viewport);
    const metadata = JSON.parse(
      await readFile(join(directory, "metadata.json"), "utf8"),
    );
    expect(metadata.failure).toMatchObject({
      stage: "state-budget",
      message: expect.stringContaining(reason),
    });
    await expect(readdir(join(directory, "design"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    for (const name of ["dom.html", "observations.json", "screenshot.png"])
      await expect(readFile(join(directory, name))).rejects.toThrow();
  }
  const record = JSON.parse(
    await readFile(join(summary.runDirectory, "run.json"), "utf8"),
  );
  expect(record.status).toBe("complete");
  expect(record.deferredTuples).toEqual([]);
  expect(record.interruption).toBeUndefined();
  for (const path of [review.reportPath, review.htmlReportPath])
    expect(await readFile(path, "utf8")).toContain(reason);
}

test.each([undefined, "probe", "design"] as const)(
  "heap expiry during %s invalidates all victim evidence and completes the report",
  async (phase) => {
    const f = await twoStateProject();
    try {
      await configureBudget(f.directory, {
        multiple: true,
        design: phase === "design",
      });
      const checked = await checkWithReview({
        project: f.directory,
        flow: "fixture",
        dependencies: { capture: budgetCapture({ phase, blocking: true }) },
      });
      await assertBudgetReport(checked, "heap watchdog", 3);
    } finally {
      await rm(f.directory, { recursive: true, force: true });
    }
  },
  60_000,
);

test.each(["throw", "failure", "success", "time"] as const)(
  "Electron state expiry normalizes %s settlement and continues after all victim tuples",
  async (settlement) => {
    const f = await twoStateProject();
    try {
      await configureBudget(f.directory, {
        electron: true,
        multiple: true,
        time: settlement === "time",
      });
      let high = false;
      let victimCalls = 0;
      let closes = 0;
      const checked = await checkWithReview({
        project: f.directory,
        flow: "fixture",
        dependencies: {
          capture: {
            readHost: () => ({ load: [0, 0, 0], coreCount: 8 }),
            readHeap: () => ({ used: high ? 90 : 10, limit: 100 }),
            electronLauncher: async ({ signal }) => ({
              effectiveEnvironment: {},
              close: async () => {
                closes++;
              },
              capture: async (tuple) => {
                if (tuple.state.id === "broken" && ++victimCalls === 2) {
                  high = settlement !== "time";
                  tuple.onActivity?.("Electron window");
                  await waitForAbort(tuple.signal, () => {
                    high = false;
                  });
                  expect(signal?.aborted).toBe(false);
                  if (settlement === "throw" || settlement === "time")
                    throw new Error("cancelled");
                  if (settlement === "failure")
                    return {
                      version: "mock Electron",
                      result: {
                        ok: false,
                        stage: "window",
                        message: "cancelled",
                        console: [],
                        mismatches: [],
                        startedAt: "2026-12-01T00:00:00Z",
                        endedAt: "2026-12-01T00:00:00Z",
                      },
                    };
                }
                return { version: "mock Electron", result: pass(tuple, true) };
              },
            }),
          },
        },
      });
      expect(victimCalls).toBe(2);
      expect(closes).toBe(1);
      await assertBudgetReport(
        checked,
        settlement === "time"
          ? "capture.stateMaxMinutes=0.01"
          : "heap watchdog",
        3,
      );
    } finally {
      await rm(f.directory, { recursive: true, force: true });
    }
  },
  60_000,
);

test.each([
  { time: true, flags: [], blocking: false, expected: 3 },
  { time: true, flags: ["--deferred", "warn"], blocking: false, expected: 3 },
  { time: true, flags: [], blocking: true, expected: 1 },
  { time: false, flags: ["--deferred", "warn"], blocking: false, expected: 3 },
])(
  "CLI resource expiry follows the exit ladder (%j)",
  async ({ time, flags, blocking, expected }) => {
    const f = await twoStateProject();
    try {
      await configureBudget(f.directory, { time });
      const { code, stdout, stderr } = await cli(
        f.directory,
        ["fixture", "--json", ...flags],
        budgetCapture({ time, blocking }),
      );
      expect(code, stderr).toBe(expected);
      const summary = JSON.parse(stdout);
      expect(summary.erroredStates[0].message).toContain(
        time ? "capture.stateMaxMinutes" : "heap watchdog",
      );
      expect(await readFile(summary.reportPath, "utf8")).toContain("Errored");
    } finally {
      await rm(f.directory, { recursive: true, force: true });
    }
  },
  60_000,
);

test.each([
  { flags: ["--gate"] },
  { flags: ["--gate", "--deferred", "warn"] },
  { flags: ["--changed", "--deferred", "warn"] },
])(
  "actual time expiry in %j is unjudged and flow-qualified",
  async ({ flags }) => {
    const { changedFixture } = await import("./changed-support.js");
    const f = await changedFixture();
    try {
      const path = join(f.directory, ".idiom/project.json");
      const project = JSON.parse(await readFile(path, "utf8"));
      project.capture.stateMaxMinutes = 0.01;
      await writeFile(path, JSON.stringify(project));
      await f.commit();
      await f.write(
        "app/r1/page.tsx",
        "export default function Page() { return <article /> }",
      );
      const { code, stdout, stderr } = await cli(
        f.directory,
        [...flags, "--budget", "30m", "--json"],
        budgetCapture({ time: true, broken: "s1" }),
      );
      expect(code, stderr).toBe(3);
      expect(stderr).toContain("site/s1");
      expect(JSON.parse(stdout).erroredStates).toEqual([
        expect.objectContaining({
          flow: "site",
          state: "s1",
          message: expect.stringContaining("capture.stateMaxMinutes"),
        }),
      ]);
    } finally {
      await f.cleanup();
    }
  },
  60_000,
);

test.each(["time", "owner"] as const)(
  "Electron CLI keeps %s cancellation semantics under --deferred warn",
  async (kind) => {
    const f = await twoStateProject();
    try {
      await configureBudget(f.directory, {
        electron: true,
        time: kind === "time",
      });
      const controller = new AbortController();
      const { CaptureInterrupted } = await import(
        "../src/capture/ownership.js"
      );
      const { code, stdout, stderr } = await cli(
        f.directory,
        ["fixture", "--deferred", "warn", "--json"],
        {
          signal: controller.signal,
          readHost: () => ({ load: [0, 0, 0], coreCount: 8 }),
          readHeap: () => ({ used: 10, limit: 100 }),
          electronLauncher: async () => ({
            effectiveEnvironment: {},
            close: async () => {},
            capture: async (tuple) => {
              if (tuple.state.id === "broken") {
                if (kind === "owner")
                  controller.abort(new CaptureInterrupted("SIGINT"));
                await waitForAbort(tuple.signal);
                throw new Error("cancelled");
              }
              return { version: "mock Electron", result: pass(tuple, false) };
            },
          }),
        },
      );
      if (kind === "owner") {
        expect(code, stderr).toBe(1);
        expect(stderr).toContain("capture interrupted by SIGINT");
        const reports = join(f.directory, ".idiom/reports");
        const run = (await readdir(reports, { withFileTypes: true })).find(
          (entry) => entry.isDirectory() && !entry.name.startsWith("."),
        );
        expect(run).toBeDefined();
        const record = JSON.parse(
          await readFile(join(reports, run?.name ?? "", "run.json"), "utf8"),
        );
        expect(record.status).toBe("interrupted");
        expect(record.interruption).toMatchObject({
          reason: "signal",
          signal: "SIGINT",
        });
      } else {
        expect(code, stderr).toBe(3);
        const summary = JSON.parse(stdout);
        const record = JSON.parse(
          await readFile(join(summary.runDirectory, "run.json"), "utf8"),
        );
        expect(record.status).toBe("complete");
        expect(summary.erroredStates[0].message).toContain(
          "capture.stateMaxMinutes",
        );
        expect(summary.interruption).toBeUndefined();
      }
    } finally {
      await rm(f.directory, { recursive: true, force: true });
    }
  },
  60_000,
);

test("design expiry repairs healthy collapsed tuples before removing their representative", async () => {
  const f = await twoStateProject();
  try {
    const path = join(f.directory, ".idiom/flows/fixture.json");
    const flow = JSON.parse(await readFile(path, "utf8"));
    flow.toggles = { drawer: { closed: [], open: [] } };
    flow.toggleRegions = ["main"];
    flow.states.find((state: { id: string }) => state.id === "broken").design =
      { source: "https://example.com/design" };
    await writeFile(path, JSON.stringify(flow));
    await exec("git", ["add", "."], { cwd: f.directory });
    await exec(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-qm",
        "collapsed design fixture",
      ],
      { cwd: f.directory },
    );
    let high = false;
    let active = "";
    const checked = await checkWithReview({
      project: f.directory,
      flow: "fixture",
      dependencies: {
        capture: {
          ...capture(),
          readHeap: () => ({ used: high ? 90 : 10, limit: 100 }),
          onActivity: (activity) => {
            active = activity.state;
          },
          browserLauncher: async () => ({
            version: "test",
            measure: async () => "same layout",
            close: async () => {},
            capture: async (tuple) => {
              if (
                tuple.state.id === "design" &&
                active === "broken.drawer-closed"
              ) {
                high = true;
                await waitForAbort(tuple.signal, () => {
                  high = false;
                });
                throw new Error("design cancelled");
              }
              return pass(tuple, true);
            },
          }),
        },
      },
    });
    expect(checked.summary.erroredStates).toEqual([
      expect.objectContaining({
        state: "broken.drawer-closed",
        message: expect.stringContaining("heap watchdog"),
      }),
    ]);
    const run = checked.summary.runDirectory;
    const healthy = join(run, "broken.drawer-open/desktop");
    expect(
      JSON.parse(await readFile(join(healthy, "metadata.json"), "utf8"))
        .layoutRepresentative,
    ).toBeUndefined();
    expect(await readFile(join(healthy, "screenshot.png"))).toBeTruthy();
    const combinations = JSON.parse(
      await readFile(join(run, "combinations.json"), "utf8"),
    );
    expect(
      combinations.collapsed.some(
        (entry: { sameAs: { state: string } }) =>
          entry.sameAs.state === "broken.drawer-closed",
      ),
    ).toBe(false);
    await expect(
      readFile(join(run, "broken.drawer-closed/desktop/screenshot.png")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
}, 60_000);
