import { expect, test } from "vitest";
import { mapPool } from "./support/pool.js";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test("keeps input order and never exceeds the limit", async () => {
  const gates = Array.from({ length: 6 }, deferred);
  let inFlight = 0;
  let peak = 0;
  const run = mapPool(gates, 2, async (gate, index) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await gate.promise;
    inFlight -= 1;
    return index * 10;
  });
  // Finish later items first.
  for (const index of [1, 0, 3, 2, 5, 4]) {
    await tick();
    gates[index]?.resolve();
  }
  expect(await run).toEqual([0, 10, 20, 30, 40, 50]);
  expect(peak).toBe(2);
});

test("after a rejection starts nothing new, waits for in-flight work, rejects with the first error", async () => {
  const gates = Array.from({ length: 5 }, deferred);
  const started: number[] = [];
  let settled = 0;
  const run = mapPool(gates, 2, async (gate, index) => {
    started.push(index);
    try {
      await gate.promise;
    } finally {
      settled += 1;
    }
  });
  let rejected = false;
  run.catch(() => {
    rejected = true;
  });
  await tick();
  gates[0]?.reject(Error("first"));
  await tick();
  expect(started).toEqual([0, 1]);
  expect(rejected).toBe(false);
  gates[1]?.reject(Error("second"));
  await expect(run).rejects.toThrow("first");
  expect(started).toEqual([0, 1]);
  expect(settled).toBe(2);
});
