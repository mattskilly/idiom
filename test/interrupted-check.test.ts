import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import { expect, test } from "vitest";
import type { CaptureDependencies } from "../src/capture/run.js";
import {
  assertCompleteRun,
  completeRunNames,
  recoverInterruptedRun,
} from "../src/capture/run-lifecycle.js";
import { runProgress } from "../src/capture/run-progress.js";
import { type RunRecord, runRecordSchema } from "../src/capture/run-record.js";
import type { BrowserTuple, TupleResult } from "../src/capture/types.js";
import { run as runCli } from "../src/cli.js";
import { checkWithReview, renderCheckSummary } from "../src/commands/check.js";
import { renderDoctorReport } from "../src/commands/doctor.js";
import { findInterruptedRuns } from "../src/doctor/run.js";
import { IdiomError } from "../src/errors.js";
import { productionFixture } from "./production-support.js";

// A check whose capture dies part-way judges the states that finished,
// reports the rest as unfinished, and exits 3. Only check may read the
// interrupted run; every other reader keeps refusing it.

const exec = promisify(execFile);

function pass(tuple: BrowserTuple, blocking: boolean): TupleResult {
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

type OnDisk = { run: RunRecord; partial: Record<string, unknown> };

/** Run-fatal on `fatal` (default "third"); reads the run's files as an OOM would leave them. */
function capture(
  options: {
    blocking?: boolean;
    fatal?: string;
    seen?: (disk: OnDisk) => void;
  } = {},
): CaptureDependencies {
  return {
    readHost: () => ({ load: [0, 0, 0], coreCount: 11 }),
    measureReadyUrl: async () => 1,
    browserLauncher: async () => ({
      version: "test",
      close: async () => {},
      capture: async (tuple) => {
        if (tuple.state.id === (options.fatal ?? "third")) {
          await options.seen?.(await onDisk(tuple));
          throw new IdiomError("capture failed on an uncaught browser error");
        }
        return pass(tuple, options.blocking === true);
      },
    }),
  };
}

let reports = "";
async function onDisk(_tuple: BrowserTuple): Promise<OnDisk> {
  const { readdir } = await import("node:fs/promises");
  const [name] = (await readdir(reports)).filter((n) => !n.startsWith("."));
  const directory = join(reports, name ?? "");
  return {
    run: JSON.parse(await readFile(join(directory, "run.json"), "utf8")),
    partial: JSON.parse(
      await readFile(join(directory, "partial-report.json"), "utf8"),
    ),
  };
}

async function threeStateProject() {
  const f = await productionFixture({}, true);
  reports = join(f.directory, ".idiom", "reports");
  await writeFile(
    join(f.directory, ".idiom/flows/fixture.json"),
    JSON.stringify({
      ...f.flow,
      states: ["home", "second", "third"].map((id) => ({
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
      "three states",
    ],
    { cwd: f.directory },
  );
  return f;
}

async function cli(
  directory: string,
  args: string[],
  deps: CaptureDependencies,
) {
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

test("a run killed after two states reports them, names the third, and only check reads it", async () => {
  const f = await threeStateProject();
  try {
    let disk: OnDisk | undefined;
    const checked = await checkWithReview({
      project: f.directory,
      flow: "fixture",
      salvageInterrupted: true,
      dependencies: {
        capture: capture({
          blocking: true,
          seen: (value) => {
            disk = value;
          },
        }),
      },
    });
    // What a heap abort would leave: the record names the state in progress.
    expect(disk?.run.inProgress).toEqual([
      expect.objectContaining({ state: "third", phase: "capture" }),
    ]);
    expect(disk?.partial).toMatchObject({
      incomplete: true,
      finished: [
        expect.objectContaining({ state: "home" }),
        expect.objectContaining({ state: "second" }),
      ],
      inProgress: [expect.objectContaining({ state: "third" })],
    });
    const summary = checked.summary;
    expect(summary.interruption).toMatchObject({
      reason: "capture-failed",
      finished: 2,
      total: 3,
      inProgress: [expect.objectContaining({ state: "third" })],
    });
    expect(summary.erroredStates).toEqual([
      expect.objectContaining({ state: "third", unfinished: "in-progress" }),
    ]);
    expect(
      summary.findings.some((finding) => finding.where.startsWith("home/")),
    ).toBe(true);
    expect(
      summary.findings.filter((finding) => finding.where.startsWith("third/")),
    ).toEqual([]);
    expect(renderCheckSummary(summary)).toContain(
      "Unfinished states:\n  third/desktop/light: in progress (capture) when the run stopped",
    );
    const report = await readFile(checked.review.reportPath, "utf8");
    expect(report).toContain(
      "Incomplete run: capture failed on an uncaught browser error. 2 of 3 finished. In progress: third/desktop (capture).",
    );
    expect(report).toContain(
      "Not judged: the run stopped before this state finished.",
    );
    const run = summary.runDirectory;
    const record = runRecordSchema.parse(
      JSON.parse(await readFile(join(run, "run.json"), "utf8")),
    );
    expect(record.status).toBe("interrupted");

    // Every other reader keeps refusing the run.
    await expect(assertCompleteRun(run)).rejects.toThrow(/is interrupted/);
    expect(await completeRunNames(reports)).not.toContain(record.runId);
    const from = await cli(
      f.directory,
      ["fixture", "--from", record.runId ?? ""],
      capture(),
    );
    expect(from.code).not.toBe(0);
    expect(from.stderr).toContain("is interrupted");

    // The next command to touch a run whose process vanished names the
    // state, as does doctor.
    await writeFile(
      join(run, "run.json"),
      JSON.stringify({
        ...record,
        status: "running",
        owner: { pid: 2 ** 22 + 17 },
        interruption: undefined,
        endedAt: undefined,
      }),
    );
    const lines: string[] = [];
    await recoverInterruptedRun(run, {
      exists: () => false,
      diagnostic: (line) => lines.push(line),
    });
    expect(lines).toEqual([
      expect.stringContaining(
        "was interrupted (process gone) after 2 of 3 tuples. In progress: third/desktop (capture).",
      ),
    ]);
    const interrupted = await findInterruptedRuns(reports, ["fixture"]);
    expect(interrupted).toEqual([
      expect.objectContaining({
        flow: "fixture",
        reason: "process-gone",
        finished: 2,
        total: 3,
      }),
    ]);
    expect(
      renderDoctorReport({ ok: true, steps: [], interruptedRuns: interrupted }),
    ).toContain(
      `Last check of fixture (${record.runId}) stopped (process-gone) with third/desktop in progress (capture); 2 of 3 finished.`,
    );
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
}, 60_000);

test("without salvage, or before any state finished, the check fails as before", async () => {
  const f = await threeStateProject();
  try {
    await expect(
      checkWithReview({
        project: f.directory,
        flow: "fixture",
        dependencies: { capture: capture() },
      }),
    ).rejects.toThrow("capture failed on an uncaught browser error");
    await expect(
      checkWithReview({
        project: f.directory,
        flow: "fixture",
        salvageInterrupted: true,
        dependencies: { capture: capture({ fatal: "home" }) },
      }),
    ).rejects.toThrow("capture failed on an uncaught browser error");
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
}, 60_000);

test.each([
  [[], false, 3],
  [["--deferred", "warn"], false, 3],
  [["--deferred", "warn"], true, 1],
] as const)(
  "CLI check of an interrupted run exits by the ladder (%j, blocking %s → %i)",
  async (flags, blocking, expected) => {
    const f = await threeStateProject();
    try {
      const { code, stdout, stderr } = await cli(
        f.directory,
        ["fixture", "--json", "--fail-on", "major", ...flags],
        capture({ blocking }),
      );
      expect(code, stderr).toBe(expected);
      const json = JSON.parse(stdout);
      expect(json.incomplete).toBe(true);
      expect(json.erroredStates).toEqual([
        expect.objectContaining({ state: "third", unfinished: "in-progress" }),
      ]);
      expect(
        stderr.includes(
          "1 state(s) not finished: the run was interrupted while fixture/third/desktop was in progress",
        ),
      ).toBe(!blocking);
    } finally {
      await rm(f.directory, { recursive: true, force: true });
    }
  },
  60_000,
);

test("a death in probe rounds leaves probe-owed states captured, probe incomplete, and unjudged", async () => {
  const f = await threeStateProject();
  try {
    const checked = await checkWithReview({
      project: f.directory,
      flow: "fixture",
      salvageInterrupted: true,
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
              if (probePass && tuple.state.id === "second")
                throw new IdiomError(
                  "capture failed on an uncaught browser error",
                );
              const result = pass(tuple, true);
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
    const summary = checked.summary;
    expect(summary.erroredStates?.map((state) => state.unfinished)).toEqual([
      "captured-probe-incomplete",
      "captured-probe-incomplete",
      "captured-probe-incomplete",
    ]);
    expect(summary.interruption).toMatchObject({ finished: 0, total: 3 });
    expect(summary.findings).toEqual([]);
    expect(renderCheckSummary(summary)).toContain(
      "second/desktop/light: captured, probe incomplete",
    );
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
}, 60_000);

test("run progress: finished needs final, or checkpointed with nothing owed", () => {
  const at = "2026-12-01T00:00:00.000Z";
  const tuple = (state: string) => ({
    state,
    viewport: "desktop",
    colorScheme: "light" as const,
  });
  const states = [
    "final",
    "done",
    "probe",
    "retry",
    "design",
    "running",
    "idle",
  ];
  const record = {
    version: 1,
    flow: "fixture",
    status: "interrupted",
    runId: "run",
    owner: { pid: 1 },
    startedAt: at,
    updatedAt: at,
    source: { commit: "abc", dirty: false },
    declared: states.map(tuple),
    selected: states.map(tuple),
    viewports: [{ name: "desktop", width: 800, height: 600 }],
    probe: {
      policy: "once-per-state",
      fallback: false,
      intended: [],
      executed: [],
    },
    timings: {
      build: { status: "skipped", ms: 0 },
      start: { status: "skipped", ms: 0 },
      probe: { status: "skipped", ms: 0 },
      checks: { status: "skipped", ms: 0 },
      tuples: states.map((state) => ({
        ...tuple(state),
        total: { status: "unavailable", ms: 0 },
        probe: { status: "unavailable", ms: 0 },
      })),
    },
    completedTuples: ["final", "done", "probe", "retry", "design"].map(tuple),
    finalTuples: [tuple("final")],
    owedTuples: [
      { ...tuple("probe"), work: "probe" },
      { ...tuple("retry"), work: "retry" },
      { ...tuple("design"), work: "design" },
    ],
    inProgress: [
      { ...tuple("probe"), phase: "probe", startedAt: at },
      { ...tuple("running"), phase: "capture", startedAt: at },
    ],
  } as const;
  const parsed = runRecordSchema.parse(record);
  const progress = runProgress(parsed);
  expect(progress.finished.map((t) => t.state)).toEqual(["final", "done"]);
  expect(progress.unfinished.map((t) => [t.state, t.kind])).toEqual([
    ["probe", "captured-probe-incomplete"],
    ["retry", "captured-incomplete"],
    ["design", "captured-incomplete"],
    ["running", "in-progress"],
    ["idle", "not-started"],
  ]);
  // A record from before owedTuples trusts only finalTuples.
  const { owedTuples: _owed, ...older } = parsed;
  expect(runProgress(older).finished.map((t) => t.state)).toEqual(["final"]);
  // A complete run owes nothing and has nothing in progress.
  expect(
    runRecordSchema.safeParse({
      ...record,
      status: "complete",
      completedTuples: record.selected,
      owedTuples: [],
    }).success,
  ).toBe(false);
});
