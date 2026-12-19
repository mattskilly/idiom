import { expect, test } from "vitest";
import { budgetReport, budgetViolations } from "./support/duration-budget.js";
import { freeCores } from "./support/host-load.js";

const exceptions = [{ test: "test/listed.test.ts", seconds: 150 }];
const check = (
  files: Array<{ file: string; seconds: number }>,
  shared = false,
) => budgetViolations(files, { budget: 90, exceptions, shared, allowance: 2 });

test("an unshared host fails any file over its limit", () => {
  expect(
    check([
      { file: "test/slow.test.ts", seconds: 91 },
      { file: "test/exact.test.ts", seconds: 90 },
      { file: "test/listed.test.ts", seconds: 140 },
    ]),
  ).toEqual([
    { file: "test/slow.test.ts", seconds: 91, limit: 90, failing: true },
  ]);
  expect(check([{ file: "test/listed.test.ts", seconds: 151 }])).toEqual([
    { file: "test/listed.test.ts", seconds: 151, limit: 150, failing: true },
  ]);
});

test("a shared host warns up to twice the limit and fails beyond it", () => {
  expect(
    check(
      [
        { file: "test/a.test.ts", seconds: 120 },
        { file: "test/b.test.ts", seconds: 300 },
        { file: "test/listed.test.ts", seconds: 250 },
      ],
      true,
    ).map(({ file, failing }) => [file, failing]),
  ).toEqual([
    ["test/b.test.ts", true],
    ["test/listed.test.ts", false],
    ["test/a.test.ts", false],
  ]);
  expect(
    check([{ file: "test/listed.test.ts", seconds: 301 }], true)[0]?.failing,
  ).toBe(true);
});

test("the report separates failures from warnings and says how to resolve", () => {
  const report = budgetReport(
    [
      { file: "test/b.test.ts", seconds: 300, limit: 90, failing: true },
      { file: "test/a.test.ts", seconds: 120, limit: 90, failing: false },
    ],
    true,
  );
  expect(report.indexOf("test/b.test.ts: 300.0s (limit 90s)")).toBeLessThan(
    report.indexOf("(warning)"),
  );
  expect(report.indexOf("(warning)")).toBeLessThan(
    report.indexOf("test/a.test.ts: 120.0s (limit 90s)"),
  );
  expect(report).toContain("slowFiles");
});

test("free cores come from the idle share of two CPU samples", () => {
  const sample = (idle: number, busy: number) =>
    Array.from({ length: 4 }, () => ({
      times: { user: busy, nice: 0, sys: 0, idle, irq: 0 },
    }));
  const run = (samples: ReturnType<typeof sample>[]) =>
    freeCores(
      0,
      () => samples.shift() ?? [],
      () => {},
    );
  expect(run([sample(0, 0), sample(100, 0)])).toBe(4);
  expect(run([sample(0, 0), sample(50, 50)])).toBe(2);
  expect(run([sample(10, 10), sample(10, 10)])).toBe(4);
});
