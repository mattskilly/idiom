import { expect, test } from "vitest";
import { Deadline, DeadlineExpired } from "../src/capture/deadline.js";
import {
  createFlowProbeBudget,
  heldReplayReserveMs,
  heldReplayStartMinMs,
  heldReserveHolds,
  restoreEstimateMs,
} from "../src/capture/probe-budget.js";

test("flow shares follow assigned work and unfinished states receive refunds", () => {
  const leases = createFlowProbeBudget(1000, [
    { id: "a", count: 1 },
    { id: "b", count: 3 },
    { id: "c", count: 1 },
  ]);
  const a = leases.get("a");
  const b = leases.get("b");
  const c = leases.get("c");
  if (!a || !b || !c) throw new Error("missing lease");
  expect([a.shareMs(), b.shareMs(), c.shareMs()]).toEqual([200, 600, 200]);
  let extended = 0;
  b.start({
    extend(ms) {
      extended += ms;
    },
  });
  a.finish(100);
  expect(b.shareMs()).toBe(675);
  expect(extended).toBe(75);
  expect(c.shareMs()).toBe(225);
  c.finish(125);
  expect(b.shareMs()).toBe(775);
  expect(extended).toBe(175);
  // Completion is idempotent, and spent time is never credited twice.
  a.finish(0);
  expect(b.shareMs()).toBe(775);
  expect(100 + 125 + b.shareMs()).toBe(1000);
});

test("refunds extend a live deadline without reviving expired work", () => {
  let now = 0;
  const deadline = new Deadline("state", 10, () => "fixture", {
    now: () => now,
  });
  try {
    deadline.extend(20);
    now = 15;
    expect(() => deadline.check()).not.toThrow();
    now = 31;
    expect(() => deadline.check()).toThrow(DeadlineExpired);
    deadline.extend(100);
    expect(() => deadline.check()).toThrow(DeadlineExpired);
  } finally {
    deadline.dispose();
  }
});

test("a wall-clock limit caps each share from the moment its state starts", () => {
  let now = 0;
  const leases = createFlowProbeBudget(
    1000,
    [
      { id: "a", count: 1 },
      { id: "b", count: 1 },
    ],
    { deadlineAt: 700, now: () => now },
  );
  const a = leases.get("a");
  const b = leases.get("b");
  if (!a || !b) throw new Error("missing lease");
  let extended = 0;
  a.start({
    extend(ms) {
      extended += ms;
    },
  });
  expect(a.shareMs()).toBe(500);
  now = 400;
  // b starts late: only 300ms of wall time remain.
  expect(b.shareMs()).toBe(300);
  b.finish(100);
  // a's refund cannot carry it past the wall-clock limit.
  expect(a.shareMs()).toBe(700);
  expect(extended).toBe(200);
});

test("a past flow deadline gives the starting state a share of zero", () => {
  const leases = createFlowProbeBudget(1000, [{ id: "landing", count: 2 }], {
    deadlineAt: 100,
    now: () => 500,
  });
  expect(leases.get("landing")?.shareMs()).toBe(0);
});

test("the deadline constructor still rejects non-positive and non-finite durations", () => {
  for (const ms of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
    expect(() => new Deadline("state", ms, () => "x")).toThrow(
      "deadline duration must be finite and positive",
    );
});

test("limit shortens a live deadline, never lengthens it, and is inert after abort", () => {
  let now = 0;
  const deadline = new Deadline("state", 100, () => "fixture", {
    now: () => now,
  });
  try {
    // Later than the current end: ignored.
    deadline.limit(500);
    now = 99;
    expect(() => deadline.check()).not.toThrow();
    now = 50;
    deadline.limit(10);
    now = 59;
    expect(() => deadline.check()).not.toThrow();
    now = 60;
    expect(() => deadline.check()).toThrow(DeadlineExpired);
    // After expiry neither limit nor extend revives it.
    deadline.limit(1000);
    expect(() => deadline.check()).toThrow(DeadlineExpired);
  } finally {
    deadline.dispose();
  }
});

test("the held-replay reserve leaves the replay's start plus one worst-case click, or nothing when no replay can start", () => {
  const timing = { delayMs: 1500, controlTimeoutMs: 5000, restoreMs: 0 };
  const startMin = heldReplayStartMinMs(timing);
  expect(startMin).toBe(9500);
  // The slow-machine case: 30% of 40 s (12000) left a click only 2500 ms.
  expect(
    heldReplayReserveMs({ ...timing, budgetMs: 40000, waitMs: 1500 }),
  ).toBe(startMin + 5000 + 1500);
  const reserve = (budgetMs: number, waitMs: number, failure?: number) =>
    heldReplayReserveMs({
      ...timing,
      budgetMs,
      waitMs,
      failureFeedbackWithinMs: failure,
    });
  for (const waitMs of [0, 350, 1500])
    for (const failure of [undefined, 1000]) {
      // A budget that can start a replay (9500 inclusive) keeps the floor.
      for (const budgetMs of [9500, 10000, 12000, 40000, 60000, 600000])
        expect(reserve(budgetMs, waitMs, failure)).toBeGreaterThanOrEqual(
          startMin + 5000 + waitMs,
        );
      // One that can't keeps no reserve: the clicks use all of it. 8000 is
      // the measured regression (the floor cost 3 of 4 clicks for nothing).
      for (const budgetMs of [1000, 8000, 9499])
        expect(reserve(budgetMs, waitMs, failure)).toBe(0);
    }
  // Where the old terms already covered it, they still decide.
  expect(heldReplayReserveMs({ ...timing, budgetMs: 60000, waitMs: 350 })).toBe(
    18000,
  );
  expect(
    heldReplayReserveMs({ ...timing, budgetMs: 600000, waitMs: 350 }),
  ).toBe(19000);
  expect(
    heldReplayReserveMs({
      ...timing,
      budgetMs: 600000,
      waitMs: 350,
      failureFeedbackWithinMs: 1000,
    }),
  ).toBe(31000);
});

test("the clicks stop for a held replay only when one will run in the time granted", () => {
  // Start minimum 9500, floor reserve 14850.
  const holds = (input: {
    pending?: boolean;
    availableMs: number;
    remainingMs: number;
    restorePendingMs?: number;
    restoreMs?: number;
  }) =>
    heldReserveHolds({
      pending: true,
      restorePendingMs: 0,
      restoreMs: 0,
      delayMs: 1500,
      controlTimeoutMs: 5000,
      waitMs: 350,
      ...input,
    });
  // A grant below the start minimum, or one setup cut below it, keeps none.
  expect(holds({ availableMs: 8000, remainingMs: 6000 })).toBe(false);
  expect(holds({ availableMs: 12000 - 3000, remainingMs: 8000 })).toBe(false);
  // No replay the held phase will run: no reserve.
  expect(
    holds({ pending: false, availableMs: 12000, remainingMs: 10000 }),
  ).toBe(false);
  expect(holds({ availableMs: 12000, remainingMs: 10000 })).toBe(true);
  // Inside the reserve the clicks stop; outside it they go on.
  expect(holds({ availableMs: 40000, remainingMs: 14000 })).toBe(true);
  expect(holds({ availableMs: 40000, remainingMs: 30000 })).toBe(false);
  // Once a replay can no longer start, the clicks keep going.
  expect(holds({ availableMs: 40000, remainingMs: 9000 })).toBe(false);
  // A pending restore raises the threshold by its expected cost.
  expect(
    holds({ availableMs: 40000, remainingMs: 25000, restorePendingMs: 15000 }),
  ).toBe(true);
  expect(holds({ availableMs: 40000, remainingMs: 25000 })).toBe(false);
  // A replay's own restore counts in its start minimum: with a 2000 ms
  // restore it needs 11500, so 10000 left can't start one and an 11000 grant
  // keeps no reserve (both held before, and the replay then timed out).
  expect(
    heldReplayStartMinMs({
      delayMs: 1500,
      controlTimeoutMs: 5000,
      restoreMs: 2000,
    }),
  ).toBe(11500);
  expect(
    holds({ availableMs: 40000, remainingMs: 10000, restoreMs: 2000 }),
  ).toBe(false);
  expect(
    holds({ availableMs: 11000, remainingMs: 10500, restoreMs: 2000 }),
  ).toBe(false);
  expect(holds({ availableMs: 11000, remainingMs: 10500 })).toBe(true);
  // After a first navigation the seed is the measured reach (40 ms), not the
  // 15 s bound: 24 s left keeps clicking where the old seed stopped it.
  expect(
    holds({
      availableMs: 25000,
      remainingMs: 24000,
      restorePendingMs: 40,
      restoreMs: 40,
    }),
  ).toBe(false);
  expect(
    holds({ availableMs: 25000, remainingMs: 24000, restorePendingMs: 15000 }),
  ).toBe(true);
});

test("the restore estimate is the longest measured restore, seeded from the reach, bounded", () => {
  const estimate = (longestRestoreMs?: number, reachMs?: number) =>
    restoreEstimateMs({ restoreBudgetMs: 15000, longestRestoreMs, reachMs });
  expect(estimate(40, 900)).toBe(40);
  expect(estimate(undefined, 900)).toBe(900);
  expect(estimate(undefined, 60000)).toBe(15000);
  expect(estimate(20000, 900)).toBe(15000);
  expect(estimate()).toBe(0);
});
