import { expect, test } from "vitest";
import type { IdleWait } from "../src/capture/idle-wait.js";
import type { RunRecord } from "../src/capture/run-record.js";
import {
  type CheckSummary,
  renderCheckSummary,
  withProbeIdleRetry,
} from "../src/commands/check.js";
import { deferralReason, handleDeferral } from "../src/commands/check-cli.js";
import { checkJson } from "../src/commands/check-json.js";
import type { ProbeReach, ProbeRetry } from "../src/coverage/probe.js";
import { DeferredCheck } from "../src/errors.js";
import type { ReportCoverage } from "../src/report/coverage.js";

type Run = {
  reportCoverage?: ReportCoverage;
  scope?: RunRecord;
  runDirectory: string;
};

const reach = (reached: number, candidates = 98): ProbeReach => ({
  reached,
  candidates,
  routesProbed: reached > 0 ? 1 : 0,
  routes: 3,
});

const run = (
  directory: string,
  probe: ProbeReach,
  pressure: Array<"load" | "ready-url-slowdown"> = ["load"],
): Run => ({
  runDirectory: directory,
  reportCoverage: {
    probeCoverage: { reach: probe },
  } as unknown as ReportCoverage,
  scope: {
    host: {
      loadStart: [31, 30, 28],
      loadEnd: [15, 20, 22],
      coreCount: 8,
      threshold: 1.5,
      readyStartMs: null,
      readyEndMs: null,
      pressureReasons: pressure,
    },
  } as unknown as RunRecord,
});

const idle: IdleWait = {
  waitedMs: 20_000,
  loadBefore: 15,
  loadAfter: 9,
  idle: true,
  threshold: 1.5,
  coreCount: 8,
};

async function retried(
  first: Run,
  options: { fresh?: boolean; idleWaitMs?: number; second?: Run } = {},
) {
  const waits: number[] = [];
  const reruns: ProbeRetry[] = [];
  const progress: string[] = [];
  const outcome = await withProbeIdleRetry({
    first,
    fresh: options.fresh ?? true,
    idleWaitMs: options.idleWaitMs ?? 60_000,
    threshold: 1.5,
    wait: async ({ maxWaitMs }) => {
      waits.push(maxWaitMs);
      return idle;
    },
    rerun: async (retry) => {
      reruns.push(retry);
      return options.second ?? run("/runs/second", reach(40));
    },
    onProgress: (line) => progress.push(line),
  });
  return { outcome, waits, reruns, progress };
}

test("zero reach under host load waits for an idle host and captures once more", async () => {
  const { outcome, waits, reruns, progress } = await retried(
    run("/runs/first", reach(0)),
  );
  expect(waits).toEqual([60_000]);
  expect(reruns).toHaveLength(1);
  expect(outcome.result.runDirectory).toBe("/runs/second");
  expect(outcome.retry).toEqual({
    ...idle,
    firstReach: reach(0),
    firstLoad: 31,
    firstRunDirectory: "/runs/first",
  });
  expect(progress).toEqual([
    "Probe reached 0 of 98 controls under host load; waiting up to 60s for an idle host, then retrying.",
  ]);
  // A retry that still reaches nothing is the result; there is no third run.
  const still = await retried(run("/runs/first", reach(0)), {
    second: run("/runs/second", reach(0)),
  });
  expect(still.reruns).toHaveLength(1);
  expect(still.outcome.result.runDirectory).toBe("/runs/second");
});

test("no retry without pressure, with some reach, with the wait off, or for a stored run", async () => {
  for (const [first, options] of [
    [run("/runs/first", reach(0), []), {}],
    [run("/runs/first", reach(1)), {}],
    [run("/runs/first", reach(0)), { idleWaitMs: 0 }],
    [run("/runs/first", reach(0)), { fresh: false }],
  ] as const) {
    const { outcome, waits, reruns } = await retried(first, options);
    expect(waits).toEqual([]);
    expect(reruns).toEqual([]);
    expect(outcome).toEqual({ result: first });
  }
});

const notJudged = {
  flow: "booking",
  runDirectory: "/runs/second",
  reportPath: "/runs/second/report.md",
  findings: [],
  blocking: 0,
  verdict: "deferred",
  probeCoverage: reach(0),
  probeNotJudged: {
    candidates: 98,
    rules: ["dead-control", "popover-dismissal"],
    retried: false,
  },
} as unknown as CheckSummary;

test("the summary reads unjudged and lists the probe as a coverage gap with its fix", () => {
  const text = renderCheckSummary(notJudged);
  expect(text).toContain(
    "unjudged — the interaction probe reached none of 98 controls",
  );
  expect(text).not.toContain("clean — no");
  const lines = text.split("\n");
  const gaps = lines.indexOf("Coverage gaps:");
  expect(lines[gaps + 1]).toBe(
    "  booking: not judged: the interaction probe reached none of 98 controls (dead-control, popover-dismissal). Fix: re-run on an idle host, or raise checks.probe.flowBudgetMs (or --probe-budget <ms>)",
  );
  const json = checkJson(notJudged, { failOn: "major", base: "/tmp" });
  expect(json.probeNotJudged).toEqual(notJudged.probeNotJudged);
  expect(json.designVerdict).toMatchObject({
    status: "unjudged",
    reason:
      "probe: booking — not judged: the interaction probe reached none of 98 controls",
  });
});

test("a probe deferral exits 3 under --deferred fail and warns under --deferred warn", () => {
  const reason = deferralReason([notJudged]);
  expect(reason).toBe("probe");
  expect(() => handleDeferral(true, "fail", () => {}, reason)).toThrow(
    DeferredCheck,
  );
  const written: string[] = [];
  handleDeferral(true, "warn", (line) => written.push(line), reason);
  expect(written).toEqual([
    "Warning: the interaction probe reached none of the flow's controls; probe-dependent rules not judged (deferred). Continuing severity gates because --deferred warn was selected.",
  ]);
  // A host-busy deferral beside it keeps the host reason.
  expect(
    deferralReason([
      notJudged,
      { verdict: "deferred", timedOutTuples: [{}] } as unknown as CheckSummary,
    ]),
  ).toBe("host");
});
