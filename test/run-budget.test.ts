import { expect, test } from "vitest";
import { BASE_BUDGET_SHARE, RunBudget } from "../src/capture/run-budget.js";

function clock(start = 1000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

test("a run budget expires at its deadline and reports the time left", () => {
  const time = clock();
  const budget = new RunBudget(5000, time.now);
  expect(budget.deadlineAt).toBe(6000);
  expect(budget.expired()).toBe(false);
  expect(budget.remainingMs()).toBe(5000);
  time.advance(4999);
  expect(budget.expired()).toBe(false);
  expect(budget.remainingMs()).toBe(1);
  time.advance(1);
  expect(budget.expired()).toBe(true);
  time.advance(10_000);
  expect(budget.remainingMs()).toBe(0);
});

test("zero, negative and non-finite budgets are already spent", () => {
  for (const ms of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const budget = new RunBudget(ms, clock().now);
    expect(budget.ms).toBe(0);
    expect(budget.expired()).toBe(true);
    expect(budget.remainingMs()).toBe(0);
  }
});

test("a share ends at its fraction from now and never after its parent", () => {
  const time = clock(0);
  const parent = new RunBudget(10_000, time.now);
  const early = parent.share(BASE_BUDGET_SHARE);
  expect(BASE_BUDGET_SHARE).toBe(0.5);
  expect(early.deadlineAt).toBe(5000);
  expect(early.ms).toBe(5000);
  time.advance(8000);
  // Half the budget from now would outlast the parent: the parent wins.
  const late = parent.share(BASE_BUDGET_SHARE);
  expect(late.deadlineAt).toBe(parent.deadlineAt);
  expect(late.remainingMs()).toBe(2000);
  expect(early.expired()).toBe(true);
  expect(parent.share(0).expired()).toBe(true);
});
