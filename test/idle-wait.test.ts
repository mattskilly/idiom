import { expect, test } from "vitest";
import type { HostSample } from "../src/capture/host-pressure.js";
import { waitForIdleHost } from "../src/capture/idle-wait.js";

/** A fake host: one load per sample (the last repeats), a clock moved by sleep. */
function fakeHost(loads: Array<number | null>) {
  let now = 0;
  let index = 0;
  const sleeps: number[] = [];
  return {
    sleeps,
    readHost: (): HostSample => {
      const load = loads[Math.min(index, loads.length - 1)] ?? null;
      index += 1;
      return { load: load === null ? null : [load, load, load], coreCount: 4 };
    },
    monotonicNow: () => now,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      now += ms;
    },
  };
}

test("an idle host, or one with no load average, is not waited for", async () => {
  for (const load of [2, null]) {
    const host = fakeHost([load]);
    expect(
      await waitForIdleHost({ threshold: 1.5, maxWaitMs: 60_000, ...host }),
    ).toEqual({
      waitedMs: 0,
      loadBefore: load,
      loadAfter: load,
      idle: true,
      threshold: 1.5,
      coreCount: 4,
    });
    expect(host.sleeps).toEqual([]);
  }
});

test("polls a busy host until it is idle", async () => {
  const host = fakeHost([24, 12, 6]);
  expect(
    await waitForIdleHost({ threshold: 1.5, maxWaitMs: 60_000, ...host }),
  ).toMatchObject({
    waitedMs: 10_000,
    loadBefore: 24,
    loadAfter: 6,
    idle: true,
  });
  expect(host.sleeps).toEqual([5000, 5000]);
});

test("stops at the bound on a host that stays busy, never sleeping past it", async () => {
  const host = fakeHost([24]);
  expect(
    await waitForIdleHost({ threshold: 1.5, maxWaitMs: 12_000, ...host }),
  ).toMatchObject({ waitedMs: 12_000, loadAfter: 24, idle: false });
  expect(host.sleeps).toEqual([5000, 5000, 2000]);
});

test("an abort stops the wait", async () => {
  const controller = new AbortController();
  const host = fakeHost([24]);
  const waiting = waitForIdleHost({
    threshold: 1.5,
    maxWaitMs: 60_000,
    ...host,
    sleep: async (ms) => {
      await host.sleep(ms);
      controller.abort();
    },
    signal: controller.signal,
  });
  await expect(waiting).rejects.toThrow();
});
