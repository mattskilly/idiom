import { expect, test } from "vitest";
import { ORDINARY_PRIORITY } from "../src/capture/probe-ledger.js";
import {
  orderByValue,
  PROBE_VALUE_TIERS,
  valueTier,
} from "../src/capture/probe-order.js";

type Fake = {
  id: string;
  role?: string;
  name: string;
  region?: string;
  submit?: boolean;
  repeated?: boolean;
  repeatedGroup?: string;
  changed?: boolean;
  priority?: number;
};

const context = {
  changed: (candidate: Fake) => candidate.changed === true,
  priority: (candidate: Fake) => candidate.priority ?? ORDINARY_PRIORITY,
};

test("the value tiers are documented in probe order", () => {
  expect(PROBE_VALUE_TIERS).toEqual([
    "changed",
    "primary",
    "check",
    "ordinary",
    "repeated",
  ]);
});

test("controls are probed changed, primary, check, ordinary, then repeated", () => {
  const candidates: Fake[] = [
    { id: "row", role: "link", name: "Row", repeated: true, priority: 3 },
    { id: "ordinary", role: "link", name: "About" },
    { id: "check", role: "button", name: "⋯", priority: 1 },
    { id: "submit", role: "button", name: "Save", submit: true },
    { id: "changed", role: "button", name: "New", changed: true },
  ];
  // Every shuffle of the same controls comes out the same.
  for (const shuffle of [
    candidates,
    [...candidates].reverse(),
    [candidates[2], candidates[0], candidates[4], candidates[1], candidates[3]],
  ] as Fake[][])
    expect(orderByValue(shuffle, context).map((c) => c.id)).toEqual([
      "changed",
      "submit",
      "check",
      "ordinary",
      "row",
    ]);
});

test("ties keep DOM order, and check candidates follow their priority", () => {
  const candidates: Fake[] = [
    { id: "a", name: "A" },
    { id: "glyph", name: "G", priority: 1 },
    { id: "b", name: "B" },
    { id: "duplicate", name: "D", priority: 0 },
    { id: "c", name: "C" },
  ];
  expect(orderByValue(candidates, context).map((c) => c.id)).toEqual([
    "duplicate",
    "glyph",
    "a",
    "b",
    "c",
  ]);
});

test("a changed repeated row ranks before an unchanged submit", () => {
  const candidates: Fake[] = [
    { id: "submit", name: "Book", submit: true },
    { id: "row", name: "Slot", repeatedGroup: "slots", changed: true },
  ];
  expect(orderByValue(candidates, context).map((c) => c.id)).toEqual([
    "row",
    "submit",
  ]);
});

test("three look-alikes in one region read as repeated rows", () => {
  const rows: Fake[] = [1, 2, 3].map((n) => ({
    id: `row-${n}`,
    role: "button",
    name: "Edit",
    region: "list",
  }));
  const single: Fake = { id: "single", role: "button", name: "Add" };
  const ordered = orderByValue([...rows, single], context);
  expect(ordered.map((c) => c.id)).toEqual([
    "single",
    "row-1",
    "row-2",
    "row-3",
  ]);
  expect(valueTier(rows[0] as Fake, { ...context, repeated: () => true })).toBe(
    "repeated",
  );
});

test("the planned group's tiebreak applies after tier and priority", () => {
  const candidates: Fake[] = [
    { id: "shared", name: "S" },
    { id: "own", name: "O" },
  ];
  expect(
    orderByValue(candidates, {
      ...context,
      tiebreak: (candidate) => Number(candidate.id !== "own"),
    }).map((c) => c.id),
  ).toEqual(["own", "shared"]);
});

test("a repeated submit ranks with the repeated rows, after ordinary controls", () => {
  const rows: Fake[] = [1, 2, 3].map((n) => ({
    id: `book-${n}`,
    role: "button",
    name: "Book",
    region: "slots",
    submit: true,
  }));
  const ordinary: Fake = { id: "about", role: "link", name: "About" };
  const check: Fake = { id: "glyph", role: "button", name: "⋯", priority: 1 };
  expect(
    orderByValue([...rows, ordinary, check], context).map((c) => c.id),
  ).toEqual(["glyph", "about", "book-1", "book-2", "book-3"]);
});
