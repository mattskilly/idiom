import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { probeControls } from "../src/capture/probe.js";
import { createFlowProbeBudget } from "../src/capture/probe-budget.js";
import { measureProbeSlowdown } from "../src/capture/probe-slowdown.js";
import type { ObservationArtifact } from "../src/checks/types.js";
import { computeProbeCoverage } from "../src/coverage/probe.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

/** Two buttons whose clicks block the page for `busyMs` of wall time, then add a node. */
const busyState = (label: string, busyMs: number) =>
  `<main>${["one", "two"]
    .map(
      (id) =>
        `<button id="${label}-${id}" onclick="const t=performance.now();while(performance.now()-t<${busyMs});const p=document.createElement('p');p.textContent='${id} done';document.body.append(p)">${label} ${id}</button>`,
    )
    .join("")}</main>`;

test("an injected factor lets a slow control finish within the same flow budget", async () => {
  const context = await browser.newContext();
  try {
    const html = busyState("slow", 600);
    const restore = async (active: Page) => active.setContent(html);
    const run = async (measureSlowdown?: () => Promise<number>) => {
      // A timed-out control retires its page, so each run gets its own.
      const page = await context.newPage();
      await restore(page);
      const lease = createFlowProbeBudget(60000, [
        { id: "slow", count: 2 },
      ]).get("slow");
      const grant = lease?.grantMs();
      const artifact = await probeControls({
        page,
        restore,
        skip: [],
        maxControls: 1,
        waitMs: 30,
        controlTimeoutMs: 450,
        flowBudget: lease,
        measureSlowdown,
      });
      // Only the per-control waits scale; the state's budget does not.
      expect(lease?.grantMs()).toBe(grant);
      return artifact;
    };
    const fixed = await run();
    expect(fixed.slowdown).toBeUndefined();
    expect(fixed.results[0]?.status).toBe("timed-out");
    const scaled = await run(async () => 4);
    expect(scaled.slowdown).toBe(4);
    expect(scaled.results[0]?.status ?? "completed").toBe("completed");
    expect(scaled.results[0]?.effects).toContain("dom");
    const coverage = computeProbeCoverage({
      tuples: [
        {
          state: "slow",
          viewport: "desktop",
          observations: { version: 2, probe: scaled } as ObservationArtifact,
        },
      ],
    });
    expect(coverage?.reach?.slowdown).toBe(4);
  } finally {
    await context.close();
  }
}, 30000);

test("under 4× CPU throttling the measured factor keeps every state judging controls", async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    for (const label of ["first", "second"]) {
      const html = busyState(label, 0);
      const restore = async (active: Page) => active.setContent(html);
      await restore(page);
      const artifact = await probeControls({
        page,
        restore,
        skip: [],
        maxControls: 2,
        waitMs: 30,
        controlTimeoutMs: 1000,
        stateTimeoutMs: 12000,
        measureSlowdown: (probed) => measureProbeSlowdown(probed),
      });
      const factor = artifact.slowdown ?? 1;
      expect(factor, label).toBeGreaterThanOrEqual(2);
      expect(
        artifact.results.some(
          (result) =>
            (result.status ?? "completed") === "completed" && !result.skipped,
        ),
        label,
      ).toBe(true);
      // Nothing that finished within the scaled wait reads as timed out.
      for (const result of artifact.results)
        if (result.status === "timed-out")
          expect(result.elapsedMs ?? 0, result.selector).toBeGreaterThanOrEqual(
            1000 * factor - 100,
          );
    }
  } finally {
    await context.close();
  }
}, 60000);
