import { expect, test } from "vitest";
import {
  measureProbeSlowdown,
  scaledProbeTimings,
  slowdownFactor,
} from "../src/capture/probe-slowdown.js";

test("the factor is exactly 1 below the dead-band, rounded to a tenth above it, and capped at 4", () => {
  // Idle: Node/page noise and light load stay at today's waits.
  expect(
    slowdownFactor({ pageMs: 6, referenceMs: 5, load: 6.4, coreCount: 8 }),
  ).toBe(1);
  expect(slowdownFactor({ pageMs: 14.9, referenceMs: 10 })).toBe(1);
  expect(slowdownFactor({ pageMs: 15, referenceMs: 10 })).toBe(1.5);
  expect(slowdownFactor({ pageMs: 31.4, referenceMs: 10 })).toBe(3.1);
  expect(slowdownFactor({ load: 31, coreCount: 8 })).toBe(3.9);
  expect(slowdownFactor({ pageMs: 90, referenceMs: 10 })).toBe(4);
  // Unreadable terms count as 1.
  expect(slowdownFactor({ pageMs: 50, referenceMs: Number.NaN })).toBe(1);
  expect(slowdownFactor({ pageMs: 50, referenceMs: 0, load: null })).toBe(1);
});

test("factor 1 keeps today's waits exactly; a larger factor scales every per-control wait", () => {
  expect(
    scaledProbeTimings({ controlTimeoutMs: 5000, waitMs: 350 }, 1),
  ).toEqual({ controlTimeoutMs: 5000, waitMs: 350, settleWaitMs: 150 });
  expect(
    scaledProbeTimings({ controlTimeoutMs: 5000, waitMs: 350 }, 3),
  ).toEqual({ controlTimeoutMs: 15000, waitMs: 1050, settleWaitMs: 450 });
});

test("measurement compares the page to the reference, caps a stuck page at 4, and never throws", async () => {
  const idleHost = () => ({
    load: [0, 0, 0] as [number, number, number],
    coreCount: 8,
  });
  const page = (evaluate: () => Promise<unknown>) =>
    ({ evaluate }) as unknown as Parameters<typeof measureProbeSlowdown>[0];
  const deps = { host: idleHost, reference: () => 5 };
  expect(
    await measureProbeSlowdown(
      page(async () => 16),
      deps,
    ),
  ).toBe(3.2);
  expect(
    await measureProbeSlowdown(
      page(() => new Promise(() => undefined)),
      {
        ...deps,
        calibrationCapMs: 20,
      },
    ),
  ).toBe(4);
  expect(
    await measureProbeSlowdown(
      page(async () => {
        throw new Error("page closed");
      }),
      deps,
    ),
  ).toBe(1);
  const aborted = new AbortController();
  const pending = measureProbeSlowdown(
    page(() => new Promise(() => undefined)),
    {
      ...deps,
      signal: aborted.signal,
    },
  );
  aborted.abort();
  expect(await pending).toBe(1);
  // Host load alone still scales an unthrottled page.
  expect(
    await measureProbeSlowdown(
      page(async () => 5),
      {
        ...deps,
        host: () => ({ load: [24, 0, 0], coreCount: 8 }),
      },
    ),
  ).toBe(3);
});
