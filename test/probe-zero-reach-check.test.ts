import { rm } from "node:fs/promises";
import { PNG } from "pngjs";
import { expect, test } from "vitest";
import { FLOW_SHARE_EXPIRED } from "../src/capture/probe-budget.js";
import type { CaptureDependencies } from "../src/capture/run.js";
import type { TupleResult } from "../src/capture/types.js";
import type { ProbeResult } from "../src/checks/types.js";
import { run as runCli } from "../src/cli.js";
import { checkWithReview, renderCheckSummary } from "../src/commands/check.js";
import { EXIT_CODES } from "../src/interface/version.js";
import { productionFixture } from "./production-support.js";

// A probe that reached none of its controls judged nothing: the check seam
// must defer the flow (unjudged, exit 3), never read it clean. Low but
// nonzero reach stays advisory.

/** `reached` completed results, then the rest lost to the flow's budget share. */
function probeResults(reached: number, candidates: number): ProbeResult[] {
  return Array.from({ length: candidates }, (_, index) => ({
    selector: `#c${index}`,
    name: `c${index}`,
    effects: [],
    persistent: false,
    ...(index < reached
      ? {}
      : {
          status: "not-reached" as const,
          skipped: `not reached: ${FLOW_SHARE_EXPIRED}`,
        }),
  }));
}

/** A clean capture (no findings) whose probe carries `results`. */
function capture(results: ProbeResult[]): CaptureDependencies {
  return {
    readHost: () => ({ load: [0, 0, 0], coreCount: 11 }),
    measureReadyUrl: async () => 1,
    browserLauncher: async () => ({
      version: "test",
      close: async () => {},
      capture: async (): Promise<TupleResult> => ({
        ok: true,
        status: 200,
        dom: '<html lang="en"><title>Ready</title><body><button id="save">Save</button></body></html>',
        screenshot: PNG.sync.write(new PNG({ width: 1, height: 1 })),
        axe: { violations: [] },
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
          probe: { status: "ran", results },
        } as TupleResult["observations"],
        mismatches: [],
        startedAt: "2026-12-01T00:00:00Z",
        endedAt: "2026-12-01T00:00:00Z",
      }),
    }),
  };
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

test("a probe that reached none of N controls defers the check: unjudged, exit 3 under --deferred fail, 0 under warn", async () => {
  const f = await productionFixture({}, true);
  try {
    const { summary } = await checkWithReview({
      project: f.directory,
      flow: "fixture",
      dependencies: { capture: capture(probeResults(0, 12)) },
    });
    expect(summary.probeCoverage).toMatchObject({ reached: 0, candidates: 12 });
    expect(summary.verdict).toBe("deferred");
    expect(summary.probeNotJudged).toMatchObject({
      candidates: 12,
      retried: false,
    });
    expect(summary.probeNotJudged?.rules.length).toBeGreaterThan(0);
    expect(renderCheckSummary(summary)).toContain(
      "unjudged — the interaction probe reached none of 12 controls",
    );

    const failed = await cli(
      f.directory,
      ["fixture", "--deferred", "fail"],
      capture(probeResults(0, 12)),
    );
    expect(failed.code, failed.stderr).toBe(EXIT_CODES.deferred);
    const warned = await cli(
      f.directory,
      ["fixture", "--deferred", "warn"],
      capture(probeResults(0, 12)),
    );
    expect(warned.code, warned.stderr).toBe(0);
    expect(warned.stderr).toContain(
      "the interaction probe reached none of the flow's controls",
    );
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
}, 120_000);

test("reach above zero but under 25% stays advisory: no probeNotJudged, verdict unchanged", async () => {
  const f = await productionFixture({}, true);
  try {
    const { summary } = await checkWithReview({
      project: f.directory,
      flow: "fixture",
      dependencies: { capture: capture(probeResults(2, 12)) },
    });
    expect(summary.probeCoverage).toMatchObject({ reached: 2, candidates: 12 });
    expect(summary.probeNotJudged).toBeUndefined();
    expect(summary.verdict).toBeUndefined();
    expect(renderCheckSummary(summary)).not.toContain("unjudged");

    const { code, stderr } = await cli(
      f.directory,
      ["fixture", "--deferred", "fail"],
      capture(probeResults(2, 12)),
    );
    expect(code, stderr).toBe(0);
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
}, 120_000);
