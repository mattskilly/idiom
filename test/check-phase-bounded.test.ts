import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import { afterEach, expect, test } from "vitest";
import type { CaptureDependencies } from "../src/capture/run.js";
import type { TupleResult } from "../src/capture/types.js";
import { CheckWatch } from "../src/checks/check-watch.js";
import {
  checksConfigFrom,
  runDeterministicChecks,
  runDeterministicChecksBounded,
} from "../src/checks/registry.js";
import type { CheckTuple } from "../src/checks/types.js";
import { run as runCli } from "../src/cli.js";
import { checkWithReview } from "../src/commands/check.js";
import { CHECK_ERRORS_FILE, loadCaptureRun } from "../src/review/artifacts.js";
import { setEvidenceCacheEntries } from "../src/review/evidence.js";
import { productionFixture } from "./production-support.js";
import { element, observation } from "./revealed-support.js";

// The check phase reads each state's parked evidence on demand. Findings do
// not depend on what is cached, and a state whose evidence will not load or
// that the heap watchdog stops is errored while the rest are judged.

const exec = promisify(execFile);
const STATES = ["home", "s1", "s2"];

afterEach(() => setEvidenceCacheEntries());

/** Per-state controls that differ, so cross-state checks have work to do. */
function observations(state: string): TupleResult["observations"] {
  const index = STATES.indexOf(state);
  return observation(
    [
      element("main", {
        tag: "main",
        interactive: false,
        rect: { x: 0, y: 0, width: 800, height: 600 },
        signals: { role: "main" },
      }),
      ...Array.from({ length: 3 + index }, (_, at) =>
        element(`#b${at}`, {
          tag: "button",
          text: `Action ${at}`,
          ancestorSelectors: ["main"],
          rect: {
            x: 16 + at * 90,
            y: 40 + index * 7,
            width: 80 + at,
            height: 20 + index * 9,
          },
          signals: { name: `Action ${at}`, role: "button" },
        }),
      ),
    ],
    {
      viewport: { width: 800, height: 600 },
      document: {
        scrollWidth: 800,
        scrollHeight: 600,
        clientWidth: 800,
        clientHeight: 600,
      },
    },
  );
}

function capture(): CaptureDependencies {
  return {
    readHost: () => ({ load: [0, 0, 0], coreCount: 11 }),
    measureReadyUrl: async () => 1,
    browserLauncher: async () => ({
      version: "test",
      close: async () => {},
      capture: async (tuple): Promise<TupleResult> => ({
        ok: true,
        status: 200,
        dom: '<html lang="en"><title>Ready</title><body><main></main></body></html>',
        screenshot: PNG.sync.write(new PNG({ width: 1, height: 1 })),
        axe: { violations: [] },
        console: [],
        observations: observations(tuple.state.id),
        mismatches: [],
        startedAt: "2026-12-02T00:00:00Z",
        endedAt: "2026-12-02T00:00:00Z",
      }),
    }),
  };
}

async function threeStateProject() {
  const f = await productionFixture({}, true);
  await writeFile(
    join(f.directory, ".idiom/flows/fixture.json"),
    JSON.stringify({
      ...f.flow,
      states: STATES.map((id) => ({
        id,
        description: id,
        url: "/",
        siblingGroup: "tabs",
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

const key = (tuple: CheckTuple) =>
  `${tuple.state}/${tuple.viewport}/${tuple.colorScheme ?? "light"}`;

function normalized(result: ReturnType<typeof runDeterministicChecks>) {
  return {
    candidates: result.candidates.map(({ tuple, candidate, checkOrder }) => ({
      at: key(tuple),
      checkOrder,
      candidate: JSON.parse(
        JSON.stringify(candidate, (name, value) =>
          name === "evidenceTuples" ? (value as CheckTuple[]).map(key) : value,
        ),
      ),
    })),
    coverage: result.coverage.map(({ tuple, coverage }) => ({
      at: key(tuple),
      coverage,
    })),
  };
}

test("findings are the same from lazy evidence, an eager copy and a one-entry cache", async () => {
  const f = await threeStateProject();
  try {
    const first = await checkWithReview({
      project: f.directory,
      flow: "fixture",
      dependencies: { capture: capture() },
    });
    const runDirectory = first.summary.runDirectory;
    const loaded = await loadCaptureRun({
      runDirectory,
      expectedFlow: "fixture",
      lazyEvidence: true,
    });
    expect(
      Object.getOwnPropertyDescriptor(loaded.tuples[0], "observations")?.get,
    ).toBeTypeOf("function");
    // Spreading reads every accessor into plain data: today's eager tuples.
    const eager = loaded.tuples.map((tuple) => ({ ...tuple }));
    expect(eager.every((tuple) => tuple.observations?.version === 2)).toBe(
      true,
    );
    const config = checksConfigFrom();
    const expected = normalized(
      runDeterministicChecks(eager, undefined, config),
    );
    expect(expected.candidates.length).toBeGreaterThan(0);
    expect(
      normalized(runDeterministicChecks(loaded.tuples, undefined, config)),
    ).toEqual(expected);
    expect(
      normalized(
        await runDeterministicChecksBounded(
          loaded.tuples,
          undefined,
          config,
          undefined,
        ),
      ),
    ).toEqual(expected);
    // The full review writes the same findings whatever the cache holds.
    const findings = await readFile(
      join(runDirectory, "findings.json"),
      "utf8",
    );
    setEvidenceCacheEntries(1);
    await checkWithReview({
      project: f.directory,
      flow: "fixture",
      from: basename(runDirectory),
    });
    expect(await readFile(join(runDirectory, "findings.json"), "utf8")).toBe(
      findings,
    );
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
}, 120_000);

test("a state whose parked observations do not load is errored; the rest are judged and the report is written", async () => {
  const f = await threeStateProject();
  try {
    const first = await checkWithReview({
      project: f.directory,
      flow: "fixture",
      dependencies: { capture: capture() },
    });
    const runDirectory = first.summary.runDirectory;
    await writeFile(
      join(runDirectory, "s1", "desktop", "observations.json"),
      "{}",
    );
    let stdout = "";
    const code = await runCli(
      [
        "node",
        "idiom",
        "check",
        "fixture",
        "--from",
        basename(runDirectory),
        "--json",
      ],
      {
        cwd: f.directory,
        stdout: (text) => {
          stdout += text;
        },
        stderr: () => {},
      },
    );
    expect(code).toBe(3);
    const summary = JSON.parse(stdout);
    expect(summary.erroredStates).toEqual([
      expect.objectContaining({
        state: "s1",
        message: expect.stringMatching(/^invalid observations in .*s1/),
      }),
    ]);
    // A second check of the run: its findings are all pre-existing.
    const where = (
      [...summary.findings, ...summary.preExistingFindings] as Array<{
        where: string;
      }>
    ).map((finding) => finding.where.split("/")[0]);
    expect(where).not.toContain("s1");
    expect(where).toContain("s2");
    const recorded = JSON.parse(
      await readFile(join(runDirectory, CHECK_ERRORS_FILE), "utf8"),
    );
    expect(
      recorded.errors.map((entry: { state: string }) => entry.state),
    ).toEqual(["s1"]);
    expect(await readFile(join(runDirectory, "report.md"), "utf8")).toContain(
      "Errored: invalid observations",
    );
    await readFile(join(runDirectory, "report.html"), "utf8");
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
}, 120_000);

test("the heap watchdog firing during checks errors the state in progress; the report is still written", async () => {
  const f = await threeStateProject();
  try {
    let fire: (() => void) | undefined;
    const checked = await checkWithReview({
      project: f.directory,
      flow: "fixture",
      dependencies: {
        capture: capture(),
        checkHeap: {
          readHeap: () => ({ used: 95, limit: 100 }),
          scheduler: {
            set(callback) {
              fire = callback;
              return 1;
            },
            clear() {},
          },
          onUnit(unit) {
            if (unit.kind === "tuple" && unit.tuple.state === "s1") fire?.();
          },
        },
      },
    });
    const summary = checked.summary;
    expect(summary.erroredStates).toEqual([
      expect.objectContaining({
        state: "s1",
        message:
          "heap watchdog: usage 95 bytes exceeded 85% of 100 bytes while checking s1/desktop/light",
      }),
    ]);
    const where = summary.findings.map(
      (finding) => finding.where.split("/")[0],
    );
    expect(where).not.toContain("s1");
    expect(where).toContain("home");
    expect(where).toContain("s2");
    const recorded = JSON.parse(
      await readFile(join(summary.runDirectory, CHECK_ERRORS_FILE), "utf8"),
    );
    expect(recorded.errors).toEqual([
      { state: "s1", message: expect.stringContaining("heap watchdog") },
    ]);
    expect(await readFile(checked.review.reportPath, "utf8")).toContain(
      "Errored: heap watchdog",
    );
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
}, 120_000);

test("a watchdog trip on a whole-run pass leaves that pass unavailable and the rest unchanged", async () => {
  const tuples = ["a", "b"].map((state) => ({
    flow: "f",
    state,
    viewport: "desktop",
    width: 800,
    height: 600,
    metadataPath: `${state}/desktop/metadata.json`,
    artifactPaths: [],
    commit: "c",
    createdAt: "2026-12-02T00:00:00.000Z",
    observations: observations("home"),
    console: [],
    mismatches: [],
  })) as CheckTuple[];
  const config = checksConfigFrom();
  const watch = new CheckWatch();
  const tripped = await runDeterministicChecksBounded(
    tuples,
    undefined,
    config,
    undefined,
    {
      watch,
      onUnit(unit) {
        if (unit.kind === "run" && unit.check === "spacing-rhythm")
          watch.expireLongest(95, 100, 0.85);
      },
    },
  );
  const plain = runDeterministicChecks(tuples, undefined, config);
  expect(tripped.erroredStates).toEqual([]);
  const spacing = tripped.coverage.filter(
    (entry) => entry.coverage.check === "spacing-rhythm",
  );
  expect(spacing).toHaveLength(2);
  for (const entry of spacing)
    expect(entry.coverage).toEqual({
      check: "spacing-rhythm",
      status: "unavailable",
      reason:
        "not evaluated: heap watchdog: usage 95 bytes exceeded 85% of 100 bytes while checking spacing-rhythm",
    });
  const others = (result: typeof plain) =>
    normalized({
      ...result,
      candidates: result.candidates.filter(
        (entry) => entry.candidate.category !== "spacing-rhythm",
      ),
      coverage: result.coverage.filter(
        (entry) => entry.coverage.check !== "spacing-rhythm",
      ),
    });
  expect(others(tripped)).toEqual(others(plain));
});
