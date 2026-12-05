import { expect, test } from "vitest";
import {
  formatFailure,
  parseToPassIdiomOptions,
  shouldUpdateBaseline,
} from "../src/playwright/options.js";

test("toPassIdiom options need a state and refuse unknown or bad values", () => {
  expect(
    parseToPassIdiomOptions({
      state: "home",
      failOn: "minor",
      colorSchemes: ["dark"],
      mask: ["#clock"],
      probe: false,
    }),
  ).toEqual({
    state: "home",
    failOn: "minor",
    colorSchemes: ["dark"],
    mask: ["#clock"],
    probe: false,
  });
  expect(() => parseToPassIdiomOptions(undefined)).toThrow(/state/);
  expect(() => parseToPassIdiomOptions({})).toThrow(/state/);
  expect(() => parseToPassIdiomOptions({ state: "home", fail: "x" })).toThrow(
    /unknown option "fail"/,
  );
  expect(() =>
    parseToPassIdiomOptions({ state: "home", failOn: "nope" }),
  ).toThrow(/failOn must be one of blocker, major, minor, info/);
  expect(() =>
    parseToPassIdiomOptions({ state: "home", colorSchemes: ["sepia"] }),
  ).toThrow(/colorSchemes/);
});

test("baselines update on IDIOM_UPDATE=1 or --update-snapshots, not its default", () => {
  expect(shouldUpdateBaseline({ IDIOM_UPDATE: "1" }, "missing")).toBe(true);
  expect(shouldUpdateBaseline({}, "all")).toBe(true);
  expect(shouldUpdateBaseline({}, "changed")).toBe(true);
  expect(shouldUpdateBaseline({}, "missing")).toBe(false);
  expect(shouldUpdateBaseline({}, "none")).toBe(false);
  expect(shouldUpdateBaseline({ IDIOM_UPDATE: "0" }, undefined)).toBe(false);
});

test("a failure lists each new finding's rule, element, measure, fix and crop", () => {
  const message = formatFailure({
    state: "home",
    runId: "2026-12-04T10-00-00Z-live",
    findings: [
      {
        rule: "axe:color-contrast",
        element: "#faint",
        measured: "contrast 1.9:1, needs 4.5:1",
        fix: "Darken the text.",
        crop: "/abs/run/home/crops/1.png",
      },
      {
        rule: "type-scale",
        element: "h2",
        measured: "15px is off the scale",
        fix: "Use 16px.",
      },
    ],
  });
  expect(message).toContain(
    'Idiom found 2 new findings on state "home" (run 2026-12-04T10-00-00Z-live)',
  );
  expect(message).toContain("axe:color-contrast — #faint");
  expect(message).toContain("measured: contrast 1.9:1, needs 4.5:1");
  expect(message).toContain("fix: Darken the text.");
  expect(message).toContain("crop: /abs/run/home/crops/1.png");
  expect(message).toContain("type-scale — h2");
  expect(message.match(/crop:/g)).toHaveLength(1);
  expect(message).toMatch(/IDIOM_UPDATE=1 or --update-snapshots/);
  expect(message).toMatch(/idiom decide/);
});
