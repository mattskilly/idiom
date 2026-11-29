import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { reviewStates } from "./benchmark-support.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

async function review(fixture: string) {
  const html = await readFile(
    join(import.meta.dirname, `fixtures/resize-handle-overlap/${fixture}.html`),
    "utf8",
  );
  const { findings, tuples } = await reviewStates(
    browser,
    [{ state: fixture, html }],
    { viewport: { width: 1280, height: 800 } },
  );
  const candidates = findings.map(({ candidate }) => candidate);
  const pairs = (rule: string) =>
    candidates
      .filter((candidate) => candidate.rule === rule)
      .map((candidate) => candidate.fingerprintHint ?? "")
      .sort();
  const observations = tuples[0]?.observations;
  return {
    overlaps: pairs("idiom:elements-overlap"),
    interactive: pairs("idiom:interactive-overlap"),
    observed: (observations?.version === 2
      ? (observations.overlaps ?? [])
      : []
    ).map((overlap) => `${overlap.a} | ${overlap.b}`),
  };
}

test.each(["cursor", "separator"])(
  "a 3px %s handle over the canvas pane is not an overlap",
  async (fixture) => {
    const { overlaps, interactive, observed } = await review(fixture);
    // The capture really does measure the handle over the pane.
    expect(observed).toContain("#canvas | #handle");
    expect(overlaps.filter((pair) => pair.includes("#handle"))).toEqual([]);
    expect(interactive.filter((pair) => pair.includes("#handle"))).toEqual([]);
  },
);

test("a button drawn on the handle is still reported", async () => {
  const { overlaps, observed } = await review("button-on-handle");
  expect(observed).toContain("#canvas | #handle");
  expect(overlaps).toContain("#handle | #knob");
  expect(overlaps).not.toContain("#canvas | #handle");
});

test("a 3px element with no resize cursor or separator role is still reported", async () => {
  const { overlaps } = await review("plain-thin");
  expect(overlaps).toContain("#canvas | #handle");
});

test("a 12px resize-cursor element is judged as before", async () => {
  const { overlaps } = await review("wide-handle");
  expect(overlaps).toContain("#canvas | #handle");
});
