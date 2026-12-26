import { expect, test } from "vitest";
import type { ObservedControlFacts } from "../src/checks/types.js";
import { compareControlFacts } from "../src/design/control-compare.js";

const icon = (size: number, name?: string, height = size) => ({
  graphics: 1,
  iconSize: { width: size, height },
  ...(name === undefined ? {} : { icon: name }),
});
/** Each mismatch as `fact: board > app`; names match unless a case sets them. */
const mismatches = (
  board: Partial<ObservedControlFacts>,
  app: Partial<ObservedControlFacts>,
  nameReported = false,
) =>
  compareControlFacts(
    { name: "Justify", graphics: 0, ...board },
    { name: "Justify", graphics: 0, ...app },
    { nameReported },
  )
    .filter(({ within }) => !within)
    .map((x) => `${x.fact}: ${x.designValue} > ${x.appValue}`);

test("icons compare by size beyond 1px, name and presence", () => {
  expect(mismatches(icon(14), icon(16))).toEqual(["icon-size: 14×14 > 16×16"]);
  expect(mismatches(icon(14), icon(15, undefined, 14))).toEqual([]);
  expect(mismatches(icon(14, "left"), icon(14, "right"))).toEqual([
    "icon: left > right",
  ]);
  expect(mismatches(icon(14, "Left"), icon(14, "left"))).toEqual([]);
  expect(mismatches(icon(14, "left"), icon(14))).toEqual([]);
  // A lost icon is one finding, not a size finding too.
  expect(mismatches(icon(14, "left"), {})).toEqual(["icon: left > none"]);
  expect(mismatches(icon(14), {})).toEqual(["icon: 14×14 > none"]);
  // Which of several is the icon is unknown, and native fields draw their own.
  expect(mismatches(icon(14, "left"), { graphics: 2 })).toEqual([]);
  expect(mismatches(icon(14, "left"), { graphics: undefined })).toEqual([]);
});

test("tooltip words compare, and a missing tooltip reads none", () => {
  expect(mismatches({ tooltip: "Spread" }, { tooltip: "Even out" })).toEqual([
    "tooltip: Spread > Even out",
  ]);
  expect(mismatches({ tooltip: "Spread" }, {})).toEqual([
    "tooltip: Spread > none",
  ]);
});

test("what the board leaves out is not compared", () => {
  expect(
    mismatches(
      { name: "" },
      { name: "Align", tooltip: "Align", ...icon(16, "left") },
    ),
  ).toEqual([]);
});

test("a name difference is reported once", () => {
  const board = { name: "All sides", tooltip: "All sides" };
  const app = { name: "Padding all sides", tooltip: "Padding all sides" };
  expect(mismatches(board, app)).toEqual([
    "name: All sides > Padding all sides",
  ]);
  expect(mismatches(board, app, true)).toEqual([]);
  expect(mismatches(board, { name: app.name, tooltip: "Even" }, true)).toEqual([
    "tooltip: All sides > Even",
  ]);
  expect(mismatches(board, { name: "", tooltip: "All sides" })).toEqual([
    "name: All sides > none",
  ]);
});
