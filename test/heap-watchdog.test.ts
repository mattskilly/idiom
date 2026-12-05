import { expect, test, vi } from "vitest";
import { heapWatchdog } from "../src/capture/heap-watchdog.js";
import { StateBudgets } from "../src/capture/state-budget.js";
import { CheckWatch } from "../src/checks/check-watch.js";

test("samples safely, expires one active state at a time, and stops on disposal", () => {
  const budgets = new StateBudgets(undefined, () => 0);
  let used = 84;
  let limit = 100;
  let throws = false;
  let sample = () => {};
  const reader = vi.fn(() => {
    if (throws) throw new Error("reader unavailable");
    return { used, limit };
  });
  const clear = vi.fn();
  const watchdog = heapWatchdog(budgets, reader, {
    set(callback) {
      sample = callback;
      return 42;
    },
    clear,
  });
  used = 90;
  sample(); // High usage without active work is harmless.
  used = 84;
  const endA = budgets.begin("a", "probe");
  const endB = budgets.begin("b", "capture");
  for (const reading of [84, 85, Number.NaN, -1, Number.POSITIVE_INFINITY]) {
    used = reading;
    sample();
    expect(budgets.expired("a")).toBeUndefined();
  }
  used = 90;
  limit = 0;
  sample();
  limit = Number.POSITIVE_INFINITY;
  sample();
  throws = true;
  sample();
  expect(budgets.expired("a")).toBeUndefined();
  throws = false;
  limit = 100;
  sample();
  expect(budgets.expired("a")?.state).toBe("a");
  sample();
  expect(budgets.expired("b")).toBeUndefined();
  endA();
  used = 20;
  sample();
  expect(budgets.expired("b")).toBeUndefined();
  used = 90;
  sample();
  expect(budgets.expired("b")?.state).toBe("b");
  endB();
  watchdog.dispose();
  watchdog.dispose();
  expect(clear).toHaveBeenCalledExactlyOnceWith(42);
  reader.mockClear();
  sample();
  expect(reader).not.toHaveBeenCalled();
});

test("the production interval samples until disposal", () => {
  vi.useFakeTimers();
  try {
    const reader = vi.fn(() => ({ used: 10, limit: 100 }));
    const watchdog = heapWatchdog(new StateBudgets(undefined), reader);
    vi.advanceTimersByTime(500);
    expect(reader).toHaveBeenCalledTimes(2);
    watchdog.dispose();
    vi.advanceTimersByTime(500);
    expect(reader).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("drives the check phase's watch: one trip per unit, read once", () => {
  const watch = new CheckWatch();
  let sample = () => {};
  heapWatchdog(watch, () => ({ used: 90, limit: 100 }), {
    set(callback) {
      sample = callback;
      return 1;
    },
    clear() {},
  });
  sample(); // No unit in progress yet.
  expect(watch.takeTrip()).toBeUndefined();
  watch.begin({
    kind: "run",
    check: "spacing-rhythm",
    candidates: [0, 0],
    coverage: [0, 0],
  });
  sample();
  sample();
  expect(watch.takeTrip()?.message).toBe(
    "heap watchdog: usage 90 bytes exceeded 85% of 100 bytes while checking spacing-rhythm",
  );
  expect(watch.takeTrip()).toBeUndefined();
});
